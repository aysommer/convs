import { createSignal, For, Show, onCleanup, type JSX } from "solid-js";
import { Button } from "@/controls/button";
import "./uploads.css";
/** The same request key survives retries after an interrupted response. */
type Job = {
  file: File;
  key: string;
  state: "Waiting" | "Uploading" | "Failed" | "Cancelled" | "Sent";
  percent: number;
};
/** Serialize requests to match the server's conversion budget. */
export default function Uploads(props: {
  album: string;
  reload: () => Promise<void>;
}): JSX.Element {
  const [jobs, setJobs] = createSignal<Job[]>([]);
  const [error, setError] = createSignal("");
  let active: XMLHttpRequest | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    active?.abort();
  });
  function change(job: Job, patch: Partial<Job>): void {
    Object.assign(job, patch);
    setJobs([...jobs()]);
  }
  function pump(): void {
    if (disposed || active) return;
    const job = jobs().find((j) => j.state === "Waiting");
    if (!job) return;
    const xhr = new XMLHttpRequest();
    active = xhr;
    change(job, { state: "Uploading", percent: 0 });
    xhr.open(
      "POST",
      "/api/v1/photos/upload?album=" + props.album + "&request=" + job.key,
    );
    xhr.timeout = 45000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable)
        change(job, { percent: Math.round((e.loaded * 100) / e.total) });
    };
    xhr.onloadend = async () => {
      if (disposed) return;
      if (xhr.status === 401) window.dispatchEvent(new Event("convs:expired"));
      if (job.state !== "Cancelled")
        change(job, { state: xhr.status === 200 ? "Sent" : "Failed" });
      if (xhr.status === 200) await props.reload();
      active = undefined;
      pump();
    };
    xhr.send(job.file);
  }
  function enqueue(files: FileList | null): void {
    if (!files) return;
    setError("");
    const next = jobs().filter((j) => j.state !== "Sent");
    for (const file of files) {
      if (next.length >= 20) {
        setError("Select up to 20 files at a time.");
        break;
      }
      if (
        !["image/jpeg", "image/png"].includes(file.type) ||
        file.size > 10485760 ||
        !file.size
      ) {
        setError("Skipped unsupported files. Choose JPEG or PNG up to 10 MiB.");
        continue;
      }
      next.push({
        key: crypto.randomUUID(),
        file,
        state: "Waiting",
        percent: 0,
      });
    }
    setJobs(next);
    pump();
  }
  return (
    <section
      class="photo-upload"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        enqueue(e.dataTransfer?.files ?? null);
      }}
    >
      <label>
        Drop photos here or choose files
        <input
          type="file"
          accept="image/jpeg,image/png"
          multiple
          onChange={(e) => {
            enqueue(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />
      </label>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
      <For each={jobs()}>
        {(j) => {
          const state = () => {
            jobs();
            return j.state;
          };
          return (
            <div class="photo-row">
              <span>{j.file.name}</span>
              <span role="status">{state()}</span>
              <Show when={state() === "Uploading"}>
                <progress
                  aria-label={j.file.name}
                  max={100}
                  value={(jobs(), j.percent)}
                />
              </Show>
              <Show when={state() === "Uploading" || state() === "Waiting"}>
                <Button
                  onClick={() => {
                    const running = j.state === "Uploading";
                    change(j, { state: "Cancelled" });
                    if (running) active?.abort();
                  }}
                >
                  Cancel
                </Button>
              </Show>
              <Show when={state() === "Failed" || state() === "Cancelled"}>
                <Button
                  onClick={() => {
                    change(j, { state: "Waiting" });
                    pump();
                  }}
                >
                  Retry
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => setJobs(jobs().filter((x) => x !== j))}
                >
                  Remove
                </Button>
              </Show>
            </div>
          );
        }}
      </For>
    </section>
  );
}
