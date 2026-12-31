/** Recognized application screens and the fallback route. */
export type Route =
  | "overview"
  | "appearance"
  | "account"
  | "profile"
  | "privacy"
  | "settings"
  | "friends"
  | "photos"
  | "public-profile"
  | "missing";
/** Matches supported paths without accepting extra path segments. */
export function routeFor(pathname: string): Route {
  pathname = pathname.replace(
    /^\/settings\/(?=(?:account|privacy|appearance)\/?$)/,
    "/",
  );
  if (pathname === "/") return "overview";
  if (pathname === "/appearance" || pathname === "/appearance/")
    return "appearance";
  if (pathname === "/account" || pathname === "/account/") return "account";
  if (pathname === "/photos" || pathname === "/photos/") return "photos";
  if (pathname === "/friends" || pathname === "/friends/") return "friends";
  if (pathname === "/profile" || pathname === "/profile/") return "profile";
  if (pathname === "/privacy" || pathname === "/privacy/") return "privacy";
  if (pathname === "/settings" || pathname === "/settings/") return "settings";
  if (/^\/profiles\/[a-z0-9_]{3,32}\/?$/.test(pathname))
    return "public-profile";
  return "missing";
}
