import "../select.css";
import "../field.css";
import type { JSX } from "solid-js";
import { createUniqueId, For } from "solid-js";

/** Option values identify choices independently of their display labels. */
export type SelectFieldProps<T extends string = string> = {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
};

/** Associates a visible label with a controlled selection. */
export function SelectField<T extends string>(
  props: SelectFieldProps<T>,
): JSX.Element {
  const id = createUniqueId();
  return (
    <div class="field">
      <label for={id}>{props.label}</label>
      <select
        class="select field-input"
        id={id}
        value={props.value}
        onChange={(event) => {
          const selected = props.options.find(
            (option) => option.value === event.currentTarget.value,
          );
          if (selected) props.onChange(selected.value);
        }}
      >
        <For each={props.options}>
          {(option) => <option value={option.value}>{option.label}</option>}
        </For>
      </select>
    </div>
  );
}
