import { createEffect, createSignal, Show } from "solid-js";
import { ChoiceGroup, Surface } from "../components/controls";
import type { ThemePreference } from "../theme";
import { en } from "../messages";
const choices = [
  { value: "light", label: en.light, description: en.lightDescription },
  { value: "dark", label: en.dark, description: en.darkDescription },
  { value: "system", label: en.system, description: en.systemDescription },
] as const;
export default function Appearance(props: {
  theme: ThemePreference;
  choose: (theme: ThemePreference) => void;
  busy: boolean;
  error: string;
  member: boolean;
}) {
  const [selected, setSelected] = createSignal(props.theme);
  createEffect(() => {
    if (!props.busy) setSelected(props.theme);
  });
  return (
    <div class="screen">
      <div class="page-heading">
        <h1>{en.appearanceTitle}</h1>
        <p>{props.member?"This preference is saved to your account.":en.themeDescription}</p>
      </div>
      <Surface>
        <Show when={props.error}><p class="save-note save-error" role="alert">{props.error}</p></Show>
        <fieldset disabled={props.busy} aria-busy={props.busy}>
        <ChoiceGroup<ThemePreference>
          legend={en.themeTitle}
          choices={choices}
          value={selected()}
          onChange={(value) => { setSelected(value); props.choose(value); }}
        />
        </fieldset>
      </Surface>
    </div>
  );
}
