import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const me = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ signedIn: true, clearUser: vi.fn() }));
vi.mock("@/lib/auth/fetchAuthMeUser", () => ({ fetchAuthMeUser: me }));
vi.mock("@/lib/api/fetcher", () => ({ webFetcher: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  isSignedIn: () => auth.signedIn,
  clearUser: auth.clearUser,
}));

import { handleSessionExpiry } from "./sessionExpiry";

const assign = vi.fn();
const at = (pathname: string, search = "") =>
  vi.stubGlobal("location", { pathname, search, assign });

beforeEach(() => {
  auth.signedIn = true;
  me.mockReset().mockResolvedValue(null);
  auth.clearUser.mockClear();
  assign.mockClear();
  at("/library", "?q=a");
});
afterEach(() => vi.unstubAllGlobals());

describe("handleSessionExpiry", () => {
  it("goes to sign-in and remembers the page", async () => {
    await handleSessionExpiry();
    expect(auth.clearUser).toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith("/login?redirect=%2Flibrary%3Fq%3Da");
  });

  it("stays when the session is still good", async () => {
    me.mockResolvedValue({ id: "u" });
    await handleSessionExpiry();
    expect(assign).not.toHaveBeenCalled();
  });

  it("ignores a visitor who was never signed in", async () => {
    auth.signedIn = false;
    await handleSessionExpiry();
    expect(me).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("stays when the server cannot be asked", async () => {
    me.mockRejectedValue(new Error("offline"));
    await handleSessionExpiry();
    expect(assign).not.toHaveBeenCalled();
  });

  it("redirects once for a burst of refused requests", async () => {
    await Promise.all([handleSessionExpiry(), handleSessionExpiry()]);
    expect(assign).toHaveBeenCalledTimes(1);
  });
});
