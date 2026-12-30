import type { JSX } from "solid-js";
import Security from "./Security";
/** Reload the viewer after a session change. */
export type AccountProps = { refresh: () => void };
/** Account security is available only in the signed-in workspace. */
export default function Account(props: AccountProps): JSX.Element {
  return (
    <div class="screen">
      <div class="screen-heading">
        <h1>Account</h1>
      </div>
      <Security refresh={props.refresh} />
    </div>
  );
}
