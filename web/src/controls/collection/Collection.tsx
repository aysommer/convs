import "./collection.css";
import { Show, For } from "solid-js";
import type { JSX } from "solid-js";
import { Feedback } from "../feedback";

/** The renderer receives each item in source order. Empty collections use the supplied copy. */
export type CollectionProps<T> = {
  items: readonly T[];
  render: (item: T) => JSX.Element;
  emptyTitle: string;
  emptyDescription: string;
};

/** Renders one list item per entry or an empty-state message. */
export function Collection<T>(props: CollectionProps<T>): JSX.Element {
  return (
    <Show
      when={props.items.length > 0}
      fallback={
        <Feedback
          kind="empty"
          title={props.emptyTitle}
          description={props.emptyDescription}
        />
      }
    >
      <ul class="collection">
        <For each={props.items}>{(item) => <li>{props.render(item)}</li>}</For>
      </ul>
    </Show>
  );
}
