// Attach the just-uploaded build to the internal TestFlight group so internal
// testers receive it automatically. Runs in CI after the altool upload.
//
// Env:
//   APP_STORE_CONNECT_KEY_ID       key id (kid)
//   APP_STORE_CONNECT_ISSUER_ID    issuer id
//   APP_STORE_CONNECT_KEY_PATH     path to the AuthKey_*.p8
//   BUNDLE_ID                      app bundle id (cloud.samlo.rawkoon)
//   BUILD_NUMBER                   CFBundleVersion of the uploaded build
//   WHATS_NEW                      optional "What to Test" text
//
// No third-party deps: Node built-in crypto + global fetch.

import { readFileSync } from "node:fs";
import { createPrivateKey, sign } from "node:crypto";

const KID = required("APP_STORE_CONNECT_KEY_ID");
const ISSUER = required("APP_STORE_CONNECT_ISSUER_ID");
const KEY_PATH = required("APP_STORE_CONNECT_KEY_PATH");
const BUNDLE_ID = required("BUNDLE_ID");
const BUILD_NUMBER = process.env.BUILD_NUMBER; // CFBundleVersion of this upload
const WHATS_NEW = process.env.WHATS_NEW || "Latest internal build.";

function required(name) {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing env ${name}`);
    process.exit(1);
  }
  return v;
}

const b64u = (b) => Buffer.from(b).toString("base64url");
const privateKey = createPrivateKey(readFileSync(KEY_PATH, "utf8"));

function jwt() {
  const header = b64u(JSON.stringify({ alg: "ES256", kid: KID, typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64u(JSON.stringify({ iss: ISSUER, iat: now, exp: now + 600, aud: "appstoreconnect-v1" }));
  const sig = sign("sha256", Buffer.from(`${header}.${payload}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${header}.${payload}.${sig.toString("base64url")}`;
}

async function api(path, method = "GET", body) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${jwt()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* empty body (e.g. 204) */ }
  return { ok: res.ok, status: res.status, json };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. App
const apps = await api(`/v1/apps?filter[bundleId]=${encodeURIComponent(BUNDLE_ID)}`);
const app = apps.json.data?.[0];
if (!app) { console.error(`No app for bundle ${BUNDLE_ID}`); process.exit(1); }
console.log(`app ${app.id} ${app.attributes?.name}`);

// 2. Internal group
const groups = await api(`/v1/apps/${app.id}/betaGroups?limit=50`);
const internal = (groups.json.data || []).find((g) => g.attributes?.isInternalGroup);
if (!internal) { console.error("No internal beta group found"); process.exit(1); }
console.log(`internal group ${internal.id} "${internal.attributes?.name}"`);

// 3. Find the build we just uploaded, waiting for Apple to ingest it. When
//    BUILD_NUMBER is known (CFBundleVersion), match it exactly so we never
//    attach a stale previous build; otherwise fall back to the newest one.
//    Apple can take 10-20 min to make a build queryable, so poll generously.
//    /v1/builds lists a build while it is still PROCESSING, so wait for VALID
//    and never attach an unfinished one. VALID does not mean the beta endpoint
//    knows the build yet — step 5 retries that 404.
let build = null;
let lastState = null;
for (let attempt = 1; attempt <= 60 && !build; attempt++) {
  // Filter to the iOS build: the macOS (Catalyst) job uploads the SAME
  // CFBundleVersion, so without the platform filter this can grab the Mac build
  // and attach it to the iOS internal group — iOS testers then get no build and
  // no "ready to test" email.
  const query = BUILD_NUMBER
    ? `/v1/builds?filter[app]=${app.id}&filter[version]=${encodeURIComponent(BUILD_NUMBER)}&filter[preReleaseVersion.platform]=IOS&limit=1`
    : `/v1/builds?filter[app]=${app.id}&filter[preReleaseVersion.platform]=IOS&sort=-uploadedDate&limit=1`;
  const found = (await api(query)).json.data?.[0] || null;
  const state = found?.attributes?.processingState;
  if (state) lastState = state;
  if (state === "FAILED" || state === "INVALID") {
    console.error(`build #${found.attributes?.version} processing ${state}, nothing to distribute`);
    process.exit(1);
  }
  if (found && state !== "VALID") {
    console.log(`build #${found.attributes?.version} still ${state} (attempt ${attempt}/60), waiting…`);
    await sleep(30_000);
    continue;
  }
  build = found;
  if (!build) {
    console.log(`build ${BUILD_NUMBER ? `#${BUILD_NUMBER}` : "(latest)"} not visible yet (attempt ${attempt}/60), waiting…`);
    await sleep(30_000);
  }
}
if (!build) {
  console.error(`Uploaded build was never distributable (last state ${lastState ?? "not visible"})`);
  process.exit(1);
}
console.log(`build ${build.id} #${build.attributes?.version} state=${build.attributes?.processingState}`);

// 4. What-to-Test localization (best effort; internal testing doesn't require it)
const locs = await api(`/v1/builds/${build.id}/betaBuildLocalizations`);
const existing = (locs.json.data || []).find((l) => l.attributes?.locale === "en-US");
if (existing) {
  await api(`/v1/betaBuildLocalizations/${existing.id}`, "PATCH", {
    data: { type: "betaBuildLocalizations", id: existing.id, attributes: { whatsNew: WHATS_NEW } },
  });
} else {
  await api(`/v1/betaBuildLocalizations`, "POST", {
    data: {
      type: "betaBuildLocalizations",
      attributes: { locale: "en-US", whatsNew: WHATS_NEW },
      relationships: { build: { data: { type: "builds", id: build.id } } },
    },
  });
}

// 5. Attach the build to the internal group. The beta endpoint lags /v1/builds
//    after a build turns VALID — observed at 6.5 and 8.5 minutes — and answers
//    404 for a build it has not replicated yet, so retry rather than failing the
//    release lane.
let attach;
for (let attempt = 1; attempt <= 40; attempt++) {
  attach = await api(`/v1/betaGroups/${internal.id}/relationships/builds`, "POST", {
    data: [{ type: "builds", id: build.id }],
  });
  if (attach.ok || attach.status !== 404) break;
  console.log(`attach 404, build not replicated to the beta service yet (attempt ${attempt}/40), waiting…`);
  await sleep(30_000);
}
// 409 is documented as a generic conflict, and it also covers a build already in
// the group — read membership instead of reporting a green lane for nothing.
if (attach.status === 409) {
  const members = await api(`/v1/betaGroups/${internal.id}/builds?limit=200`);
  if ((members.json.data || []).some((b) => b.id === build.id)) {
    attach = { ...attach, ok: true };
  }
}
if (!attach.ok) {
  console.error(`Attach failed: ${attach.status} ${JSON.stringify(attach.json).slice(0, 300)}`);
  process.exit(1);
}
console.log(`attached build #${build.attributes?.version} to "${internal.attributes?.name}" (status ${attach.status})`);
