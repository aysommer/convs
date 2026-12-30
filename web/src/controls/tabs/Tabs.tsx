import { createUniqueId, For, Show } from "solid-js";
import type { JSX } from "solid-js";

export function Tabs<T extends string>(props: {
  label: string;
  entries: readonly { key: T; label: string; content: JSX.Element }[];
  value: T;
  choose: (key: T) => void;
}) {
  const group = createUniqueId();
  const buttons = new Map<T, HTMLButtonElement>();
  function keydown(event: KeyboardEvent, key: T) {
    const index = props.entries.findIndex((entry) => entry.key === key);
    const count = props.entries.length;
    if (!count) return;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (index + 1) % count;
        break;
      case "ArrowLeft":
        next = (index - 1 + count) % count;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const entry = props.entries[next];
    if (entry) {
      props.choose(entry.key);
      buttons.get(entry.key)?.focus();
    }
  }
  return (
    <div>
      <div role="tablist" aria-label={props.label} class="tabs tabs-border">
        <For each={props.entries}>
          {(entry) => (
            <button
              ref={(element) => buttons.set(entry.key, element)}
              type="button"
              class="tab action"
              classList={{ "tab-active": props.value === entry.key }}
              role="tab"
              id={`${group}-${entry.key}`}
              aria-selected={props.value === entry.key}
              aria-controls={`${group}-${entry.key}-panel`}
              tabindex={props.value === entry.key ? 0 : -1}
              onKeyDown={(event) => keydown(event, entry.key)}
              onClick={() => props.choose(entry.key)}
            >
              {entry.label}
            </button>
          )}
        </For>
      </div>
      <For each={props.entries}>
        {(entry) => (
          <div
            role="tabpanel"
            id={`${group}-${entry.key}-panel`}
            aria-labelledby={`${group}-${entry.key}`}
            hidden={props.value !== entry.key}
            tabindex="0"
          >
            <Show when={props.value === entry.key}>{entry.content}</Show>
          </div>
        )}
      </For>
    </div>
  );
}
