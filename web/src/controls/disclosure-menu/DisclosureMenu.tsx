import { For } from "solid-js";
import { Button } from "../button";

export function DisclosureMenu(props: {
  label: string;
  items: readonly { label: string; action: () => void }[];
}) {
  let details!: HTMLDetailsElement;
  let summary!: HTMLElement;
  const close = () => {
    details.open = false;
    summary.focus();
  };
  return (
    <details
      ref={details}
      onKeyDown={(event) => {
        if (event.key === "Escape" && details.open) {
          event.preventDefault();
          close();
        }
      }}
    >
      <summary ref={summary} class="btn btn-ghost action">
        {props.label}
      </summary>
      <ul class="menu">
        <For each={props.items}>
          {(item) => (
            <li>
              <Button
                variant="quiet"
                onClick={() => {
                  close();
                  item.action();
                }}
              >
                {item.label}
              </Button>
            </li>
          )}
        </For>
      </ul>
    </details>
  );
}
