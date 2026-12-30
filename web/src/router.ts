export type Route = "overview" | "appearance" | "account" | "missing";
export function routeFor(pathname: string): Route {
  if (pathname === "/") return "overview";
  if (pathname === "/appearance" || pathname === "/appearance/")
    return "appearance";
  if (pathname === "/account" || pathname === "/account/") return "account";
  return "missing";
}
