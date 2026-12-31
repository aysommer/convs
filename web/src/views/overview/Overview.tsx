import "./overview.css";
import { Icon } from "@/app/Workspace";
import { createSignal, onMount, onCleanup, Show, type JSX } from "solid-js";
import { identityRequest } from "@/services/auth";

import { Button } from "@/controls/button";
import { parseOwnProfile, type OwnProfile } from "@/services/profile";
import { en } from "@/i18n";
/** Member navigation reuses the active session. */
export type OverviewProps = {
  navigate: (event: MouseEvent, path: string) => void;
};
/** Show the member's public identity without exposing service details. */
export default function Overview(props: OverviewProps): JSX.Element {
  const [profile, setProfile] = createSignal<OwnProfile>();
  const [editing, setEditing] = createSignal(false),
    [draft, setDraft] = createSignal(""),
    [busy, setBusy] = createSignal(false),
    [error, setError] = createSignal("");
  /** Update only a known revision so another editor's fields cannot be overwritten. */
  async function save(): Promise<void> {
    const p = profile();
    if (!p || busy()) return;
    setBusy(true);
    setError("");
    const r = await identityRequest(
      "me/profile",
      "PATCH",
      {
        revision: p.revision,
        handle: p.handle,
        display_name: p.display_name,
        fields: { ...p.fields, status: draft() },
      },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    setBusy(false);
    const saved = r.ok ? parseOwnProfile(r.data) : undefined;
    if (!saved) {
      setError(
        r.status === 409
          ? "Profile changed. Reload before saving."
          : "Could not save your status.",
      );
      return;
    }
    setProfile(saved);
    setEditing(false);
  }
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  onMount(async () => {
    const r = await identityRequest(
      "me/profile",
      "GET",
      undefined,
      controller.signal,
    );
    if (r.ok && !controller.signal.aborted) setProfile(parseOwnProfile(r.data));
  });
  return (
    <div class="screen home">
      <section class="overview-summary">
        <h1>{en.overviewTitle}</h1>
        <Show when={profile()}>
          {(p) => (
            <div class="status-editor">
              <h2>{p().display_name}</h2>
              <Show
                when={editing()}
                fallback={
                  <button
                    type="button"
                    class="text-link"
                    aria-label="Edit status"
                    onClick={() => {
                      setDraft(p().fields.status);
                      setError("");
                      setEditing(true);
                    }}
                  >
                    {p().fields.status || "Add a status"}
                  </button>
                }
              >
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save();
                  }}
                >
                  <label>
                    Status
                    <input
                      value={draft()}
                      maxLength={160}
                      onInput={(e) => setDraft(e.currentTarget.value)}
                    />
                  </label>
                  <p aria-live="polite">{draft()}</p>
                  <Show when={error()}>
                    <p role="alert">{error()}</p>
                  </Show>
                  <Button type="submit" busy={busy()}>
                    Save status
                  </Button>
                  <Button
                    variant="quiet"
                    disabled={busy()}
                    onClick={() => setEditing(false)}
                  >
                    Cancel
                  </Button>
                </form>
              </Show>
            </div>
          )}
        </Show>
      </section>
      <nav class="shortcuts" aria-label="Quick access">
        <h2>Quick access</h2>
        <div>
          <a href="/profile" onClick={(e) => props.navigate(e, "/profile")}>
            <Icon name="profile" />
            Edit profile
          </a>
          <a href="/friends" onClick={(e) => props.navigate(e, "/friends")}>
            <Icon name="friends" />
            Connections
          </a>
        </div>
      </nav>
    </div>
  );
}
