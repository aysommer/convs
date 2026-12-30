import "./overview.css";
import { Icon } from "@/app/Workspace";
import { createSignal, onMount, onCleanup, Show, type JSX } from "solid-js";
import { identityRequest } from "@/services/auth";
import { parseOwnProfile } from "@/services/profile";
import { en } from "@/i18n";
/** Member navigation reuses the active session. */
export type OverviewProps = {
  navigate: (event: MouseEvent, path: string) => void;
};
/** Show the member's public identity without exposing service details. */
export default function Overview(props: OverviewProps): JSX.Element {
  const [name, setName] = createSignal("");
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  onMount(async () => {
    const r = await identityRequest(
      "me/profile",
      "GET",
      undefined,
      controller.signal,
    );
    if (r.ok && !controller.signal.aborted)
      setName(parseOwnProfile(r.data)?.display_name ?? "");
  });
  return (
    <div class="screen home">
      <section class="overview-summary">
        <h1>{en.overviewTitle}</h1>
        <Show when={name()}>{(value) => <h2>{value()}</h2>}</Show>
      </section>
      <nav class="shortcuts" aria-label="Quick access">
        <h2>Quick access</h2>
        <div>
          <a href="/profile" onClick={(e) => props.navigate(e, "/profile")}>
            <Icon name="profile" />
            Edit profile
          </a>
          <a href="/friends" onClick={(e) => props.navigate(e, "/friends")}>
            <Icon name="friends" />
            Connections
          </a>
        </div>
      </nav>
    </div>
  );
}
