import type { JSX } from "solid-js";
import { Button } from "@/controls/button";
import { Surface } from "@/controls/surface";
import type { Viewer } from "@/services/account";
import { lazy, Switch, Match } from "solid-js";
import { Skeleton } from "@/app/Skeleton";
const Guest = lazy(() => import("./Guest"));
const Security = lazy(() => import("./Security"));
/** Loading distinguishes an unresolved viewer from a failed session check. */
export type AccountProps = {
  viewer: Viewer | undefined;
  refresh: () => void;
  loading: boolean;
};

/** Chooses the sign-in or security screen after resolving the viewer. */
export default function Account(props: AccountProps): JSX.Element {
  return (
    <div class="screen">
      <div class="screen-heading">
        <h1>Account</h1>
      </div>
      <Switch>
        <Match when={props.viewer?.kind === "member"}>
          <Security refresh={props.refresh} />
        </Match>
        <Match when={props.viewer?.kind === "anonymous"}>
          <Guest refresh={props.refresh} />
        </Match>
        <Match when={!props.loading}>
          <Surface>
            <p>Session could not be checked.</p>
            <Button onClick={props.refresh}>Check again</Button>
          </Surface>
        </Match>
        <Match when={props.loading}>
          <Surface>
            <Skeleton kind="credentials" />
          </Surface>
        </Match>
      </Switch>
    </div>
  );
}
