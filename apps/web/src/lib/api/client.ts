import { createHttpClient, HttpError } from "@/lib/api/httpClient";

const API_BASE = import.meta.env.PROD ? "" : "";

let authFailureHandler: (() => Promise<void>) | undefined;

/** Set at startup: the handler needs the auth layer, which itself uses this client. */
export function setAuthFailureHandler(handler: () => Promise<void>): void {
  authFailureHandler = handler;
}

const webHttpClient = createHttpClient({
  baseUrl: API_BASE,
  authMode: "cookie",
  onAuthFailure: () => authFailureHandler?.(),
  prod: import.meta.env.PROD,
  networkErrorMessage: {
    prod: "Unable to connect to server. Please check your internet connection and try again.",
    dev: "Unable to connect to server. Please ensure the backend is running.\n\nTo start the backend:\n  make dev-api    (backend only)",
  },
});

export async function fetchApi<T>(
  endpoint: string,
  options?: RequestInit,
): Promise<T> {
  return webHttpClient.request<T>(endpoint, {
    method: options?.method as
      | "GET"
      | "POST"
      | "PUT"
      | "DELETE"
      | "PATCH"
      | undefined,
    headers: options?.headers,
    body: options?.body,
  });
}

export { HttpError as ApiError };
