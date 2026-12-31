import {
  createSignal,
  onMount,
  onCleanup,
  For,
  Show,
  type JSX,
} from "solid-js";
import { Button } from "@/controls/button";
import { Dialog } from "@/controls/dialog";
import type { Album, Photo, Update } from "./model";
import "./viewer.css";

type ViewerProps = {
  items: Photo[];
  albums: Album[];
  active: string;
  select: (id: string) => void;
  update: Update;
  message: string;
};
/** Use the same percentage offset for the square preview and the server crop. */
function Crop(props: { photo: Photo; update: Update }): JSX.Element {
  const [x, setX] = createSignal(50),
    [y, setY] = createSignal(50);
  return (
    <details>
      <summary>Set portrait</summary>
      <img
        class="portrait-crop"
        src={"/api/v1/photos/" + props.photo.id + "/full"}
        alt="Portrait preview"
        style={{ "object-position": x() + "% " + y() + "%" }}
      />
      <label>
        Horizontal crop
        <input
          type="range"
          min="0"
          max="100"
          value={x()}
          onInput={(e) => setX(e.currentTarget.valueAsNumber)}
        />
      </label>
      <label>
        Vertical crop
        <input
          type="range"
          min="0"
          max="100"
          value={y()}
          onInput={(e) => setY(e.currentTarget.valueAsNumber)}
        />
      </label>
      <p>
        Only viewers allowed to see both the album and your portrait can see
        this image.
      </p>
      <Button
        onClick={() =>
          void props.update({
            action: "portrait",
            id: props.photo.id,
            x: x(),
            y: y(),
          })
        }
      >
        Use portrait
      </Button>
    </details>
  );
}
/** Keep the dialog mounted while navigating so focus returns to the opening thumbnail. */
export default function Viewer(props: ViewerProps): JSX.Element {
  const current = () => props.items.find((p) => p.id === props.active);
  const [large, setLarge] = createSignal(false);
  function step(delta: number): void {
    const i = props.items.findIndex((p) => p.id === props.active);
    const p =
      props.items[(i + delta + props.items.length) % props.items.length];
    if (p) {
      setLarge(false);
      props.select(p.id);
    }
  }
  function keys(e: KeyboardEvent): void {
    if (
      !current() ||
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLTextAreaElement
    )
      return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      step(e.key === "ArrowLeft" ? -1 : 1);
    }
  }
  onMount(() => window.addEventListener("keydown", keys));
  onCleanup(() => window.removeEventListener("keydown", keys));
  return (
    <Dialog
      open={!!current()}
      close={() => props.select("")}
      closeLabel="Close"
      title="Photo"
    >
      <Show when={current()} keyed>
        {(p) => {
          const [missing, setMissing] = createSignal(false);
          return (
            <section class="photo-view">
              <div class="photo-row">
                <Button
                  disabled={props.items.length < 2}
                  onClick={() => step(-1)}
                >
                  Previous
                </Button>
                <Button onClick={() => setLarge(!large())}>
                  {large() ? "Fit" : "Enlarge"}
                </Button>
                <Button
                  disabled={props.items.length < 2}
                  onClick={() => step(1)}
                >
                  Next
                </Button>
              </div>
              <Show
                when={!missing()}
                fallback={<p role="alert">Photo unavailable.</p>}
              >
                <div class="picture-frame" classList={{ enlarged: large() }}>
                  <img
                    src={"/api/v1/photos/" + p.id + "/full"}
                    alt={p.alt || p.caption}
                    onError={() => setMissing(true)}
                  />
                </div>
                <p>{p.caption}</p>
                <Button
                  onClick={() =>
                    void props.update({
                      action: "save",
                      id: p.id,
                      save: !p.saved,
                    })
                  }
                >
                  {p.saved ? "Remove from saved" : "Save photo"}
                </Button>
                <Show when={props.albums.some((a) => a.id === p.album)}>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const data = new FormData(e.currentTarget);
                      void props.update({
                        action: "details",
                        id: p.id,
                        revision: p.revision,
                        caption: data.get("caption"),
                        alt: data.get("alt"),
                      });
                    }}
                  >
                    <label>
                      Caption
                      <input
                        name="caption"
                        maxLength={1000}
                        value={p.caption}
                      />
                    </label>
                    <label>
                      Alternative text
                      <input name="alt" maxLength={500} value={p.alt} />
                    </label>
                    <Button type="submit">Save details</Button>
                  </form>
                  <Crop photo={p} update={props.update} />
                  <Button
                    onClick={() =>
                      void props.update({ action: "cover", id: p.id })
                    }
                  >
                    Use as cover
                  </Button>
                  <Show when={props.albums.length > 1}>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const album = new FormData(e.currentTarget).get(
                          "album",
                        );
                        if (
                          confirm(
                            "Move this photo? People with access to the destination album may see it.",
                          )
                        )
                          void props.update({
                            action: "move",
                            id: p.id,
                            revision: p.revision,
                            album,
                            confirm: true,
                          });
                      }}
                    >
                      <label>
                        Destination album
                        <select name="album">
                          <For
                            each={props.albums.filter((a) => a.id !== p.album)}
                          >
                            {(a) => (
                              <option value={a.id}>
                                {a.title} ({a.audience})
                              </option>
                            )}
                          </For>
                        </select>
                      </label>
                      <Button type="submit">Move photo</Button>
                    </form>
                  </Show>
                  <Button
                    onClick={() =>
                      void props.update({
                        action: "trash",
                        id: p.id,
                        revision: p.revision,
                        restore: false,
                      })
                    }
                  >
                    Move to trash
                  </Button>
                </Show>
              </Show>
              <p role="status">{props.message}</p>
            </section>
          );
        }}
      </Show>
    </Dialog>
  );
}
