import "../radio.css";
import "./choice.css";
import type { JSX } from "solid-js";
import { createUniqueId, For } from "solid-js";

/** The selected value and the callback use the same choice type. */
export type ChoiceGroupProps<T extends string> = {
  legend: string;
  value: T;
  choices: readonly { value: T; label: string; description: string }[];
  onChange: (value: T) => void;
};

/** Groups radio choices under a unique name and reports the selected value. */
export function ChoiceGroup<T extends string>(
  props: ChoiceGroupProps<T>,
): JSX.Element {
  const name = createUniqueId();
  return (
    <fieldset class="choice-group">
      <legend class="choice-legend">{props.legend}</legend>
      <div class="choice-grid">
        <For each={props.choices}>
          {(choice) => (
            <label
              class="choice-card"
              classList={{ selected: props.value === choice.value }}
            >
              <input
                class="radio radio-primary"
                type="radio"
                name={name}
                value={choice.value}
                checked={props.value === choice.value}
                onChange={() => props.onChange(choice.value)}
              />
              <span>
                <span class="choice-title">{choice.label}</span>
                <span class="choice-description">{choice.description}</span>
              </span>
            </label>
          )}
        </For>
      </div>
    </fieldset>
  );
}
