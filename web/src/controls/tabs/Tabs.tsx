import "../tab.css";
import "./tabs.css";
import { createMemo, createUniqueId, For, Show, onCleanup } from "solid-js";
import type { JSX } from "solid-js";

/** Each key must be unique and stable across updates. The owner controls selection. */
export type TabsProps<T extends string> = {
  label: string;
  entries: readonly { key: T; label: string; content: JSX.Element }[];
  value: T;
  choose: (key: T) => void;
};

/** Supports arrow, Home and End navigation across the current tab set. */
export function Tabs<T extends string>(props: TabsProps<T>): JSX.Element {
  const group = createUniqueId();
  const buttons = new Map<T, HTMLButtonElement>();
  // A removed selection must leave one tab reachable by keyboard.
  const active = createMemo<T | undefined>(
    () =>
      props.entries.find((e) => e.key === props.value)?.key ??
      props.entries[0]?.key,
  );
  /** Moves focus and selection together, wrapping at the ends of the tab list. */
  function keydown(event: KeyboardEvent, key: T): void {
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
              ref={(element) => {
                const key = entry.key;
                buttons.set(key, element);
                onCleanup(() => {
                  if (buttons.get(key) === element) buttons.delete(key);
                });
              }}
              type="button"
              class="tab action"
              classList={{ "tab-active": active() === entry.key }}
              role="tab"
              id={`${group}-${entry.key}`}
              aria-selected={active() === entry.key}
              aria-controls={`${group}-${entry.key}-panel`}
              tabindex={active() === entry.key ? 0 : -1}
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
            hidden={active() !== entry.key}
            tabindex="0"
          >
            <Show when={active() === entry.key}>{entry.content}</Show>
          </div>
        )}
      </For>
    </div>
  );
}
