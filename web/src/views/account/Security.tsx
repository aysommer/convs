import { Skeleton } from "@/app/Skeleton";
import "./security.css";
import "@/controls/collection/collection.css";
import type { JSX } from "solid-js";
import {
  parseSecurity,
  type SecurityInfo,
  type Session,
  type Invitation,
} from "@/services/security";
import {
  createSignal,
  onCleanup,
  onMount,
  For,
  Show,
  Switch,
  Match,
} from "solid-js";
import { Button } from "@/controls/button";
import { Surface } from "@/controls/surface";
import { identityRequest, issue, record } from "@/services/auth";
import type { ApiResult } from "@/services/auth";
import {
  Message,
  Form,
  type FormProps,
  address,
  password,
  newPassword,
  proof,
  factor,
} from "./Fields";
/** Formats a server timestamp in the viewer’s local time zone. */
function date(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
/** Refresh the viewer when an operation rotates or revokes the active session. */
type SecurityProps = { refresh: () => void };

/** Loads account security settings and clears temporary secrets on unmount. */
export default function Security(props: SecurityProps): JSX.Element {
  const [security, setSecurity] = createSignal<SecurityInfo>();
  const [sessions, setSessions] = createSignal<Session[]>([]);
  const [invites, setInvites] = createSignal<Invitation[]>([]);
  const [feedback, setFeedback] = createSignal("");
  const [seed, setSeed] = createSignal("");
  const [codes, setCodes] = createSignal<string[]>([]);
  const [invitation, setInvitation] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const controller = new AbortController();
  onCleanup(() => {
    controller.abort();
    setSeed("");
    setCodes([]);
    setInvitation("");
  });
  let generation = 0;
  /** Refreshes the current view and ignores replies after cancellation. */
  async function load(): Promise<void> {
    const request = ++generation;
    const r = await Promise.all(
      ["security", "sessions", "invitations"].map((p) =>
        identityRequest(p, "GET", undefined, controller.signal),
      ),
    );
    if (controller.signal.aborted || request !== generation) return;
    if (r.some((x) => x.status === 401)) {
      props.refresh();
      return;
    }
    if (!r.every((x) => x.ok)) {
      setFeedback("Account details could not be loaded.");
      return;
    }
    const data = parseSecurity(r[0]?.data, r[1]?.data, r[2]?.data);
    if (!data) {
      setFeedback("Account details could not be verified.");
      return;
    }
    setSecurity(data.security);
    setSessions(data.sessions);
    setInvites(data.invitations);
  }
  onMount(() => void load());
  /** Builds a cancellable form handler for a fixed account endpoint. */
  function action(
    path: string,
    done?: (r: ApiResult) => void,
    success?: string,
  ): FormProps["action"] {
    return async (body: Record<string, string>, signal: AbortSignal) => {
      setFeedback("");
      const r = await identityRequest(path, "POST", body, signal);
      if (signal.aborted) return;
      if (!r.ok) {
        setFeedback(issue(r.status));
        return;
      }
      done?.(r);
      if (success) setFeedback(success);
    };
  }
  /** Revokes the selected record and refreshes the affected session state. */
  async function remove(path: string, current = false): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setFeedback("");
    try {
      const r = await identityRequest(
        path,
        "DELETE",
        undefined,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!r.ok) {
        setFeedback(issue(r.status));
        return;
      }
      if (current) props.refresh();
      else await load();
    } finally {
      setBusy(false);
    }
  }
  /** Runs an account action that requires no form values. */
  async function simple(
    path: string,
    done: (r: ApiResult) => void,
  ): Promise<void> {
    if (busy()) return;
    setBusy(true);
    try {
      await action(path, done)({}, controller.signal);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div class="screen">
      <Show when={feedback()}>
        <Message text={feedback()} />
      </Show>
      <Show
        when={security() || feedback()}
        fallback={<Skeleton kind="sessions" />}
      >
        <Show
          when={codes().length > 0}
          fallback={
            <>
              <Surface>
                <h2 id="sessions">Active sessions</h2>
                <ul class="collection auth-list">
                  <For each={sessions()}>
                    {(s) => (
                      <li>
                        <div>
                          <strong>
                            {s.current ? "Current session" : "Other session"}
                          </strong>
                          <p>Last active: {date(s.last_seen_at)}</p>
                          <p>Expires: {date(s.expires_at)}</p>
                        </div>
                        <Button
                          busy={busy()}
                          onClick={() =>
                            void remove("sessions/" + s.id, s.current)
                          }
                        >
                          Sign out
                        </Button>
                      </li>
                    )}
                  </For>
                </ul>
                <Button
                  busy={busy()}
                  onClick={() => {
                    if (confirm("Sign out of every session?"))
                      void simple("sessions/logout-all", props.refresh);
                  }}
                >
                  Sign out everywhere
                </Button>
              </Surface>
              <Surface>
                <h2>Confirm your identity</h2>
                <p>Credential changes require recent authentication.</p>
                <Form
                  fields={[
                    password,
                    {
                      ...factor,
                      key: "factor",
                      optional: security()?.factor_enabled !== true,
                    },
                  ]}
                  title="Confirm identity"
                  action={action("sessions/reauth", props.refresh)}
                />
              </Surface>
              <Surface>
                <h2>Sign-in address</h2>
                <p>{security()?.email ?? "Loading address…"}</p>
                <Form
                  fields={[{ ...address, label: "New email address" }]}
                  title="Send confirmation"
                  action={action(
                    "credentials/email",
                    undefined,
                    "If the address is available, a confirmation code will be sent.",
                  )}
                />
                <Form
                  fields={[proof]}
                  title="Confirm new address"
                  action={action("credentials/email/confirm", props.refresh)}
                />
              </Surface>
              <Surface>
                <h2>Password</h2>
                <Form
                  fields={[newPassword]}
                  title="Change password"
                  note="Use at least 12 characters."
                  action={action("credentials/password", props.refresh)}
                />
              </Surface>
              <Surface>
                <h2>Two-factor authentication</h2>
                <Switch>
                  <Match when={security()?.factor_enabled === false}>
                    <Show
                      when={seed()}
                      fallback={
                        <Button
                          busy={busy()}
                          onClick={() =>
                            void simple("factors/enrollment", (r) => {
                              const s = record(r.data).secret;
                              if (typeof s === "string") setSeed(s);
                            })
                          }
                        >
                          Set up authenticator
                        </Button>
                      }
                    >
                      <p>
                        Enter this secret into your authenticator. Use a
                        time-based six-digit code with a 30-second period.
                      </p>
                      <code class="auth-secret">{seed()}</code>
                      <Form
                        fields={[{ ...factor, label: "Six-digit code" }]}
                        title="Enable second factor"
                        action={action("factors/confirm", (r) => {
                          const items = record(r.data).recovery_codes;
                          if (
                            Array.isArray(items) &&
                            items.every((x) => typeof x === "string")
                          )
                            setCodes(items);
                          setSeed("");
                        })}
                      />
                    </Show>
                  </Match>
                  <Match when={security()?.factor_enabled === true}>
                    <p>Two-factor authentication is enabled.</p>
                    <Show when={security()?.privileged !== true}>
                      <Form
                        fields={[factor]}
                        title="Disable second factor"
                        action={action("factors/disable", props.refresh)}
                      />
                    </Show>
                  </Match>
                </Switch>
              </Surface>
              <Surface>
                <h2>Invitations</h2>
                <Button
                  busy={busy()}
                  onClick={() =>
                    void simple("invitations", (r) => {
                      const token = record(r.data).token;
                      if (typeof token === "string") setInvitation(token);
                      void load();
                    })
                  }
                >
                  Create invitation
                </Button>
                <Show when={invitation()}>
                  <p>Share this one-time code with the person you invite.</p>
                  <code class="auth-secret">{invitation()}</code>
                  <Button onClick={() => setInvitation("")}>Hide code</Button>
                </Show>
                <ul class="collection auth-list">
                  <For each={invites()}>
                    {(i) => (
                      <li>
                        <div>
                          <strong>{i.status}</strong>
                          <p>Expires: {date(i.expires_at)}</p>
                        </div>
                        <Show when={i.status === "available"}>
                          <Button
                            busy={busy()}
                            onClick={() => {
                              setInvitation("");
                              void remove("invitations/" + i.id);
                            }}
                          >
                            Revoke
                          </Button>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </Surface>
            </>
          }
        >
          <Surface>
            <h2>Save your recovery codes</h2>
            <p>
              Each code works once. Keep them somewhere private. They are shown
              only now.
            </p>
            <ul class="collection recovery-codes">
              <For each={codes()}>
                {(code) => (
                  <li>
                    <code>{code}</code>
                  </li>
                )}
              </For>
            </ul>
            <Button
              variant="primary"
              onClick={() => {
                setCodes([]);
                props.refresh();
              }}
            >
              I have saved my codes
            </Button>
          </Surface>
        </Show>
      </Show>
    </div>
  );
}
