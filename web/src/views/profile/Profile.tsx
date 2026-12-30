import type { JSX } from "solid-js";
import {
  createSignal,
  createEffect,
  For,
  Show,
  onCleanup,
  onMount,
  lazy,
} from "solid-js";
import { Button, Surface, TextField, SelectField } from "@/controls";
import { identityRequest, issue, record } from "@/services/auth";
import {
  profileFields,
  visibilityFields,
  interactions,
  audienceOptions,
  isAudience,
  audienceLabel,
  parseOwnProfile,
  parsePublicProfile,
} from "@/services/profile";
import type {
  OwnProfile,
  PublicProfile,
  PreviewRole,
  Privacy,
} from "@/services/profile";
import { parseLists } from "@/services/connections";
import type { FriendList } from "@/services/connections";
const RelationshipControls = lazy(() =>
  import("@/views/friends").then((m) => ({ default: m.RelationshipControls })),
);
const VisibleFriends = lazy(() =>
  import("@/views/friends").then((m) => ({ default: m.VisibleFriends })),
);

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
/** The active account determines whether relationship actions are shown. */
export type PublicProfileScreenProps = {
  handle: string;
  account: string | undefined;
};

/** Loads a profile by handle and removes its projection after a block. */
export function PublicProfileScreen(
  props: PublicProfileScreenProps,
): JSX.Element {
  const [profile, setProfile] = createSignal<PublicProfile>();
  const [state, setState] = createSignal<
    "loading" | "missing" | "failed" | "ready"
  >("loading");
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  /** Refreshes the current view and ignores replies after cancellation. */
  async function load(): Promise<void> {
    setProfile(undefined);
    setState("loading");
    const r = await identityRequest(
      "profiles/" + props.handle,
      "GET",
      undefined,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    const parsed = r.ok ? parsePublicProfile(r.data) : undefined;
    setProfile(parsed);
    setState(parsed ? "ready" : r.status === 404 ? "missing" : "failed");
  }
  onMount(() => void load());
  return (
    <div class="screen">
      <Show
        when={profile()}
        fallback={
          <Surface>
            <h1>
              {state() === "missing"
                ? "Profile unavailable"
                : state() === "failed"
                  ? "Could not load profile"
                  : "Loading profile"}
            </h1>
            <p>
              {state() === "missing"
                ? "This profile does not exist or is not visible to you."
                : state() === "failed"
                  ? "Try opening the page again."
                  : "Please wait."}
            </p>
          </Surface>
        }
      >
        {(x) => (
          <>
            <ProfileCard profile={x()} />
            <Show when={props.account && props.account !== x().id}>
              <RelationshipControls
                id={x().id}
                changed={(blocked) => {
                  if (blocked) {
                    setProfile(undefined);
                    location.assign("/friends#blocked");
                  } else void load();
                }}
              />
              <VisibleFriends id={x().id} />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
/** One draft value and the corresponding saved value. */
type Difference = { label: string; mine: string; current: string };
/** Compares only the fields belonging to the active editor section. */
function differences(
  mine: OwnProfile,
  current: OwnProfile,
  privacy: boolean,
): Difference[] {
  const rows: Difference[] = [];
  const add = (label: string, a: string, b: string) => {
    if (a !== b) rows.push({ label, mine: a, current: b });
  };
  if (privacy) {
    add(
      "Guest access",
      String(mine.privacy.guest_visible),
      String(current.privacy.guest_visible),
    );
    add(
      "Directory listing",
      String(mine.privacy.directory_visible),
      String(current.privacy.directory_visible),
    );
    for (const [key, label] of visibilityFields)
      add(
        label,
        mine.privacy.list_rules["field:" + key] ??
          audienceLabel(mine.privacy.audiences[key]),
        current.privacy.list_rules["field:" + key] ??
          audienceLabel(current.privacy.audiences[key]),
      );
    for (const [key, label] of interactions)
      add(
        label,
        mine.privacy.list_rules["action:" + key] ??
          audienceLabel(mine.privacy.interactions[key]),
        current.privacy.list_rules["action:" + key] ??
          audienceLabel(current.privacy.interactions[key]),
      );
  } else {
    add("Name", mine.display_name, current.display_name);
    add("Handle", mine.handle, current.handle);
    for (const [key, label] of profileFields)
      add(label, mine.fields[key], current.fields[key]);
  }
  return rows;
}
/** Each row pairs an unsaved value with the latest saved value. */
type ConflictProps = { rows: Difference[]; reload: () => void };

/** Compares a draft with the latest saved revision before discarding edits. */
function Conflict(props: ConflictProps): JSX.Element {
  return (
    <section class="comparison" role="alert">
      <h3>A newer version was saved</h3>
      <p>
        Your edits have not been saved. Compare them before loading the current
        version.
      </p>
      <For
        each={props.rows}
        fallback={<p>The other section of this profile was changed.</p>}
      >
        {(row) => (
          <div class="difference">
            <strong>{row.label}</strong>
            <div>
              <small>Your draft</small>
              <p>{row.mine || "Empty"}</p>
            </div>
            <div>
              <small>Current version</small>
              <p>{row.current || "Empty"}</p>
            </div>
          </div>
        )}
      </For>
      <Button onClick={props.reload}>
        Discard draft and load current version
      </Button>
    </section>
  );
}
/** The selected section determines which fields the editor submits. */
export type ProfileEditorProps = { section: "profile" | "privacy" };

/** Edits profile details or privacy rules using a revision-checked draft. */
export default function ProfileEditor(props: ProfileEditorProps): JSX.Element {
  const [draft, setDraft] = createSignal<OwnProfile>();
  const [savedHandle, setSavedHandle] = createSignal("");
  const [latest, setLatest] = createSignal<OwnProfile>();
  const [busy, setBusy] = createSignal(false);
  const [note, setNote] = createSignal("");
  const [error, setError] = createSignal(false);
  const [role, setRole] = createSignal<PreviewRole>("guest");
  const [lists, setLists] = createSignal<FriendList[]>([]);
  const [previewList, setPreviewList] = createSignal("");
  const listsController = new AbortController();
  onCleanup(() => listsController.abort());
  /** Includes a saved list rule even while its list is unavailable. */
  function options(
    p: Privacy,
    key: string,
    action = false,
  ): readonly { value: string; label: string }[] {
    const rule = p.list_rules[(action ? "action:" : "field:") + key];
    return [
      ...audienceOptions.filter((x) => !action || x.value !== "public"),
      ...lists().map((l) => ({ value: "list:" + l.id, label: l.name })),
      ...(rule && !lists().some((l) => l.id === rule)
        ? [{ value: "list:" + rule, label: "Unavailable list" }]
        : []),
    ];
  }
  /** Resolves the current list override before the base audience. */
  function selected(p: Privacy, key: string, action = false): string {
    const rule = p.list_rules[(action ? "action:" : "field:") + key];
    return rule
      ? "list:" + rule
      : ((action ? p.interactions[key] : p.audiences[key]) ?? "private");
  }
  /** Resets the base audience to private when a list override is selected. */
  function chooseAudience(key: string, value: string, action = false): void {
    editPrivacy((p) => {
      const rules = { ...p.list_rules };
      const rule = (action ? "action:" : "field:") + key;
      if (value.startsWith("list:")) rules[rule] = value.slice(5);
      else delete rules[rule];
      const base = isAudience(value) ? value : "private";
      return {
        ...p,
        list_rules: rules,
        ...(action
          ? { interactions: { ...p.interactions, [key]: base } }
          : { audiences: { ...p.audiences, [key]: base } }),
      };
    });
  }
  const [preview, setPreview] = createSignal<{
    current?: PublicProfile;
    after?: PublicProfile;
  }>();
  let request: AbortController | undefined;
  const privacy = () => props.section === "privacy";
  const endpoint = () => (privacy() ? "me/privacy" : "me/profile");
  onCleanup(() => request?.abort());
  /** Updates the message and its announcement severity together. */
  function notify(message: string, failed = false): void {
    setNote(message);
    setError(failed);
  }
  /** Replaces the editor state and discards obsolete previews. */
  function reset(next: OwnProfile): void {
    setSavedHandle(next.handle);
    setDraft(next);
    setLatest(undefined);
    setPreview(undefined);
  }
  /** Refreshes the current view and ignores replies after cancellation. */
  async function load(): Promise<void> {
    request?.abort();
    const c = new AbortController();
    request = c;
    setBusy(true);
    notify("");
    const r = await identityRequest(endpoint(), "GET", undefined, c.signal);
    if (c.signal.aborted) return;
    const next = r.ok ? parseOwnProfile(r.data) : undefined;
    if (next) reset(next);
    else {
      setDraft(undefined);
      notify("Could not load your profile. Try again.", true);
    }
    setBusy(false);
  }
  onMount(() => {
    void load();
    if (privacy())
      void identityRequest(
        "me/friend-lists",
        "GET",
        undefined,
        listsController.signal,
      ).then((r) => {
        if (!listsController.signal.aborted && r.ok)
          setLists(parseLists(r.data) ?? []);
      });
  });
  createEffect(() => {
    role();
    previewList();
    setPreview(undefined);
  });
  /** Invalidates the preview whenever a draft value changes. */
  function edit(update: (d: OwnProfile) => OwnProfile): void {
    setDraft((d) => (d ? update(d) : d));
    setPreview(undefined);
    notify("");
  }
  /** Updates privacy rules without changing profile details. */
  function editPrivacy(update: (p: Privacy) => Privacy): void {
    edit((d) => ({ ...d, privacy: update(d.privacy) }));
  }
  /** Submits the current draft and handles a stale or rejected change. */
  async function save(): Promise<void> {
    const d = draft();
    if (!d || busy() || latest()) return;
    const c = new AbortController();
    request?.abort();
    request = c;
    setBusy(true);
    notify("");
    const body = privacy()
      ? { revision: d.revision, privacy: d.privacy }
      : {
          revision: d.revision,
          handle: d.handle,
          display_name: d.display_name,
          fields: d.fields,
        };
    const r = await identityRequest(endpoint(), "PATCH", body, c.signal);
    if (c.signal.aborted) return;
    const parsed = r.ok ? parseOwnProfile(r.data) : undefined;
    if (parsed) {
      reset(parsed);
      notify("Changes saved.");
    } else if (r.status === 409) {
      const current = await identityRequest(
        endpoint(),
        "GET",
        undefined,
        c.signal,
      );
      if (c.signal.aborted) return;
      const next = current.ok ? parseOwnProfile(current.data) : undefined;
      if (next && next.revision !== d.revision) {
        setLatest(next);
        notify("Review the current version.", true);
      } else
        notify(
          "Could not save. This handle may already be reserved or unavailable.",
          true,
        );
    } else
      notify(
        r.status === 422
          ? "Check the handle, name, dates and field lengths."
          : issue(r.status),
        true,
      );
    setBusy(false);
  }
  /** Requests server-side projections of the saved and proposed rules. */
  async function previewDraft(): Promise<void> {
    const d = draft();
    if (!d || busy()) return;
    const c = new AbortController();
    request?.abort();
    request = c;
    setBusy(true);
    notify("");
    setPreview(undefined);
    const r = await identityRequest(
      "me/privacy/preview",
      "POST",
      {
        role: role(),
        privacy: d.privacy,
        ...(role() === "friend" && previewList()
          ? { list: previewList() }
          : {}),
      },
      c.signal,
    );
    if (c.signal.aborted) return;
    if (r.ok) {
      const x = record(r.data);
      const current = parsePublicProfile(x.current),
        after = parsePublicProfile(x.profile);
      setPreview({ ...(current && { current }), ...(after && { after }) });
    } else notify(issue(r.status), true);
    setBusy(false);
  }
  return (
    <div class="screen">
      <div class="page-heading">
        <h1>{privacy() ? "Privacy" : "Edit profile"}</h1>
        <p>
          {privacy()
            ? "Choose who can find your profile and see its fields."
            : "Your name, handle and optional personal details."}
        </p>
      </div>
      <div class="profile-tabs">
        <a
          class="text-link"
          href="/profile"
          aria-current={!privacy() ? "page" : undefined}
        >
          Profile
        </a>
        <a
          class="text-link"
          href="/privacy"
          aria-current={privacy() ? "page" : undefined}
        >
          Privacy
        </a>
        <a class="text-link" href="/settings">
          Settings
        </a>
      </div>
      <Show when={note()}>
        <div
          class="save-note"
          classList={{ "save-error": error() }}
          role={error() ? "alert" : "status"}
        >
          {note()}
        </div>
      </Show>
      <Show
        when={draft()}
        fallback={
          <Surface>
            <p>{busy() ? "Loading…" : "Profile unavailable."}</p>
            <Show when={!busy()}>
              <Button onClick={() => void load()}>Try again</Button>
            </Show>
          </Surface>
        }
      >
        {(d) => (
          <>
            <Show when={latest()}>
              {(l) => (
                <Conflict
                  rows={differences(d(), l(), privacy())}
                  reload={() => {
                    reset(l());
                    notify("");
                  }}
                />
              )}
            </Show>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <fieldset disabled={busy()} class="profile-form">
                <Show
                  when={!privacy()}
                  fallback={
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
                          Directory listing does not grant guest access.
                          Individual field controls still apply.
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
                                onChange={(value) =>
                                  chooseAudience(key, value, true)
                                }
                              />
                            )}
                          </For>
                        </div>
                        <p class="muted">
                          Friend and list rules apply to profile fields and
                          friends. Collection and interaction services will
                          enforce their rules when enabled. Manage lists in
                          Connections.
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
                        <Button
                          onClick={() => void previewDraft()}
                          busy={busy()}
                        >
                          Compare visibility
                        </Button>
                        <Show when={preview()}>
                          {(p) => (
                            <div class="preview-grid">
                              <section>
                                <h3>Saved profile</h3>
                                <Show
                                  when={p().current}
                                  fallback={
                                    <p>Profile unavailable to this audience.</p>
                                  }
                                >
                                  {(x) => <ProfileCard profile={x()} compact />}
                                </Show>
                              </section>
                              <section>
                                <h3>With your changes</h3>
                                <Show
                                  when={p().after}
                                  fallback={
                                    <p>Profile unavailable to this audience.</p>
                                  }
                                >
                                  {(x) => <ProfileCard profile={x()} compact />}
                                </Show>
                              </section>
                            </div>
                          )}
                        </Show>
                      </Surface>
                    </>
                  }
                >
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
                      3–32 lowercase letters, digits or underscores. Previous
                      handles remain attached to your account.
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
                      Optional fields are hidden unless you allow an audience to
                      see them.
                    </p>
                  </Surface>
                </Show>
                <div class="form-actions">
                  <Button
                    type="submit"
                    variant="primary"
                    busy={busy()}
                    disabled={!!latest()}
                  >
                    Save changes
                  </Button>
                  <Button onClick={() => void load()} disabled={busy()}>
                    Reload
                  </Button>
                </div>
              </fieldset>
            </form>
          </>
        )}
      </Show>
    </div>
  );
}
