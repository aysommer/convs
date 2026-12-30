import "../input.css";
import "../field.css";
import type { JSX } from "solid-js";
import { createUniqueId, Show } from "solid-js";

/** Controlled text value with a visible label and optional inline error. */
export type TextFieldProps = {
  label: string;
  value: string;
  onInput: (value: string) => void;
  error?: string;
  type?: "text" | "email" | "password";
  autocomplete?: string;
};

/** Connects the input to its label and any validation message. */
export function TextField(props: TextFieldProps): JSX.Element {
  const id = createUniqueId();
  return (
    <div class="field">
      <label for={id}>{props.label}</label>
      <input
        id={id}
        class="input field-input"
        type={props.type ?? "text"}
        value={props.value}
        autocomplete={props.autocomplete}
        aria-invalid={Boolean(props.error)}
        aria-describedby={props.error ? `${id}-error` : undefined}
        onInput={(event) => props.onInput(event.currentTarget.value)}
      />
      <Show when={props.error}>
        <p id={`${id}-error`} class="field-error">
          {props.error}
        </p>
      </Show>
    </div>
  );
}
