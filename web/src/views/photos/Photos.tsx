import {
  createSignal,
  onMount,
  onCleanup,
  For,
  Show,
  lazy,
  Suspense,
  type JSX,
} from "solid-js";
import { identityRequest, issue } from "@/services/auth";
import { isId } from "@/services/connections";
import { Button } from "@/controls/button";
import { Skeleton } from "@/app/Skeleton";
import { parseLibrary, type Album, type Library, type Update } from "./model";
import "./photos.css";
const Uploads = lazy(() => import("./Uploads"));
const Viewer = lazy(() => import("./Viewer"));

/** Keep direct grants separate from the album's default audience. */
function AlbumForm(props: { album?: Album; update: Update }): JSX.Element {
  const a = props.album;
  async function save(
    e: SubmitEvent & { currentTarget: HTMLFormElement },
  ): Promise<void> {
    e.preventDefault();
    const form = e.currentTarget,
      d = new FormData(form);
    const audience = d.get("audience");
    const changed = !!a && a.audience !== audience && audience !== "private";
    if (changed && !confirm("Change who can see all photos in this album?"))
      return;
    const ok = await props.update({
      action: "album",
      id: a?.id ?? null,
      revision: a?.revision ?? 0,
      title: d.get("title"),
      description: d.get("description"),
      position: Number(d.get("position")),
      audience,
      comments: d.has("comments"),
      confirm: changed,
    });
    if (ok && !a) form.reset();
  }
  return (
    <details>
      <summary>{a ? "Album settings" : "New album"}</summary>
      <form onSubmit={save}>
        <label>
          Title
          <input required name="title" value={a?.title ?? ""} maxLength={100} />
        </label>
        <label>
          Description
          <textarea
            name="description"
            value={a?.description ?? ""}
            maxLength={1000}
          />
        </label>
        <label>
          Order
          <input
            name="position"
            type="number"
            min={0}
            max={9999}
            required
            value={a?.position ?? 0}
          />
        </label>
        <label>
          Audience
          <select name="audience" value={a?.audience ?? "private"}>
            <option value="private">Private</option>
            <option value="friends">Friends</option>
            <option value="members">Members</option>
          </select>
        </label>
        <p>
          Profile privacy limits this audience. Direct grants allow individual
          members to view the album separately.
        </p>
        <label>
          <input
            name="comments"
            type="checkbox"
            checked={a?.comments ?? false}
          />{" "}
          Allow comments
        </label>
        <Button variant="primary" type="submit">
          {a ? "Save album" : "Create album"}
        </Button>
      </form>
      <Show when={a}>
        {(album) => (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void props.update({
                  action: "grant",
                  album: album().id,
                  handle: new FormData(e.currentTarget).get("handle"),
                  allow: true,
                });
              }}
            >
              <label>
                Member handle
                <input name="handle" required maxLength={32} />
              </label>
              <Button type="submit">Grant access</Button>
            </form>
            <For each={album().grants}>
              {(handle) => (
                <div class="photo-row">
                  @{handle}
                  <Button
                    onClick={() =>
                      void props.update({
                        action: "grant",
                        album: album().id,
                        handle,
                        allow: false,
                      })
                    }
                  >
                    Revoke access
                  </Button>
                </div>
              )}
            </For>
          </>
        )}
      </Show>
    </details>
  );
}
/** Load only visible albums and keep each upload queue tied to one album. */
export default function Photos(): JSX.Element {
  const owner = new URLSearchParams(location.search).get("owner");
  const [data, setData] = createSignal<Library>(),
    [message, setMessage] = createSignal(""),
    [tab, setTab] = createSignal(""),
    [active, setActive] = createSignal(""),
    [count, setCount] = createSignal(12);
  const [viewerLoaded, setViewerLoaded] = createSignal(false);
  const controller = new AbortController();
  let generation = 0,
    busy = false;
  onCleanup(() => controller.abort());
  const album = () => data()?.albums.find((a) => a.id === tab());
  const items = () =>
    data()?.photos.filter((p) =>
      tab() === "trash"
        ? p.deleted
        : !p.deleted && (tab() === "saved" ? p.saved : p.album === tab()),
    ) ?? [];
  function choose(id: string): void {
    setTab(id);
    setCount(12);
    setMessage("");
    setActive("");
  }
  async function load(): Promise<void> {
    const request = ++generation;
    if (owner !== null && !isId(owner)) {
      setMessage("Unknown member.");
      return;
    }
    const r = await identityRequest(
      "photos" + (owner ? "?owner=" + owner : ""),
      "GET",
      undefined,
      controller.signal,
    );
    if (controller.signal.aborted || request !== generation) return;
    const library = r.ok ? parseLibrary(r.data) : undefined;
    setData(library);
    if (!library) {
      setMessage("Could not load photos.");
      return;
    }
    if (!tab() || (!album() && tab() !== "saved" && tab() !== "trash"))
      choose(library.albums[0]?.id ?? "");
    if (!items().some((p) => p.id === active())) setActive("");
  }
  onMount(() => void load());
  const update: Update = async (body) => {
    if (busy) return false;
    busy = true;
    setMessage("");
    try {
      const r = await identityRequest(
        "photos",
        "POST",
        body,
        controller.signal,
      );
      if (controller.signal.aborted) return false;
      if (!r.ok) {
        setMessage(
          r.status === 409
            ? "This photo or album changed. Reload before editing."
            : issue(r.status),
        );
        return false;
      }
      if (body.action === "album" && !body.id)
        choose((r.data as { id: string }).id);
      await load();
      if (data()) setMessage("Saved.");
      return true;
    } finally {
      busy = false;
    }
  };
  return (
    <div class="screen photos">
      <div class="page-heading">
        <h1>Photos</h1>
      </div>
      <Show when={message()}>
        <p role="status">{message()}</p>
      </Show>
      <Show
        when={data()}
        fallback={
          <Show when={message()} fallback={<Skeleton kind="photos" />}>
            <Button
              onClick={() => {
                setMessage("");
                void load();
              }}
            >
              Retry
            </Button>
          </Show>
        }
      >
        {(library) => (
          <>
            <Show when={library().mine}>
              <AlbumForm update={update} />
            </Show>
            <nav class="album-list" aria-label="Albums">
              <For each={library().albums}>
                {(a) => (
                  <button
                    type="button"
                    aria-pressed={tab() === a.id}
                    onClick={() => choose(a.id)}
                  >
                    <Show when={a.cover}>
                      {(cover) => (
                        <img
                          alt=""
                          loading="lazy"
                          src={"/api/v1/photos/" + cover() + "/thumb"}
                        />
                      )}
                    </Show>
                    {a.title}
                  </button>
                )}
              </For>
              <Show when={library().mine}>
                <button
                  type="button"
                  aria-pressed={tab() === "saved"}
                  onClick={() => choose("saved")}
                >
                  Saved
                </button>
                <button
                  type="button"
                  aria-pressed={tab() === "trash"}
                  onClick={() => choose("trash")}
                >
                  Trash
                </button>
              </Show>
            </nav>
            <Show when={!tab()}>
              <p>
                {library().mine
                  ? "Create an album to add photos."
                  : "No visible albums."}
              </p>
            </Show>
            <Show when={album()} keyed>
              {(a) => (
                <>
                  <h2>{a.title}</h2>
                  <p>{a.description}</p>
                  <Show when={library().mine}>
                    <AlbumForm album={a} update={update} />
                  </Show>
                </>
              )}
            </Show>
            <Show when={library().mine && album()?.id} keyed>
              {(id) => (
                <Suspense fallback={<p>Loading upload controls…</p>}>
                  <Uploads album={id} reload={load} />
                </Suspense>
              )}
            </Show>
            <Show when={tab() === "trash"}>
              <p>Deleted photos can be restored for 30 days.</p>
            </Show>
            <Show when={tab()}>
              <div class="photo-grid">
                <For
                  each={items().slice(0, count())}
                  fallback={<p>No photos here yet.</p>}
                >
                  {(p) => (
                    <Show
                      when={!p.deleted}
                      fallback={
                        <div>
                          <p>{p.caption || p.alt || "Deleted photo"}</p>
                          <Button
                            onClick={() =>
                              void update({
                                action: "trash",
                                id: p.id,
                                revision: p.revision,
                                restore: true,
                              })
                            }
                          >
                            Restore
                          </Button>
                        </div>
                      }
                    >
                      <button
                        type="button"
                        data-photo={p.id}
                        aria-label={p.alt || p.caption || "Open photo"}
                        onClick={() => {
                          setMessage("");
                          setActive(p.id);
                          setViewerLoaded(true);
                        }}
                      >
                        <img
                          loading="lazy"
                          src={"/api/v1/photos/" + p.id + "/thumb"}
                          alt={p.alt}
                        />
                      </button>
                    </Show>
                  )}
                </For>
              </div>
            </Show>
            <Show when={items().length > count()}>
              <Button onClick={() => setCount(count() + 12)}>Load more</Button>
            </Show>
            <Show when={viewerLoaded()}>
              <Suspense fallback={<p>Opening photo…</p>}>
                <Viewer
                  items={items()}
                  albums={library().mine ? library().albums : []}
                  message={message()}
                  active={active()}
                  select={setActive}
                  update={update}
                />
              </Suspense>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
