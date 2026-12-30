import "./feedback.css";
import type { JSX } from "solid-js";
import { Show } from "solid-js";
import { Button } from "../button";

/** The retry label defaults to Retry when a handler is supplied. */
export type FeedbackProps = {
  kind: "loading" | "empty" | "error" | "denied" | "ready";
  title: string;
  description: string;
  retry?: () => void;
  retryLabel?: string;
};

/** Announces changes in status and offers a labelled retry action when supplied. */
export function Feedback(props: FeedbackProps): JSX.Element {
  return (
    <div
      class="feedback"
      role={
        props.kind === "error" || props.kind === "denied" ? "alert" : "status"
      }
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
        <Button onClick={() => props.retry?.()}>
          {props.retryLabel?.trim() || "Retry"}
        </Button>
      </Show>
    </div>
  );
}
