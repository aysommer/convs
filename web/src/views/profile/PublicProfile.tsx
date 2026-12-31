import { Suspense } from "solid-js";
import type { JSX } from "solid-js";
import { createSignal, Show, onCleanup, onMount, lazy } from "solid-js";
import { Surface } from "@/controls/surface";
import { identityRequest } from "@/services/auth";
import { parsePublicProfile } from "@/services/profile";
import type { PublicProfile } from "@/services/profile";
import { ProfileCard } from "./ProfileCard";
import { Skeleton } from "@/app/Skeleton";
const RelationshipControls = lazy(() =>
  import("@/views/friends/Relationships").then((m) => ({
    default: m.RelationshipControls,
  })),
);
const VisibleFriends = lazy(() =>
  import("@/views/friends/Relationships").then((m) => ({
    default: m.VisibleFriends,
  })),
);

/** The active account determines whether relationship actions are shown. */
export type PublicProfileScreenProps = {
  handle: string;
  account: string | undefined;
};

/** Loads a profile by handle and removes its projection after a block. */
export default function PublicProfileScreen(
  props: PublicProfileScreenProps,
): JSX.Element {
  const [profile, setProfile] = createSignal<PublicProfile>();
  const [state, setState] = createSignal<
    "loading" | "missing" | "failed" | "ready"
  >("loading");
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  /** Refreshes the current view and ignores replies after cancellation. */
  async function load(): Promise<void> {
    setProfile(undefined);
    setState("loading");
    const r = await identityRequest(
      "profiles/" + props.handle,
      "GET",
      undefined,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    const parsed = r.ok ? parsePublicProfile(r.data) : undefined;
    setProfile(parsed);
    setState(parsed ? "ready" : r.status === 404 ? "missing" : "failed");
  }
  onMount(() => void load());
  return (
    <div class="screen">
      <Show
        when={profile()}
        fallback={
          state() === "loading" ? (
            <Skeleton kind="portrait" />
          ) : (
            <Surface>
              <h1>
                {state() === "missing"
                  ? "Profile unavailable"
                  : state() === "failed"
                    ? "Could not load profile"
                    : "Loading profile"}
              </h1>
              <p>
                {state() === "missing"
                  ? "This profile does not exist or is not visible to you."
                  : state() === "failed"
                    ? "Try opening the page again."
                    : "Please wait."}
              </p>
            </Surface>
          )
        }
      >
        {(x) => (
          <>
            <ProfileCard profile={x()} />
            <a class="text-link" href={"/photos?owner=" + x().id}>
              Photos
            </a>
            <Suspense fallback={<Skeleton kind="people" />}>
              <Show when={props.account && props.account !== x().id}>
                <RelationshipControls
                  id={x().id}
                  changed={(blocked) => {
                    if (blocked) {
                      setProfile(undefined);
                      location.assign("/friends#blocked");
                    } else void load();
                  }}
                />
                <VisibleFriends id={x().id} />
              </Show>
            </Suspense>
          </>
        )}
      </Show>
    </div>
  );
}
