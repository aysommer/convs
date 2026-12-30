import "../button.css";
import "./button.css";
import { splitProps } from "solid-js";
import type { JSX } from "solid-js";

/** Native button attributes plus visual priority and a pending flag. */
export type ButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "quiet";
  busy?: boolean;
};

/** Forwards native button attributes and prevents repeat activation while busy. */
export function Button(props: ButtonProps): JSX.Element {
  const [local, rest] = splitProps(props, [
    "variant",
    "busy",
    "class",
    "children",
    "disabled",
  ]);
  return (
    <button
      type="button"
      {...rest}
      class={`btn action ${local.variant === "primary" ? "btn-primary" : local.variant === "quiet" ? "btn-ghost" : "btn-outline"} ${local.class ?? ""}`}
      disabled={local.disabled || local.busy}
      aria-busy={local.busy || rest["aria-busy"]}
    >
      {local.children}
    </button>
  );
}
