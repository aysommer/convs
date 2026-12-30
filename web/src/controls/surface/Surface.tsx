import "./surface.css";
import type { JSX } from "solid-js";
/** Optional layout classes extend the shared section styles. */
export type SurfaceProps = { class?: string; children?: JSX.Element };

/** Groups related content in a section with optional layout classes. */
export function Surface(props: SurfaceProps): JSX.Element {
  return (
    <section class={`surface ${props.class ?? ""}`}>{props.children}</section>
  );
}
