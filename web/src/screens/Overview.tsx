import { Show } from "solid-js";
import type { HealthState } from "../health";
import type { Viewer } from "../account";
import { Button, Feedback, Surface } from "../components/controls";
import { en } from "../messages";
export default function Overview(props: {
  status: HealthState;
  viewer: Viewer | undefined;
  viewerLoading: boolean;
  retry: () => void;
}) {
  return (
    <div class="screen">
      <div class="page-heading">
        <h1>{en.overviewTitle}</h1>
      </div>
      <Surface class="status-card">
        <div class="surface-header">
          <h2>{en.statusTitle}</h2>
          <Button
            variant="quiet"
            disabled={props.status === "loading"}
            onClick={props.retry}
          >
            {en.retry}
          </Button>
        </div>
        <Feedback
          kind={
            props.status === "ready"
              ? "ready"
              : props.status === "loading"
                ? "loading"
                : "error"
          }
          title={
            props.status === "ready"
              ? en.ready
              : props.status === "loading"
                ? en.loading
                : en.unavailable
          }
          description={
            props.status === "ready"
              ? en.readyDescription
              : props.status === "loading"
                ? en.loadingDescription
                : en.unavailableDescription
          }
        />
      </Surface>
      <Surface class="account-card">
        <h2>{en.accountTitle}</h2>
        <Show
          when={props.viewer}
          fallback={
            <p>
              {props.viewerLoading ? en.accountChecking : en.sessionUnavailable}
            </p>
          }
        >
          {(viewer) => (
            <p>
              {viewer().kind === "member"
                ? en.accountActive
                : en.accountUnavailable}
            </p>
          )}
        </Show>
      </Surface>
    </div>
  );
}
