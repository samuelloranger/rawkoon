import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeEventStream } from "@/lib/sharedEventStream";
import {
  applySearchResult,
  hasTrackedSearch,
  resetLiveSearchToasts,
  trackSearch,
} from "./liveSearchToast";

class FakeEventSource {
  static all: FakeEventSource[] = [];
  onmessage: unknown = null;
  readyState = 1;
  constructor() {
    FakeEventSource.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
}
const open = () => FakeEventSource.all.filter((s) => s.readyState !== 2);
let unsubscribe = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  unsubscribe = subscribeEventStream("/stream", {
    onMessage: () => {},
    keepWhileHidden: hasTrackedSearch,
  });
});
afterEach(() => {
  unsubscribe();
  resetLiveSearchToasts();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a tracked search in a hidden tab", () => {
  it("opens the stream, and lets it go once the toast is done", () => {
    expect(open()).toHaveLength(0);
    trackSearch({
      mediaId: 1,
      title: "X",
      profileName: null,
      isShow: false,
      t: ((key: string) => key) as Parameters<typeof trackSearch>[0]["t"],
      language: "en",
      openItem: () => {},
      grabNow: () => {},
    });
    expect(open()).toHaveLength(1);
    applySearchResult({ media_id: 1, outcome: "grabbed" });
    vi.advanceTimersByTime(60_000);
    expect(open()).toHaveLength(0);
  });
});
