import type { ParentComponent } from "solid-js";

export const Surface: ParentComponent<{ class?: string }> = (props) => (
  <section class={`surface ${props.class ?? ""}`}>{props.children}</section>
);
