import { checkHealth, type HealthState } from "@/services/health";
import { Feedback } from "@/controls/feedback";
import { en } from "@/i18n";
import { Skeleton } from "@/app/Skeleton";
import "./settings.css";
import "../profile/details.css";
import "@/controls/forms.css";
import "@/controls/check.css";
import "@/controls/checkbox.css";
import "@/controls/compare.css";
import "@/controls/note.css";
import type { JSX } from "solid-js";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Surface } from "@/controls/surface";
import { Button } from "@/controls/button";
import { identityRequest, issue } from "@/services/auth";
import { parseSettings } from "@/services/profile";
import type { Settings as SettingsData } from "@/services/profile";

/** Saves alert preferences and preserves a conflicting draft until the user reloads. */
export default function Settings(props: {
  session: string;
  refresh: () => void;
}): JSX.Element {
  const [status, setStatus] = createSignal<HealthState>("loading");
  const [leaving, setLeaving] = createSignal(false);
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  /** Only probe readiness on this page. */
  async function retry(): Promise<void> {
    setStatus("loading");
    const result = await checkHealth(
      AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
    );
    if (!controller.signal.aborted) setStatus(result);
  }
  onMount(() => void retry());
  /** Revoke this session before returning to the sign-in page. */
  async function signOut(): Promise<void> {
    if (leaving()) return;
    setLeaving(true);
    const r = await identityRequest(
      "sessions/" + props.session,
      "DELETE",
      undefined,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    if (r.ok || r.status === 401) props.refresh();
    else {
      setLeaving(false);
      notify(issue(r.status), true);
    }
  }

  const [data, setData] = createSignal<SettingsData>();
  const [latest, setLatest] = createSignal<SettingsData>();
  const [busy, setBusy] = createSignal(false);
  const [note, setNote] = createSignal("");
  const [failed, setFailed] = createSignal(false);
  let request: AbortController | undefined;
  onCleanup(() => request?.abort());
  /** Updates the message and its announcement severity together. */
  function notify(message: string, error = false): void {
    setNote(message);
    setFailed(error);
  }
  /** Refreshes the current view and ignores replies after cancellation. */
  async function load(): Promise<void> {
    request?.abort();
    const c = new AbortController();
    request = c;
    setBusy(true);
    notify("");
    const r = await identityRequest("me/settings", "GET", undefined, c.signal);
    if (c.signal.aborted) return;
    const parsed = r.ok ? parseSettings(r.data) : undefined;
    setData(parsed);
    setLatest(undefined);
    setBusy(false);
    if (!parsed) notify("Could not load preferences.", true);
  }
  onMount(() => void load());
  /** Submits the current draft and handles a stale or rejected change. */
  async function save(): Promise<void> {
    const d = data();
    if (!d || busy() || latest()) return;
    request?.abort();
    const c = new AbortController();
    request = c;
    setBusy(true);
    notify("");
    const r = await identityRequest("me/settings", "PATCH", d, c.signal);
    if (c.signal.aborted) return;
    const parsed = r.ok ? parseSettings(r.data) : undefined;
    if (parsed) {
      setData(parsed);
      notify("Preferences saved.");
    } else if (r.status === 409) {
      const current = await identityRequest(
        "me/settings",
        "GET",
        undefined,
        c.signal,
      );
      if (c.signal.aborted) return;
      const next = current.ok ? parseSettings(current.data) : undefined;
      setLatest(next);
      notify(
        next
          ? "A newer version was saved. Review the current preferences."
          : "Preferences changed. Reload before saving.",
        true,
      );
    } else notify(issue(r.status), true);
    setBusy(false);
  }
  return (
    <div class="screen">
      <div class="page-heading">
        <h1>Settings</h1>
        <p>Manage your account, appearance and privacy.</p>
      </div>
      <Surface>
        <h2>Account and privacy</h2>
        <nav aria-label="Settings categories" class="settings-links">
          <a href="/settings/account">
            <strong>Account</strong>
            <span>Address, password and two-factor authentication</span>
          </a>
          <a href="/settings/appearance">
            <strong>Appearance</strong>
            <span>Light, dark or system theme</span>
          </a>
          <a href="/settings/privacy">
            <strong>Privacy</strong>
            <span>Profile access and audience controls</span>
          </a>
          <a href="/settings/account#sessions">
            <strong>Sessions</strong>
            <span>Active sessions and sign-out controls</span>
          </a>
          <a href="/friends#blocked">
            <strong>Blocked</strong>
            <span>Review blocked accounts</span>
          </a>
        </nav>
        <Button
          variant="quiet"
          disabled={leaving()}
          onClick={() => void signOut()}
        >
          Sign out
        </Button>
      </Surface>
      <Surface>
        <h2>Alerts</h2>
        <p>
          These preferences are saved to your account. Delivery starts when
          alerts are available.
        </p>
        <Show when={note()}>
          <p
            class="save-note"
            classList={{ "save-error": failed() }}
            role={failed() ? "alert" : "status"}
          >
            {note()}
          </p>
        </Show>
        <Show
          when={data()}
          fallback={
            busy() ? (
              <Skeleton kind="preferences" />
            ) : (
              <Button busy={busy()} onClick={() => void load()}>
                Load preferences
              </Button>
            )
          }
        >
          {(d) => (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <fieldset disabled={busy()} class="profile-form">
                <label class="check-row">
                  <input
                    class="checkbox"
                    type="checkbox"
                    checked={d().preferences.message_alerts}
                    onChange={(e) => {
                      const v = e.currentTarget.checked;
                      setData(
                        (x) =>
                          x && {
                            ...x,
                            preferences: {
                              ...x.preferences,
                              message_alerts: v,
                            },
                          },
                      );
                      notify("");
                    }}
                  />
                  Message alerts
                </label>
                <label class="check-row">
                  <input
                    class="checkbox"
                    type="checkbox"
                    checked={d().preferences.social_alerts}
                    onChange={(e) => {
                      const v = e.currentTarget.checked;
                      setData(
                        (x) =>
                          x && {
                            ...x,
                            preferences: { ...x.preferences, social_alerts: v },
                          },
                      );
                      notify("");
                    }}
                  />
                  Social alerts
                </label>
                <Show when={latest()}>
                  {(l) => (
                    <div class="comparison">
                      <h3>Current preferences</h3>
                      <dl class="profile-details">
                        <div>
                          <dt>Theme</dt>
                          <dd>{l().preferences.theme}</dd>
                        </div>
                        <div>
                          <dt>Message alerts</dt>
                          <dd>
                            {l().preferences.message_alerts ? "On" : "Off"}
                          </dd>
                        </div>
                        <div>
                          <dt>Social alerts</dt>
                          <dd>
                            {l().preferences.social_alerts ? "On" : "Off"}
                          </dd>
                        </div>
                      </dl>
                      <Button
                        onClick={() => {
                          setData(l());
                          setLatest(undefined);
                          notify("");
                        }}
                      >
                        Discard draft and load current version
                      </Button>
                    </div>
                  )}
                </Show>
                <Button
                  type="submit"
                  variant="primary"
                  busy={busy()}
                  disabled={!!latest()}
                >
                  Save preferences
                </Button>
              </fieldset>
            </form>
          )}
        </Show>
      </Surface>
      <Surface class="status-card">
        <div class="surface-header">
          <h2>{en.statusTitle}</h2>
          <Button
            variant="quiet"
            disabled={status() === "loading"}
            onClick={() => void retry()}
          >
            {en.retry}
          </Button>
        </div>
        <Feedback
          kind={
            status() === "ready"
              ? "ready"
              : status() === "loading"
                ? "loading"
                : "error"
          }
          title={
            status() === "ready"
              ? en.ready
              : status() === "loading"
                ? en.loading
                : en.unavailable
          }
          description={
            status() === "ready"
              ? en.readyDescription
              : status() === "loading"
                ? en.loadingDescription
                : en.unavailableDescription
          }
        />
      </Surface>
    </div>
  );
}
