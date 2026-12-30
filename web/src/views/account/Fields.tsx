import "./auth.css";
import "@/controls/input.css";
import "@/controls/field.css";
import type { JSX } from "solid-js";
import { createSignal, onCleanup, For, Show } from "solid-js";
import { Button } from "@/controls/button";

/** A form entry with a request key and browser input constraints. */
type Field = {
  key: string;
  label: string;
  type?: "text" | "email" | "password";
  autocomplete?: string;
  optional?: boolean;
  min?: number;
};
export const address: Field = {
  key: "email",
  label: "Email address",
  type: "email",
  autocomplete: "email",
};
export const password: Field = {
  key: "password",
  label: "Password",
  type: "password",
  autocomplete: "current-password",
};
export const newPassword: Field = {
  ...password,
  label: "New password",
  autocomplete: "new-password",
  min: 12,
};
export const proof: Field = {
  key: "token",
  label: "One-time code",
  autocomplete: "one-time-code",
};
export const factor: Field = {
  key: "code",
  label: "Authenticator or recovery code",
  autocomplete: "one-time-code",
};
/** Status text for the current account operation. */
type MessageProps = { text: string };

/** Announces account feedback without moving focus. */
export function Message(props: MessageProps): JSX.Element {
  return (
    <p role="status" class="auth-message">
      {props.text}
    </p>
  );
}

/** Field keys become request keys. The action receives a signal scoped to this form. */
export type FormProps = {
  fields: Field[];
  title: string;
  action: (body: Record<string, string>, signal: AbortSignal) => Promise<void>;
  note?: string;
};

/** Collects nonempty fields and aborts the pending submission on unmount. */
export function Form(props: FormProps): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  let current: AbortController | undefined;
  onCleanup(() => current?.abort());
  return (
    <form
      class="auth-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy()) return;
        const form = event.currentTarget;
        const body: Record<string, string> = {};
        for (const [key, value] of new FormData(form))
          if (typeof value === "string" && value !== "") body[key] = value;
        setBusy(true);
        current = new AbortController();
        try {
          await props.action(body, current.signal);
        } finally {
          if (!current.signal.aborted) {
            form.reset();
            setBusy(false);
          }
        }
      }}
    >
      <Show when={props.note}>
        <p class="muted">{props.note}</p>
      </Show>
      <For each={props.fields}>
        {(field) => (
          <label class="field">
            <span>{field.label}</span>
            <input
              class="input field-input"
              name={field.key}
              type={field.type ?? "text"}
              autocomplete={field.autocomplete ?? "off"}
              minLength={field.min}
              maxLength={field.key === "password" ? 512 : 254}
              required={!field.optional}
              spellcheck={false}
              autocapitalize="off"
            />
          </label>
        )}
      </For>
      <Button type="submit" variant="primary" busy={busy()}>
        {props.title}
      </Button>
    </form>
  );
}
