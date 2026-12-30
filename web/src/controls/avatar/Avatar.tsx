import "./avatar.css";
import type { JSX } from "solid-js";
/** The name supplies both the visible initial and the accessible label. */
export type AvatarProps = { name: string };

/** Displays the first character of a name with an accessible fallback. */
export function Avatar(props: AvatarProps): JSX.Element {
  return (
    <span
      class="avatar-placeholder"
      aria-label={props.name.trim() || "Unknown user"}
      role="img"
    >
      {Array.from(props.name.trim()).slice(0, 1).join("").toLocaleUpperCase() ||
        "?"}
    </span>
  );
}
