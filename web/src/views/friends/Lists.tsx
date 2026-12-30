import "@/controls/forms.css";
import "@/controls/compare.css";
import type { JSX } from "solid-js";
import { createSignal, For, Show, onMount, onCleanup } from "solid-js";
import { Surface } from "@/controls/surface";
import { Button } from "@/controls/button";
import { TextField } from "@/controls/text-field";
import { SelectField } from "@/controls/select-field";
import { identityRequest, issue } from "@/services/auth";
import { parsePeople, parseLists, peoplePath } from "@/services/connections";
import type { PeoplePage, FriendList } from "@/services/connections";

import { Name } from "./Person";
import { Skeleton } from "@/app/Skeleton";
/** Manages overlapping friend lists and discards stale member responses. */
export default function Lists(): JSX.Element {
  const [initializing, setInitializing] = createSignal(true);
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
    setInitializing(false);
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
        <Show
          when={lists().length > 0}
          fallback={
            <Show when={initializing()} fallback={<p>No lists created yet.</p>}>
              <Skeleton kind="people" />
            </Show>
          }
        >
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
                <Show
                  when={membersFailed()}
                  fallback={<Skeleton kind="people" />}
                >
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
