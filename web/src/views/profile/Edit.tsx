import "./profile.css";
import "@/controls/input.css";
import "@/controls/textarea.css";
import "@/controls/field.css";
import type { JSX } from "solid-js";
import ProfileEditor, { type EditorFields } from "./Profile";
import { Surface } from "@/controls/surface";
import { For } from "solid-js";
import { TextField } from "@/controls/text-field";
import { profileFields } from "@/services/profile";
/** Render the controls for this route using the editor's live accessors. */
function Fields(props: EditorFields): JSX.Element {
  const { d, savedHandle, edit } = props;
  return (
    <>
      {" "}
      <Surface>
        <div class="surface-header">
          <h2>Identity</h2>
          <a class="text-link" href={"/profiles/" + savedHandle()}>
            View profile
          </a>
        </div>
        <TextField
          label="Display name"
          value={d().display_name}
          onInput={(v) => edit((x) => ({ ...x, display_name: v }))}
        />
        <TextField
          label="Handle"
          value={d().handle}
          onInput={(v) => edit((x) => ({ ...x, handle: v }))}
        />
        <p class="muted">
          3–32 lowercase letters, digits or underscores. Previous handles remain
          attached to your account.
        </p>
      </Surface>
      <Surface>
        <h2>Personal details</h2>
        <div class="profile-fields">
          <For each={profileFields}>
            {([key, label, max]) => (
              <label class="field">
                <span>{label}</span>
                {key === "biography" ||
                key === "interests" ||
                key === "contacts" ? (
                  <textarea
                    class="textarea field-input"
                    rows={key === "biography" ? 4 : 2}
                    maxLength={max}
                    value={d().fields[key]}
                    onInput={(e) =>
                      edit((x) => ({
                        ...x,
                        fields: {
                          ...x.fields,
                          [key]: e.currentTarget.value,
                        },
                      }))
                    }
                  />
                ) : (
                  <input
                    class="input field-input"
                    type={key === "birthday" ? "date" : "text"}
                    maxLength={max}
                    value={d().fields[key]}
                    onInput={(e) =>
                      edit((x) => ({
                        ...x,
                        fields: {
                          ...x.fields,
                          [key]: e.currentTarget.value,
                        },
                      }))
                    }
                  />
                )}
              </label>
            )}
          </For>
        </div>
        <p class="muted">
          Optional fields are hidden unless you allow an audience to see them.
        </p>
      </Surface>
    </>
  );
}
/** Loads only the field styles needed by this editor. */
export default function Edit(): JSX.Element {
  return <ProfileEditor fields={Fields} section="profile" />;
}
