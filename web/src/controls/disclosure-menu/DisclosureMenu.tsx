import "../menu.css";
import "../button.css";
import "../button/button.css";
import type { JSX } from "solid-js";
import { For } from "solid-js";
import { Button } from "../button";

/** Actions run after focus returns to the disclosure trigger. */
export type DisclosureMenuProps = {
  label: string;
  items: readonly { label: string; action: () => void }[];
};

/** Closes the disclosure and returns focus to its trigger before running an action. */
export function DisclosureMenu(props: DisclosureMenuProps): JSX.Element {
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
