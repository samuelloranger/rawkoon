import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeEventStream } from "./sharedEventStream";

class FakeEventSource {
  static all: FakeEventSource[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  readyState = 1;
  constructor(public url: string) {
    FakeEventSource.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
  emit(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

const open = () => FakeEventSource.all.filter((s) => s.readyState !== 2);
let visibility: DocumentVisibilityState = "visible";
const show = (state: DocumentVisibilityState) => {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
};
const unsubscribes: Array<() => void> = [];
const subscribe = (keepWhileHidden?: () => boolean) => {
  const onMessage = vi.fn();
  unsubscribes.push(
    subscribeEventStream("/stream", { onMessage, keepWhileHidden }),
  );
  return onMessage;
};

beforeEach(() => {
  FakeEventSource.all = [];
  visibility = "visible";
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
});
afterEach(() => {
  for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("subscribeEventStream", () => {
  it("shares one connection between subscribers", () => {
    const first = subscribe();
    const second = subscribe();
    expect(open()).toHaveLength(1);
    open()[0]!.emit({ kind: "media" });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("greets a subscriber that joins an open connection", async () => {
    subscribe();
    open()[0]!.emit({ connected: true });
    const late = subscribe();
    await Promise.resolve();
    expect(late).toHaveBeenCalledWith('{"connected":true}');
  });

  it("closes while the tab is hidden and reopens when it shows", () => {
    subscribe();
    show("hidden");
    expect(open()).toHaveLength(0);
    show("visible");
    expect(open()).toHaveLength(1);
  });

  it("opens nothing for a tab loaded in the background", () => {
    visibility = "hidden";
    subscribe();
    expect(FakeEventSource.all).toHaveLength(0);
  });

  it("stays open while a subscriber is waiting, then closes", () => {
    let waiting = true;
    subscribe(() => waiting);
    show("hidden");
    expect(open()).toHaveLength(1);
    waiting = false;
    open()[0]!.emit({ kind: "media" });
    expect(open()).toHaveLength(0);
  });

  it("reconnects a refused stream when someone subscribes again", () => {
    subscribe();
    open()[0]!.close();
    subscribe();
    expect(open()).toHaveLength(1);
  });
});
