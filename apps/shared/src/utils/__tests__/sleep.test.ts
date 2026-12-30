import { describe, expect, it } from "bun:test";
import { sleep } from "..";

describe("sleep", () => {
  it("resolves on a later timer turn, even for a zero delay", async () => {
    const order: string[] = [];
    const done = sleep(0).then(() => order.push("sleep"));
    queueMicrotask(() => order.push("microtask"));
    await done;
    expect(order).toEqual(["microtask", "sleep"]);
  });
});
