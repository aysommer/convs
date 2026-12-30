import { Show } from "solid-js";
import { Button } from "../button";

export function Feedback(props: {
  kind: "loading" | "empty" | "error" | "denied" | "ready";
  title: string;
  description: string;
  retry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div
      class="feedback"
      role={
        props.kind === "error" || props.kind === "denied" ? "alert" : "status"
      }
      aria-live="polite"
    >
      <div class="feedback-heading">
        <span
          class="status-dot"
          classList={{
            "status-good": props.kind === "ready",
            "status-bad": props.kind === "error" || props.kind === "denied",
          }}
          aria-hidden="true"
        />
        <h2>{props.title}</h2>
      </div>
      <p>{props.description}</p>
      <Show when={props.retry}>
        <Button onClick={() => props.retry?.()}>{props.retryLabel}</Button>
      </Show>
    </div>
  );
}
