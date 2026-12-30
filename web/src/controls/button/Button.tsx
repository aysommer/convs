import { splitProps } from "solid-js";
import type { JSX } from "solid-js";

export function Button(
  props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: "primary" | "secondary" | "quiet";
    busy?: boolean;
  },
) {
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
      aria-busy={local.busy || undefined}
    >
      {local.children}
    </button>
  );
}
