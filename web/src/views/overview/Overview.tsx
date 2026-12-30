import "./overview.css";
import { AccountAction, Icon } from "@/app/Workspace";
import type { JSX } from "solid-js";
import { Show } from "solid-js";
import type { HealthState } from "@/services/health";
import type { Viewer } from "@/services/account";
import { Button } from "@/controls/button";
import { Feedback } from "@/controls/feedback";
import { Surface } from "@/controls/surface";
import { en } from "@/i18n";
/** Service readiness and viewer resolution can complete independently. */
export type OverviewProps = {
  status: HealthState;
  viewer: Viewer | undefined;
  viewerLoading: boolean;
  navigate: (event: MouseEvent, path: string) => void;
  retry: () => void;
};

/** Shows service readiness separately from the account check. */
export default function Overview(props: OverviewProps): JSX.Element {
  return (
    <div class="screen home">
      <div class="overview-flow">
        <div class="overview-summary">
          <div class="page-heading">
            <h1>{en.overviewTitle}</h1>
          </div>
          <Surface class="account-card">
            <h2>{en.accountTitle}</h2>
            <Show
              when={props.viewer}
              fallback={
                <p>
                  {props.viewerLoading
                    ? en.accountChecking
                    : en.sessionUnavailable}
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
        <AccountAction
          member={props.viewer?.kind === "member"}
          route="overview"
          navigate={props.navigate}
        />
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
      </div>
      <section class="shortcuts">
        <h2>Quick access</h2>
        <div>
          <Show when={props.viewer?.kind === "member"}>
            <a href="/profile">
              <Icon name="profile" />
              Profile
            </a>
            <a href="/friends">
              <Icon name="friends" />
              Connections
            </a>
          </Show>
          <a href="/account">
            <Icon name="account" />
            {en.accountTitle}
          </a>
          <a href="/appearance">
            <Icon name="appearance" />
            Theme preferences
          </a>
        </div>
      </section>
    </div>
  );
}
