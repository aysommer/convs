import "./guest.css";
import type { JSX } from "solid-js";
import {
  createSignal,
  onCleanup,
  onMount,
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
/** Refresh the viewer after authentication changes the session. */
type GuestProps = { refresh: () => void };

/** Handles registration, verification, sign-in challenges and password recovery. */
export default function Guest(props: GuestProps): JSX.Element {
  const [tab, setTab] = createSignal<
    "signin" | "register" | "verify" | "recover" | "reset" | "resend" | "factor"
  >(location.pathname === "/register" ? "register" : "signin");
  const [feedback, setFeedback] = createSignal("");
  const [challenge, setChallenge] = createSignal("");
  const [mode, setMode] = createSignal<
    "loading" | "unavailable" | "closed" | "open" | "invite-only"
  >("loading");
  const controller = new AbortController();
  onCleanup(() => {
    controller.abort();
    setChallenge("");
  });
  onMount(async () => {
    const r = await identityRequest(
      "registration",
      "GET",
      undefined,
      controller.signal,
    );
    const mode = record(r.data).mode;
    if (!controller.signal.aborted)
      setMode(
        r.ok && (mode === "open" || mode === "invite-only" || mode === "closed")
          ? mode
          : "unavailable",
      );
  });
  const switchTab = (value: ReturnType<typeof tab>) => {
    history.replaceState(
      null,
      "",
      value === "register" ? "/register" : "/login",
    );
    setTab(value);
    setFeedback("");
    if (value !== "factor") setChallenge("");
  };
  /** Builds a cancellable form handler for a fixed account endpoint. */
  function action(
    path: string,
    next?: (r: ApiResult) => void,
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
      next?.(r);
      if (success) setFeedback(success);
    };
  }
  return (
    <Surface class="auth-surface">
      <div class="auth-tabs" aria-label="Account options">
        <Button
          variant={
            tab() === "signin" || tab() === "factor" ? "primary" : "quiet"
          }
          onClick={() => switchTab("signin")}
        >
          Sign in
        </Button>
        <Button
          variant={
            tab() === "register" || tab() === "verify" || tab() === "resend"
              ? "primary"
              : "quiet"
          }
          onClick={() => switchTab("register")}
        >
          Create account
        </Button>
        <Button
          variant={
            tab() === "recover" || tab() === "reset" ? "primary" : "quiet"
          }
          onClick={() => switchTab("recover")}
        >
          Recover access
        </Button>
      </div>
      <Show when={feedback()}>
        <Message text={feedback()} />
      </Show>
      <Switch>
        <Match when={tab() === "signin"}>
          <h2>Sign in</h2>
          <Form
            fields={[
              {
                key: "identity",
                label: "Handle or email",
                autocomplete: "username",
              },
              password,
            ]}
            title="Sign in"
            action={action("sessions", (r) => {
              const payload = record(r.data);
              if (
                payload.status === "factor_required" &&
                typeof payload.token === "string"
              ) {
                setChallenge(payload.token);
                setTab("factor");
              } else props.refresh();
            })}
          />
        </Match>
        <Match when={tab() === "factor"}>
          <h2>Two-factor authentication</h2>
          <Form
            fields={[factor]}
            title="Confirm"
            action={async (body, signal) => {
              const r = await identityRequest(
                "sessions/factor",
                "POST",
                { token: challenge(), code: body.code ?? "" },
                signal,
              );
              if (signal.aborted) return;
              if (r.ok) {
                setChallenge("");
                props.refresh();
              } else setFeedback(issue(r.status));
            }}
          />
        </Match>
        <Match when={tab() === "register"}>
          <h2>Create account</h2>
          <Show
            when={mode() === "open" || mode() === "invite-only"}
            fallback={
              <p role="status">
                {mode() === "closed"
                  ? "Registration is closed. Existing accounts can recover access."
                  : mode() === "unavailable"
                    ? "Registration availability could not be checked. Reload to try again."
                    : "Registration availability is being checked."}
              </p>
            }
          >
            <Form
              fields={[
                address,
                { key: "handle", label: "Handle", autocomplete: "username" },
                {
                  key: "display_name",
                  label: "Display name",
                  autocomplete: "name",
                },
                { ...newPassword, label: "Password" },
                ...(mode() === "invite-only"
                  ? [{ key: "invitation", label: "Invitation code" }]
                  : []),
              ]}
              title="Create account"
              note="Use at least 12 characters for your password."
              action={action(
                "accounts",
                () => switchTab("verify"),
                "If the account can be created, a confirmation code will be sent.",
              )}
            />
          </Show>
          <button
            class="text-link"
            type="button"
            onClick={() => switchTab("verify")}
          >
            Confirm an address
          </button>
        </Match>
        <Match when={tab() === "verify"}>
          <h2>Confirm your address</h2>
          <Form
            fields={[proof]}
            title="Confirm address"
            action={action(
              "verifications",
              () => switchTab("signin"),
              "Address confirmed. You can now sign in.",
            )}
          />
          <button
            class="text-link"
            type="button"
            onClick={() => switchTab("resend")}
          >
            Send another code
          </button>
        </Match>
        <Match when={tab() === "resend"}>
          <h2>Request a new confirmation code</h2>
          <Form
            fields={[address]}
            title="Send code"
            action={action(
              "verifications/resend",
              () => switchTab("verify"),
              "If confirmation is needed, a new code will be sent.",
            )}
          />
        </Match>
        <Match when={tab() === "recover"}>
          <h2>Recover access</h2>
          <Form
            fields={[address]}
            title="Send reset code"
            action={action(
              "recovery",
              () => switchTab("reset"),
              "If the address belongs to an eligible account, a code will be sent.",
            )}
          />
          <button
            class="text-link"
            type="button"
            onClick={() => switchTab("reset")}
          >
            I have a reset code
          </button>
        </Match>
        <Match when={tab() === "reset"}>
          <h2>Reset password</h2>
          <Form
            fields={[proof, newPassword]}
            title="Reset password"
            action={action(
              "recovery/complete",
              () => switchTab("signin"),
              "Password reset. Previous sessions have been revoked.",
            )}
          />
        </Match>
      </Switch>
    </Surface>
  );
}
