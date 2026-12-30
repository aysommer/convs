/** Validated session identity. Anonymous visitors have no account scope. */
export type Viewer =
  | { kind: "anonymous" }
  | { kind: "member"; account: string; scope: string; policy_revision: number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const nil = "00000000-0000-0000-0000-000000000000";
/** Checks identifiers and the policy revision before creating an account scope. */
export function readViewer(value: unknown): Viewer | undefined {
  if (typeof value !== "object" || !value || !("kind" in value)) return;
  if (value.kind === "anonymous") return { kind: "anonymous" };
  if (
    value.kind !== "member" ||
    !("account" in value) ||
    !("scope" in value) ||
    !("policy_revision" in value)
  )
    return;
  if (
    typeof value.account !== "string" ||
    typeof value.scope !== "string" ||
    !uuid.test(value.account) ||
    !uuid.test(value.scope) ||
    value.account === nil ||
    value.scope === nil ||
    typeof value.policy_revision !== "number" ||
    !Number.isSafeInteger(value.policy_revision) ||
    value.policy_revision < 1
  )
    return;
  return {
    kind: "member",
    account: value.account,
    scope: value.scope,
    policy_revision: value.policy_revision,
  };
}
/** Separates cached data by account, session and policy revision. */
export function scopeKey(viewer: Viewer | undefined): string | undefined {
  return viewer?.kind === "member"
    ? `${viewer.account}:${viewer.scope}:${viewer.policy_revision}`
    : undefined;
}
/** Retries once after a stale session cookie has been cleared. */
export async function fetchViewer(
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<Viewer | undefined> {
  try {
    const options: RequestInit = {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal,
    };
    let response = await request("/api/v1/viewer", options);
    if (response.status === 401 && !signal.aborted)
      response = await request("/api/v1/viewer", options);
    return response.ok ? readViewer(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

/** Cancels outstanding tasks and clears private data when the session changes. */
export class AccountScope {
  #key: string | undefined;
  #generation = 0;
  #pending = new Set<AbortController>();
  #data = new Map<string, unknown>();

  /** Invalidate pending commits before abort listeners run. */
  invalidate(): void {
    this.#generation++;
    for (const controller of this.#pending) controller.abort();
    this.#pending.clear();
    this.#data.clear();
    this.#key = undefined;
  }
  /** Preserve pending tasks only when the entire scope key matches. */
  switchTo(key: string | undefined): void {
    if (key === this.#key) return;
    this.invalidate();
    this.#key = key;
  }
  /** Start a scoped operation. Call finish when the request settles. */
  begin():
    | {
        signal: AbortSignal;
        commit: (key: string, value: unknown) => boolean;
        finish: () => void;
      }
    | undefined {
    if (!this.#key) return;
    const generation = this.#generation;
    const controller = new AbortController();
    this.#pending.add(controller);
    const current = () =>
      this.#generation === generation &&
      this.#pending.has(controller) &&
      !controller.signal.aborted;
    return {
      signal: controller.signal,
      commit: (key, value) => {
        if (!current()) return false;
        this.#data.set(key, value);
        return true;
      },
      finish: () => {
        this.#pending.delete(controller);
        controller.abort();
      },
    };
  }
  /** Return cached data only while the account scope is active. */
  get(key: string): unknown {
    return this.#key ? this.#data.get(key) : undefined;
  }
}
