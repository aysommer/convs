/** HTTP status and an untrusted JSON payload. Status zero indicates a transport failure. */
export type ApiResult = { ok: boolean; status: number; data?: unknown };
/** Sends a cancellable same-origin request and leaves payload validation to the caller. */
export async function identityRequest(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ApiResult> {
  try {
    const response = await fetch(`/api/v1/${path}`, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...(method === "POST" || method === "PATCH"
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body ?? {}),
          }
        : {}),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    });
    // A protected read can uncover a revoked session before the next poll.
    if (
      response.status === 401 &&
      method === "GET" &&
      path !== "registration" &&
      !signal?.aborted
    )
      window.dispatchEvent(new Event("convs:expired"));
    let data: unknown;
    if (response.status !== 204) data = await response.json();
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0 };
  }
}
/** Treats malformed or absent objects as empty records for response validation. */
export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
/** Maps response codes to messages without displaying server-provided errors. */
export function issue(status: number): string {
  if (status === 401)
    return "The credentials or code could not be accepted. Sign in again if needed.";
  if (status === 403) return "This action is not available.";
  if (status === 409)
    return "This change conflicts with the current account state.";
  if (status === 422)
    return "Check the information and try again. A code may have expired.";
  if (status === 429)
    return "Too many attempts. Wait a minute before trying again.";
  return "The request could not be completed. Try again.";
}
