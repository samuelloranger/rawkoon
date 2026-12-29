import { describe, expect, it } from "bun:test";
import { fakeKysely } from "../../../test/mocks/kysely";
import { revokeJellyfinSessions } from "./jellyfinSessions";

describe("revokeJellyfinSessions", () => {
  it("matches both the provider mark and the TV-exchange agent", async () => {
    const { db, queries } = fakeKysely(() => [{}, {}]);
    expect(await revokeJellyfinSessions(db, ["u1", "u2"])).toBe(2);
    expect(queries[0]!.sql).toBe(
      'delete from "ba_sessions" where "user_id" in ($1, $2) and ("provider_id" = $3 or "user_agent" like $4)',
    );
    expect(queries[0]!.parameters).toEqual([
      "u1",
      "u2",
      "jellyfin",
      "Jellyfin: %",
    ]);
  });

  it("deletes nothing when no user is given", async () => {
    const { db, queries } = fakeKysely();
    expect(await revokeJellyfinSessions(db, [])).toBe(0);
    expect(queries).toHaveLength(0);
  });
});
