import "./connections.css";
import type { JSX } from "solid-js";
import { Show } from "solid-js";
import type { Person, Action } from "@/services/connections";

export const actionLabels: Record<Action, string> = {
  request: "Send request",
  accept: "Accept",
  decline: "Decline",
  cancel: "Cancel request",
  remove: "Remove friend",
  follow: "Follow",
  unfollow: "Unfollow",
  block: "Block",
  unblock: "Unblock",
  mute: "Mute",
  unmute: "Unmute",
  dismiss: "Dismiss",
};
/** A blocked entry keeps its handle but omits navigation. */
type NameProps = { person: Person; blocked?: boolean };

/** Links to a visible profile and renders a plain handle for a blocked account. */
export function Name(props: NameProps): JSX.Element {
  return (
    <div class="person-name">
      <strong>
        <Show when={!props.blocked} fallback={props.person.handle}>
          <a class="text-link" href={"/profiles/" + props.person.handle}>
            {props.person.display_name ?? "@" + props.person.handle}
          </a>
        </Show>
      </strong>
      <Show when={props.person.display_name}>
        <small>@{props.person.handle}</small>
      </Show>
    </div>
  );
}
