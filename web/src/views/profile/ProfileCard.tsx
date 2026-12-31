import "./card.css";
import "./details.css";
import "@/controls/avatar/avatar.css";
import type { JSX } from "solid-js";
import { For, Show } from "solid-js";
import { Surface } from "@/controls/surface";
import { profileFields } from "@/services/profile";
import type { PublicProfile } from "@/services/profile";
/** Compact cards use a lower heading level for side-by-side previews. */
export type ProfileCardProps = { profile: PublicProfile; compact?: boolean };

/** Displays only fields returned for the requested audience. */
export function ProfileCard(props: ProfileCardProps): JSX.Element {
  const name = () => props.profile.fields.display_name;
  const initials = () =>
    name()
      ?.trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((x) => Array.from(x)[0] ?? "")
      .join("")
      .toUpperCase() ?? "";
  return (
    <Surface class="profile-card">
      <div class="profile-heading">
        <div class="avatar-placeholder" aria-hidden="true">
          <Show when={!props.compact}>
            <img
              src={"/api/v1/photos/" + props.profile.id + "/portrait"}
              alt=""
              onError={(e) => (e.currentTarget.hidden = true)}
            />
          </Show>
          {initials() || "@"}
        </div>
        <div class="profile-title">
          <Show
            when={props.compact}
            fallback={<h1>{name() ?? "@" + props.profile.handle}</h1>}
          >
            <h4>{name() ?? "@" + props.profile.handle}</h4>
          </Show>
          <Show when={name()}>
            <p class="muted">@{props.profile.handle}</p>
          </Show>
          <Show when={props.profile.fields.status}>
            <p class="profile-status">{props.profile.fields.status}</p>
          </Show>
        </div>
      </div>
      <Show when={props.profile.fields.biography}>
        <section class="profile-about">
          <h2>About</h2>
          <p>{props.profile.fields.biography}</p>
        </section>
      </Show>
      <Show
        when={profileFields.some(
          ([key]) =>
            key !== "status" &&
            key !== "biography" &&
            Boolean(props.profile.fields[key]),
        )}
      >
        <dl class="profile-details">
          <For each={profileFields}>
            {([key, label]) => (
              <Show
                when={
                  key !== "status" &&
                  key !== "biography" &&
                  props.profile.fields[key]
                }
              >
                <div>
                  <dt>{label}</dt>
                  <dd>{props.profile.fields[key]}</dd>
                </div>
              </Show>
            )}
          </For>
        </dl>
      </Show>
    </Surface>
  );
}
