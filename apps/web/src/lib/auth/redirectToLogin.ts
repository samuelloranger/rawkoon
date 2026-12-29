import { redirect } from "@tanstack/react-router";

/** The signed-out guard redirect: login returns the visitor to where they were going. */
export function redirectToLogin(location: { href: string }) {
  return redirect({
    to: "/login",
    search: { redirect: location.href === "/" ? undefined : location.href },
  });
}
