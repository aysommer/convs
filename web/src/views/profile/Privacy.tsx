import "./privacy.css";
import "@/controls/check.css";
import "@/controls/checkbox.css";
import type { JSX } from "solid-js";
import ProfileEditor, { type EditorFields } from "./Profile";
import { Surface } from "@/controls/surface";
import { For, Show, lazy, Suspense } from "solid-js";
import { SelectField } from "@/controls/select-field";
import { Button } from "@/controls/button";
import { Skeleton } from "@/app/Skeleton";
import {
  visibilityFields,
  interactions,
  type PreviewRole,
} from "@/services/profile";
const ProfileCard = lazy(() =>
  import("./ProfileCard").then((m) => ({ default: m.ProfileCard })),
);
/** Render the controls for this route using the editor's live accessors. */
function Fields(props: EditorFields): JSX.Element {
  const {
    d,
    editPrivacy,
    options,
    selected,
    chooseAudience,
    role,
    setRole,
    lists,
    previewList,
    setPreviewList,
    busy,
    preview,
    previewDraft,
  } = props;
  return (
    <>
      <Surface>
        <h2>Profile access</h2>
        <label class="check-row">
          <input
            class="checkbox"
            type="checkbox"
            checked={d().privacy.guest_visible}
            onChange={(e) =>
              editPrivacy((p) => ({
                ...p,
                guest_visible: e.currentTarget.checked,
              }))
            }
          />
          Allow guests to open my profile
        </label>
        <label class="check-row">
          <input
            class="checkbox"
            type="checkbox"
            checked={d().privacy.directory_visible}
            onChange={(e) =>
              editPrivacy((p) => ({
                ...p,
                directory_visible: e.currentTarget.checked,
              }))
            }
          />
          Allow my profile to appear in the directory
        </label>
        <p class="muted">
          Directory listing does not grant guest access. Individual field
          controls still apply.
        </p>
      </Surface>
      <Surface>
        <h2>Who can see</h2>
        <div class="privacy-grid">
          <For each={visibilityFields}>
            {([key, label]) => (
              <SelectField
                label={label}
                options={options(d().privacy, key)}
                value={selected(d().privacy, key)}
                onChange={(value) => chooseAudience(key, value)}
              />
            )}
          </For>
        </div>
      </Surface>
      <Surface>
        <h2>Interactions</h2>
        <div class="privacy-grid">
          <For each={interactions}>
            {([key, label]) => (
              <SelectField
                label={label}
                options={options(d().privacy, key, true)}
                value={selected(d().privacy, key, true)}
                onChange={(value) => chooseAudience(key, value, true)}
              />
            )}
          </For>
        </div>
        <p class="muted">
          Friend and list rules apply to profile fields and friends. Collection
          and interaction services will enforce their rules when enabled. Manage
          lists in Connections.
        </p>
      </Surface>
      <Surface>
        <h2>Preview access</h2>
        <SelectField<PreviewRole>
          label="View as"
          value={role()}
          options={[
            { value: "guest", label: "Guest" },
            { value: "member", label: "Signed-in member" },
            { value: "friend", label: "Friend (simulation)" },
          ]}
          onChange={setRole}
        />
        <Show when={role() === "friend" && lists().length}>
          <SelectField
            label="Simulate list membership"
            value={previewList()}
            options={[
              { value: "", label: "No selected list" },
              ...lists().map((l) => ({
                value: l.id,
                label: l.name,
              })),
            ]}
            onChange={setPreviewList}
          />
        </Show>
        <Button onClick={() => void previewDraft()} busy={busy()}>
          Compare visibility
        </Button>
        <Show when={preview()}>
          {(p) => (
            <Suspense fallback={<Skeleton kind="portrait" />}>
              <div class="preview-grid">
                <section>
                  <h3>Saved profile</h3>
                  <Show
                    when={p().current}
                    fallback={<p>Profile unavailable to this audience.</p>}
                  >
                    {(x) => <ProfileCard profile={x()} compact />}
                  </Show>
                </section>
                <section>
                  <h3>With your changes</h3>
                  <Show
                    when={p().after}
                    fallback={<p>Profile unavailable to this audience.</p>}
                  >
                    {(x) => <ProfileCard profile={x()} compact />}
                  </Show>
                </section>
              </div>
            </Suspense>
          )}
        </Show>
      </Surface>
    </>
  );
}
/** Loads only the field styles needed by this editor. */
export default function Privacy(): JSX.Element {
  return <ProfileEditor fields={Fields} section="privacy" />;
}
