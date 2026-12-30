import type { JSX } from "solid-js";
import { createEffect, createSignal, Show } from "solid-js";
import { ChoiceGroup } from "@/controls/choice-group";
import { Surface } from "@/controls/surface";
import type { ThemePreference } from "@/services/theme";
import { en } from "@/i18n";
const choices = [
  { value: "light", label: en.light, description: en.lightDescription },
  { value: "dark", label: en.dark, description: en.darkDescription },
  { value: "system", label: en.system, description: en.systemDescription },
] as const;
/** The pending flag prevents a second save until the first one finishes. */
export type AppearanceProps = {
  theme: ThemePreference;
  choose: (theme: ThemePreference) => void;
  busy: boolean;
  error: string;
  member: boolean;
};

/** Previews a theme choice while the account preference is being saved. */
export default function Appearance(props: AppearanceProps): JSX.Element {
  const [selected, setSelected] = createSignal(props.theme);
  createEffect(() => {
    if (!props.busy) setSelected(props.theme);
  });
  return (
    <div class="screen">
      <div class="page-heading">
        <h1>{en.appearanceTitle}</h1>
        <p>
          {props.member
            ? "This preference is saved to your account."
            : en.themeDescription}
        </p>
      </div>
      <Surface>
        <Show when={props.error}>
          <p class="save-note save-error" role="alert">
            {props.error}
          </p>
        </Show>
        <fieldset disabled={props.busy} aria-busy={props.busy}>
          <ChoiceGroup<ThemePreference>
            legend={en.themeTitle}
            choices={choices}
            value={selected()}
            onChange={(value) => {
              setSelected(value);
              props.choose(value);
            }}
          />
        </fieldset>
      </Surface>
    </div>
  );
}
