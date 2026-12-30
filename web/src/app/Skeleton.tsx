import { For, Show, type JSX } from "solid-js";
import type { Route } from "@/routes/router";
import "./skeleton.css";

/** Each row follows the corresponding control's height and width. */
const layouts = {
  overview: ["summary", "action", "service"],
  appearance: ["title", "description", "legend", "choices"],
  account: ["title", "tabs", "legend", "field", "field", "button"],
  security: ["title", "legend", "person", "button", "legend", "field", "field"],
  sessions: ["legend", "person", "button", "legend", "field", "field"],
  credentials: ["tabs", "legend", "field", "field", "button"],
  profile: [
    "title",
    "description",
    "tabs",
    "legend",
    "field",
    "field",
    "description",
    "legend",
    "half",
  ],
  privacy: [
    "title",
    "description",
    "tabs",
    "legend",
    "toggle",
    "toggle",
    "description",
    "legend",
    "pair",
  ],
  fields: ["legend", "field", "field", "description", "legend", "half"],
  privacyFields: [
    "legend",
    "toggle",
    "toggle",
    "description",
    "legend",
    "pair",
    "pair",
  ],
  settings: [
    "title",
    "legend",
    "link",
    "link",
    "link",
    "link",
    "link",
    "link",
    "legend",
    "toggle",
    "toggle",
  ],
  preferences: ["toggle", "toggle", "button"],
  friends: [
    "title",
    "description",
    "tabs",
    "filters",
    "field",
    "person",
    "person",
  ],
  people: ["person", "person"],
  "public-profile": ["portrait", "person", "person"],
  portrait: ["portrait"],
  missing: ["title", "description"],
} as const satisfies Record<
  | Route
  | "sessions"
  | "security"
  | "credentials"
  | "fields"
  | "privacyFields"
  | "preferences"
  | "people"
  | "portrait",
  readonly string[]
>;

/** Reserve the same regions during module and first data loads. */
export function Skeleton(props: {
  kind: keyof typeof layouts;
  member?: boolean;
}): JSX.Element {
  const layout = (): keyof typeof layouts =>
    props.kind === "account" && props.member ? "security" : props.kind;
  return (
    <div
      class="placeholder"
      data-loading={layout()}
      role="status"
      aria-label="Loading"
      aria-busy="true"
    >
      <div class="placeholder-stack" aria-hidden="true">
        <For each={layouts[layout()]}>{(row) => <div data-block={row} />}</For>
      </div>
      <Show when={props.kind === "overview"}>
        <div class="placeholder-links" aria-hidden="true">
          <div />
          <div />
          <Show when={props.member}>
            <div />
            <div />
          </Show>
        </div>
      </Show>
    </div>
  );
}
