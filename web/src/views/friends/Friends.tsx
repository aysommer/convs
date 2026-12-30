import "./friends.css";
import "@/controls/sections.css";
import "@/controls/note.css";
import type { JSX } from "solid-js";
import { createSignal, For, Show, onMount, onCleanup } from "solid-js";
import { Surface } from "@/controls/surface";
import { Button } from "@/controls/button";
import { TextField } from "@/controls/text-field";
import { identityRequest, issue } from "@/services/auth";
import { parsePeople, peoplePath } from "@/services/connections";
import type { Person, PeoplePage, Action } from "@/services/connections";
import { Name, actionLabels } from "./Person";
import { Skeleton } from "@/app/Skeleton";
import { lazy, Suspense } from "solid-js";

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
const Lists = lazy(() => import("./Lists"));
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
      <Show
        when={mode() === "people"}
        fallback={
          <Suspense fallback={<Skeleton kind="fields" />}>
            <Lists />
          </Suspense>
        }
      >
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
              <Show
                when={busy()}
                fallback={<p role="status">Connections unavailable.</p>}
              >
                <Skeleton kind="people" />
              </Show>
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
