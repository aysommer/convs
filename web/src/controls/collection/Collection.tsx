import { Show, For } from "solid-js";
import type { JSX } from "solid-js";
import { Feedback } from "../feedback";

export function Collection<T>(props: {
  items: readonly T[];
  render: (item: T) => JSX.Element;
  emptyTitle: string;
  emptyDescription: string;
}) {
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
