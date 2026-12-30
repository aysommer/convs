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
import { Surface, Button, TextField, SelectField } from "@/controls";
import { identityRequest, issue } from "@/services/auth";
import {
  parsePeople,
  parseLists,
  parseRelationship,
  peoplePath,
} from "@/services/connections";
import type {
  Person,
  PeoplePage,
  FriendList,
  Relationship,
  Action,
} from "@/services/connections";

const kinds = [
  ["friends", "Friends"],
  ["incoming", "Incoming requests"],
  ["outgoing", "Sent requests"],
  ["followers", "Followers"],
  ["following", "Following"],
  ["recommendations", "Suggestions"],
  ["muted", "Muted"],
  ["blocked", "Blocked"],
] as const;
/** Connection filter selected in the people view. */
type Kind = (typeof kinds)[number][0];
const actionLabels: Record<Action, string> = {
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
const rowActions: Record<Kind, Action[]> = {
  friends: ["remove", "mute"],
  incoming: ["accept", "decline"],
  outgoing: ["cancel"],
  followers: ["follow"],
  following: ["unfollow"],
  recommendations: ["request", "dismiss"],
  muted: ["unmute"],
  blocked: ["unblock"],
};
/** A blocked entry keeps its handle but omits navigation. */
type NameProps = { person: Person; blocked?: boolean };

/** Links to a visible profile and renders a plain handle for a blocked account. */
function Name(props: NameProps): JSX.Element {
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
            <p role="status">
              {loading()
                ? "Loading connections…"
                : "No visible list is available."}
            </p>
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
/** Switches between connection searches and private list management. */
export default function Friends(): JSX.Element {
  const [kind, setKind] = createSignal<Kind>("friends");
  const [q, setQ] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [page, setPage] = createSignal<PeoplePage>();
  const [offset, setOffset] = createSignal(0);
  const [busy, setBusy] = createSignal(false);
  const [note, setNote] = createSignal("");
  const [error, setError] = createSignal(false);
  const [mode, setMode] = createSignal<"people" | "lists">("people");
  let request: AbortController | undefined;
  onCleanup(() => request?.abort());
  /** Updates the message and its announcement severity together. */
  function notify(message: string, failed = false): void {
    setNote(message);
    setError(failed);
  }
  /** Refreshes the current view and ignores replies after cancellation. */
  async function load(k = kind(), search = query(), start = 0): Promise<void> {
    request?.abort();
    const c = new AbortController();
    request = c;
    setBusy(true);
    setPage(undefined);
    setKind(k);
    setQuery(search);
    setOffset(start);
    const r = await identityRequest(
      peoplePath("me/connections", k, search, start),
      "GET",
      undefined,
      c.signal,
    );
    if (c.signal.aborted) return;
    const p = r.ok ? parsePeople(r.data) : undefined;
    setPage(p);
    if (!p) notify("Could not load connections.", true);
    setBusy(false);
  }
  onMount(() => {
    const initial = location.hash === "#blocked" ? "blocked" : "friends";
    void load(initial);
  });
  /** Serializes relationship changes to prevent repeated submissions. */
  async function act(person: Person, action: Action): Promise<void> {
    if (busy()) return;
    const c = new AbortController();
    request?.abort();
    request = c;
    setBusy(true);
    notify("");
    const r = await identityRequest(
      "me/connections/" + person.id,
      "POST",
      { action },
      c.signal,
    );
    if (c.signal.aborted) return;
    if (r.ok) {
      notify("Connection updated.");
      await load();
    } else {
      notify(issue(r.status), true);
      setBusy(false);
    }
  }
  return (
    <div class="screen">
      <div class="page-heading">
        <h1>Connections</h1>
        <p>Manage friendships, follows and private lists.</p>
      </div>
      <div class="connection-actions">
        <Button
          variant={mode() === "people" ? "primary" : "secondary"}
          onClick={() => {
            setMode("people");
            void load();
          }}
        >
          People
        </Button>
        <Button
          variant={mode() === "lists" ? "primary" : "secondary"}
          onClick={() => {
            request?.abort();
            setBusy(false);
            setMode("lists");
          }}
        >
          Friend lists
        </Button>
      </div>
      <Show when={mode() === "people"} fallback={<Lists />}>
        <Surface>
          <div class="profile-tabs">
            <For each={kinds}>
              {([key, label]) => (
                <button
                  type="button"
                  class="btn btn-sm"
                  aria-pressed={kind() === key}
                  disabled={busy()}
                  onClick={() => {
                    notify("");
                    setQ("");
                    void load(key, "");
                  }}
                >
                  {label}
                </button>
              )}
            </For>
          </div>
          <form
            class="connection-search"
            onSubmit={(e) => {
              e.preventDefault();
              notify("");
              void load(kind(), q());
            }}
          >
            <TextField
              label="Search visible names or handles"
              value={q()}
              onInput={setQ}
            />
            <Button type="submit" busy={busy()}>
              Search
            </Button>
          </form>
          <Show when={note()}>
            <p
              class="save-note"
              classList={{ "save-error": error() }}
              role={error() ? "alert" : "status"}
            >
              {note()}
            </p>
          </Show>
          <Show
            when={page()}
            fallback={
              <p role="status">
                {busy() ? "Loading…" : "Connections unavailable."}
              </p>
            }
          >
            {(p) => (
              <>
                <For
                  each={p().items}
                  fallback={<p>No connections in this view.</p>}
                >
                  {(person) => (
                    <div class="person-row">
                      <Name person={person} blocked={kind() === "blocked"} />
                      <div class="connection-actions">
                        <For each={rowActions[kind()]}>
                          {(a) => (
                            <Button
                              busy={busy()}
                              onClick={() => void act(person, a)}
                            >
                              {actionLabels[a]}
                            </Button>
                          )}
                        </For>
                      </div>
                    </div>
                  )}
                </For>
                <div class="connection-actions">
                  <Show when={offset() > 0}>
                    <Button
                      onClick={() =>
                        void load(kind(), query(), Math.max(0, offset() - 50))
                      }
                    >
                      Previous page
                    </Button>
                  </Show>
                  <Show when={p().next_offset}>
                    {(next) => (
                      <Button
                        onClick={() => void load(kind(), query(), next())}
                      >
                        Next page
                      </Button>
                    )}
                  </Show>
                </div>
              </>
            )}
          </Show>
        </Surface>
      </Show>
    </div>
  );
}
/** Manages overlapping friend lists and discards stale member responses. */
function Lists(): JSX.Element {
  const [lists, setLists] = createSignal<FriendList[]>([]);
  const [selected, setSelected] = createSignal("");
  const [members, setMembers] = createSignal<PeoplePage>();
  const [friends, setFriends] = createSignal<PeoplePage>();
  const [friend, setFriend] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [listName, setListName] = createSignal("");
  const [rename, setRename] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [note, setNote] = createSignal("");
  const [error, setError] = createSignal(false);
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  let memberGeneration = 0,
    friendGeneration = 0;
  const [membersFailed, setMembersFailed] = createSignal(false);
  /** Updates the message and its announcement severity together. */
  function notify(value: string, failed = false): void {
    setNote(value);
    setError(failed);
  }
  /** Applies the response only if the selected list and request generation still match. */
  async function loadMembers(id: string, offset = 0): Promise<void> {
    const generation = ++memberGeneration;
    setMembersFailed(false);
    setMembers(undefined);
    const r = await identityRequest(
      peoplePath("me/friend-lists/" + id + "/members", "friends", "", offset),
      "GET",
      undefined,
      controller.signal,
    );
    if (
      !controller.signal.aborted &&
      selected() === id &&
      generation === memberGeneration
    ) {
      const parsed = r.ok ? parsePeople(r.data) : undefined;
      setMembers(parsed);
      if (!parsed) {
        setMembersFailed(true);
        notify("Could not load list members.", true);
      }
    }
  }
  /** Resets deletion confirmation when the selected list changes. */
  async function choose(id: string): Promise<void> {
    setSelected(id);
    setConfirmDelete(false);
    setRename(lists().find((l) => l.id === id)?.name ?? "");
    setMembers(undefined);
    if (id) await loadMembers(id);
  }
  /** Clears the previous selection before loading candidate members. */
  async function searchFriends(offset = 0): Promise<void> {
    const generation = ++friendGeneration;
    setFriend("");
    setFriends(undefined);
    const r = await identityRequest(
      peoplePath("me/connections", "friends", query(), offset),
      "GET",
      undefined,
      controller.signal,
    );
    if (!controller.signal.aborted && generation === friendGeneration) {
      const parsed = r.ok ? parsePeople(r.data) : undefined;
      setFriends(parsed);
      if (!parsed) notify("Could not load friends.", true);
    }
  }
  /** Loads private lists before requesting candidate friends. */
  async function initial(): Promise<void> {
    const r = await identityRequest(
      "me/friend-lists",
      "GET",
      undefined,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    const data = r.ok ? parseLists(r.data) : undefined;
    if (data) {
      setLists(data);
      await choose(data[0]?.id ?? "");
    } else notify("Could not load lists.", true);
    await searchFriends();
  }
  onMount(() => void initial());
  /** Refreshes list membership only after the server accepts the change. */
  async function save(
    path: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    if (busy()) return;
    setBusy(true);
    notify("");
    const r = await identityRequest(path, "POST", body, controller.signal);
    if (controller.signal.aborted) return;
    const data = r.ok ? parseLists(r.data) : undefined;
    if (data) {
      setLists(data);
      setListName("");
      notify("List updated.");
      await choose(
        data.some((l) => l.id === selected())
          ? selected()
          : (data[0]?.id ?? ""),
      );
    } else notify(issue(r.status), true);
    setBusy(false);
  }
  return (
    <Surface>
      <fieldset class="profile-form" disabled={busy()}>
        <h2>Private friend lists</h2>
        <p>
          Lists can overlap. Use them in privacy settings to restrict access.
        </p>
        <Show when={note()}>
          <p
            class="save-note"
            classList={{ "save-error": error() }}
            role={error() ? "alert" : "status"}
          >
            {note()}
          </p>
        </Show>
        <form
          class="connection-search"
          onSubmit={(e) => {
            e.preventDefault();
            void save("me/friend-lists", { name: listName() });
          }}
        >
          <TextField
            label="New list name"
            value={listName()}
            onInput={setListName}
          />
          <Button type="submit" busy={busy()} disabled={!listName().trim()}>
            Create list
          </Button>
        </form>
        <Show when={lists().length > 0} fallback={<p>No lists created yet.</p>}>
          <SelectField
            label="Select list"
            value={selected()}
            options={lists().map((l) => ({ value: l.id, label: l.name }))}
            onChange={(v) => void choose(v)}
          />
          <Show when={selected()}>
            <form
              class="connection-search"
              onSubmit={(e) => {
                e.preventDefault();
                void save("me/friend-lists/" + selected(), {
                  action: "rename",
                  name: rename(),
                });
              }}
            >
              <TextField
                label="List name"
                value={rename()}
                onInput={setRename}
              />
              <Button type="submit" busy={busy()}>
                Rename
              </Button>
            </form>
            <h3>Members</h3>
            <Show
              when={members()}
              fallback={
                <Show when={membersFailed()} fallback={<p>Loading members…</p>}>
                  <Button onClick={() => void loadMembers(selected())}>
                    Retry loading members
                  </Button>
                </Show>
              }
            >
              {(p) => (
                <>
                  <For each={p().items} fallback={<p>No members.</p>}>
                    {(person) => (
                      <div class="person-row">
                        <Name person={person} />
                        <Button
                          busy={busy()}
                          onClick={() =>
                            void save("me/friend-lists/" + selected(), {
                              action: "remove",
                              member: person.id,
                            })
                          }
                        >
                          Remove from list
                        </Button>
                      </div>
                    )}
                  </For>
                  <Show when={p().next_offset}>
                    {(next) => (
                      <Button
                        onClick={() => void loadMembers(selected(), next())}
                      >
                        Next members
                      </Button>
                    )}
                  </Show>
                </>
              )}
            </Show>
            <form
              class="connection-search"
              onSubmit={(e) => {
                e.preventDefault();
                void searchFriends();
              }}
            >
              <TextField
                label="Find a friend to add"
                value={query()}
                onInput={setQuery}
              />
              <Button type="submit">Find</Button>
            </form>
            <Show when={friends()}>
              {(p) => (
                <>
                  <SelectField
                    label="Friend"
                    value={friend()}
                    options={[
                      { value: "", label: "Choose a friend" },
                      ...p().items.map((x) => ({
                        value: x.id,
                        label: x.display_name ?? "@" + x.handle,
                      })),
                    ]}
                    onChange={setFriend}
                  />
                  <div class="connection-actions">
                    <Button
                      busy={busy()}
                      disabled={!friend()}
                      onClick={() =>
                        void save("me/friend-lists/" + selected(), {
                          action: "add",
                          member: friend(),
                        })
                      }
                    >
                      Add friend
                    </Button>
                    <Show when={p().next_offset}>
                      {(next) => (
                        <Button onClick={() => void searchFriends(next())}>
                          Next friends
                        </Button>
                      )}
                    </Show>
                  </div>
                </>
              )}
            </Show>
            <Button disabled={busy()} onClick={() => setConfirmDelete(true)}>
              Delete list
            </Button>
            <Show when={confirmDelete()}>
              <div class="comparison">
                <h3>Delete this list?</h3>
                <p>
                  Any privacy rule using this list becomes visible only to you.
                  Friendships are not removed.
                </p>
                <div class="connection-actions">
                  <Button
                    variant="primary"
                    busy={busy()}
                    onClick={() =>
                      void save("me/friend-lists/" + selected(), {
                        action: "delete",
                      })
                    }
                  >
                    Confirm deletion
                  </Button>
                  <Button onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            </Show>
          </Show>
        </Show>
      </fieldset>
    </Surface>
  );
}
