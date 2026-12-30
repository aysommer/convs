/** Readiness as presented by the overview. */
export type HealthState = "loading" | "ready" | "unavailable";

/** Treats missing and malformed readiness responses as unavailable. */
export function readHealth(value: unknown): HealthState {
  if (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    value.status === "ok"
  ) {
    return "ready";
  }
  return "unavailable";
}

/** Checks readiness without cookies, redirects or cached responses. */
export async function checkHealth(
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<HealthState> {
  try {
    const response = await request("/api/v1/health/ready", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal,
    });
    if (!response.ok) return "unavailable";
    return readHealth(await response.json());
  } catch {
    return "unavailable";
  }
}
