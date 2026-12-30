import { Skeleton } from "@/app/Skeleton";
import "@/controls/checkbox.css";
import "@/controls/check.css";
import "@/controls/compare.css";
import "@/controls/note.css";
import type { JSX } from "solid-js";
import {
  createSignal,
  For,
  Show,
  Switch,
  Match,
  onMount,
  onCleanup,
} from "solid-js";
import { Surface } from "@/controls/surface";
import { Button } from "@/controls/button";
import { identityRequest, issue } from "@/services/auth";
import {
  parsePeople,
  parseRelationship,
  peoplePath,
} from "@/services/connections";
import type { PeoplePage, Relationship, Action } from "@/services/connections";

import { Name, actionLabels } from "./Person";
/** The parent reloads or leaves the profile after a successful change. */
export type RelationshipControlsProps = {
  id: string;
  changed: (blocked: boolean) => void;
};

/** Applies one relationship change at a time and reports the resulting block state. */
export function RelationshipControls(
  props: RelationshipControlsProps,
): JSX.Element {
  const [relation, setRelation] = createSignal<Relationship>();
  const [busy, setBusy] = createSignal(false);
  const [follow, setFollow] = createSignal(false);
  const [note, setNote] = createSignal("");
  const [confirmBlock, setConfirmBlock] = createSignal(false);
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  onMount(async () => {
    const r = await identityRequest(
      "me/connections/" + props.id,
      "GET",
      undefined,
      controller.signal,
    );
    if (!controller.signal.aborted)
      setRelation(r.ok ? parseRelationship(r.data) : undefined);
  });
  /** Serializes relationship changes to prevent repeated submissions. */
  async function act(action: Action): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setNote("");
    const r = await identityRequest(
      "me/connections/" + props.id,
      "POST",
      { action, ...(action === "request" ? { follow: follow() } : {}) },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    const next = r.ok ? parseRelationship(r.data) : undefined;
    if (next) {
      setRelation(next);
      setConfirmBlock(false);
      props.changed(next.blocked);
    } else setNote(issue(r.status));
    setBusy(false);
  }
  /** Renders a relationship action with the shared pending state. */
  function RelationshipButton(props: { action: Action }): JSX.Element {
    return (
      <Button busy={busy()} onClick={() => void act(props.action)}>
        {actionLabels[props.action]}
      </Button>
    );
  }
  return (
    <Show when={relation()}>
      {(r) => (
        <Surface>
          <h2>Connection</h2>
          <Show when={note()}>
            <p role="alert" class="save-note save-error">
              {note()}
            </p>
          </Show>
          <p>
            {r().blocked
              ? "Blocked"
              : r().relationship === "friends"
                ? "Friends"
                : r().relationship === "incoming"
                  ? "Incoming friend request"
                  : r().relationship === "outgoing"
                    ? "Friend request sent"
                    : "Not friends"}
          </p>
          <Show
            when={!r().blocked}
            fallback={<RelationshipButton action={"unblock"} />}
          >
            <div class="connection-actions">
              <Switch>
                <Match when={r().relationship === "none"}>
                  {<RelationshipButton action={"request"} />}
                  <label class="check-row">
                    <input
                      type="checkbox"
                      class="checkbox"
                      checked={follow()}
                      onChange={(e) => setFollow(e.currentTarget.checked)}
                    />
                    Also follow
                  </label>
                </Match>
                <Match when={r().relationship === "incoming"}>
                  {<RelationshipButton action={"accept"} />}
                  {<RelationshipButton action={"decline"} />}
                </Match>
                <Match when={r().relationship === "outgoing"}>
                  {<RelationshipButton action={"cancel"} />}
                </Match>
                <Match when={r().relationship === "friends"}>
                  {<RelationshipButton action={"remove"} />}
                </Match>
              </Switch>
              {
                <RelationshipButton
                  action={r().following ? "unfollow" : "follow"}
                />
              }
              {<RelationshipButton action={r().muted ? "unmute" : "mute"} />}
              <Button disabled={busy()} onClick={() => setConfirmBlock(true)}>
                Block
              </Button>
            </div>
            <Show when={confirmBlock()}>
              <div class="comparison">
                <h3>Block this account?</h3>
                <p>
                  This removes friendship, pending requests and follows in both
                  directions. Public profiles can still be opened while signed
                  out.
                </p>
                <div class="connection-actions">
                  <Button
                    variant="primary"
                    busy={busy()}
                    onClick={() => void act("block")}
                  >
                    Confirm block
                  </Button>
                  <Button onClick={() => setConfirmBlock(false)}>Cancel</Button>
                </div>
              </div>
            </Show>
          </Show>
        </Surface>
      )}
    </Show>
  );
}
/** The account ID identifies the owner of the visibility-filtered list. */
export type VisibleFriendsProps = { id: string };

/** Requests only the selected page of visible friends or mutual connections. */
export function VisibleFriends(props: VisibleFriendsProps): JSX.Element {
  const [kind, setKind] = createSignal<"friends" | "mutual">("friends");
  const [page, setPage] = createSignal<PeoplePage>();
  const [requested, setRequested] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  let request: AbortController | undefined;
  onCleanup(() => request?.abort());
  /** Refreshes the current view and ignores replies after cancellation. */
  async function load(k: "friends" | "mutual", offset = 0): Promise<void> {
    request?.abort();
    const c = new AbortController();
    request = c;
    setKind(k);
    setPage(undefined);
    setRequested(true);
    setLoading(true);
    const r = await identityRequest(
      peoplePath("connections/" + props.id, k, "", offset),
      "GET",
      undefined,
      c.signal,
    );
    if (!c.signal.aborted) {
      setPage(r.ok ? parsePeople(r.data) : undefined);
      setLoading(false);
    }
  }
  return (
    <Surface>
      <h2>Connections</h2>
      <div class="connection-actions">
        <Button onClick={() => void load("friends")}>View friends</Button>
        <Button onClick={() => void load("mutual")}>Mutual friends</Button>
      </div>
      <Show when={requested()}>
        <Show
          when={page()}
          fallback={
            <Show
              when={loading()}
              fallback={<p role="status">No visible list is available.</p>}
            >
              <Skeleton kind="people" />
            </Show>
          }
        >
          {(p) => (
            <>
              <Show
                when={kind() === "mutual" && p().visible_count !== undefined}
              >
                <p>
                  {p().visible_count_exact ? "" : "At least "}
                  {p().visible_count} visible mutual{" "}
                  {p().visible_count === 1 ? "friend" : "friends"}
                </p>
              </Show>
              <For each={p().items} fallback={<p>No visible connections.</p>}>
                {(person) => (
                  <div class="person-row">
                    <Name person={person} />
                  </div>
                )}
              </For>
              <Show when={p().next_offset}>
                {(next) => (
                  <Button onClick={() => void load(kind(), next())}>
                    Next page
                  </Button>
                )}
              </Show>
            </>
          )}
        </Show>
      </Show>
    </Surface>
  );
}
