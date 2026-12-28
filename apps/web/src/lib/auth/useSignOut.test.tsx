import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FetcherProvider, type Fetcher } from "@/lib/api/context";
import { AUTH_ENDPOINTS } from "@/lib/endpoints";
import { useSignOut } from "./useSignOut";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  clearUser: vi.fn(),
  fetcher: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/lib/auth", () => ({
  clearUser: mocks.clearUser,
  resetUserCache: vi.fn(),
}));

const originalServiceWorker = Object.getOwnPropertyDescriptor(
  navigator,
  "serviceWorker",
);
const originalPushManager = Object.getOwnPropertyDescriptor(
  window,
  "PushManager",
);

function setServiceWorker(value: unknown): void {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value,
  });
}

function definePushManager(): void {
  Object.defineProperty(window, "PushManager", {
    configurable: true,
    value: function PushManager() {},
  });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <FetcherProvider fetcher={mocks.fetcher as Fetcher}>
          {children}
        </FetcherProvider>
      </QueryClientProvider>
    );
  };
}

async function completeWithin(signOut: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      act(async () => {
        await signOut();
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("logout did not complete")),
          200,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.clearUser.mockReset();
  mocks.fetcher.mockReset();
  mocks.fetcher.mockResolvedValue({ success: true });
  definePushManager();
});

afterEach(() => {
  if (originalServiceWorker) {
    Object.defineProperty(navigator, "serviceWorker", originalServiceWorker);
  } else {
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  }
  if (originalPushManager) {
    Object.defineProperty(window, "PushManager", originalPushManager);
  } else {
    delete (window as unknown as Record<string, unknown>).PushManager;
  }
});

describe("useSignOut", () => {
  it("signs out when there is no service worker registration", async () => {
    setServiceWorker({
      // Matches a browser with no active worker: `ready` never settles.
      ready: new Promise(() => {}),
      getRegistration: vi.fn().mockResolvedValue(undefined),
    });

    const { result } = renderHook(() => useSignOut(), {
      wrapper: wrapperFor(new QueryClient()),
    });
    await completeWithin(result.current);

    expect(mocks.fetcher).toHaveBeenCalledWith(AUTH_ENDPOINTS.LOGOUT, {
      method: "POST",
    });
    expect(mocks.clearUser).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/login" });
  });

  it("unsubscribes the push subscription before signing out", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true);
    const getSubscription = vi
      .fn()
      .mockResolvedValue({ endpoint: "https://push.example/sub", unsubscribe });
    setServiceWorker({
      ready: new Promise(() => {}),
      getRegistration: vi.fn().mockResolvedValue({
        pushManager: { getSubscription },
      }),
    });

    const { result } = renderHook(() => useSignOut(), {
      wrapper: wrapperFor(new QueryClient()),
    });
    await completeWithin(result.current);

    expect(getSubscription).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(unsubscribe.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.fetcher.mock.invocationCallOrder[0],
    );
    expect(mocks.fetcher).toHaveBeenCalledWith(AUTH_ENDPOINTS.LOGOUT, {
      method: "POST",
    });
    expect(mocks.clearUser).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/login" });
  });

  it("signs out without warning when a registration has no push manager", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setServiceWorker({
      ready: new Promise(() => {}),
      getRegistration: vi.fn().mockResolvedValue({ pushManager: null }),
    });

    try {
      const { result } = renderHook(() => useSignOut(), {
        wrapper: wrapperFor(new QueryClient()),
      });
      await completeWithin(result.current);

      expect(warn).not.toHaveBeenCalled();
      expect(mocks.fetcher).toHaveBeenCalledWith(AUTH_ENDPOINTS.LOGOUT, {
        method: "POST",
      });
      expect(mocks.clearUser).toHaveBeenCalledTimes(1);
      expect(mocks.navigate).toHaveBeenCalledWith({ to: "/login" });
    } finally {
      warn.mockRestore();
    }
  });

  it("still signs out when the service worker lookup fails", async () => {
    setServiceWorker({
      ready: new Promise(() => {}),
      getRegistration: vi.fn().mockRejectedValue(new Error("blocked")),
    });

    const { result } = renderHook(() => useSignOut(), {
      wrapper: wrapperFor(new QueryClient()),
    });
    await completeWithin(result.current);

    expect(mocks.fetcher).toHaveBeenCalledWith(AUTH_ENDPOINTS.LOGOUT, {
      method: "POST",
    });
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/login" });
  });
});
