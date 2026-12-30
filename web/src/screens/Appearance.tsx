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
}) {
  return (
    <div class="screen">
      <div class="page-heading">
        <h1>{en.appearanceTitle}</h1>
        <p>{en.themeDescription}</p>
      </div>
      <Surface>
        <ChoiceGroup<ThemePreference>
          legend={en.themeTitle}
          choices={choices}
          value={props.theme}
          onChange={props.choose}
        />
      </Surface>
    </div>
  );
}
