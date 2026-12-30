import { createEffect, createUniqueId, For, Show, splitProps } from "solid-js";
import type { JSX, ParentComponent } from "solid-js";

export function Button(
  props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: "primary" | "secondary" | "quiet";
    busy?: boolean;
  },
) {
  const [local, rest] = splitProps(props, [
    "variant",
    "busy",
    "class",
    "children",
    "disabled",
  ]);
  return (
    <button
      type="button"
      {...rest}
      class={`btn action ${local.variant === "primary" ? "btn-primary" : local.variant === "quiet" ? "btn-ghost" : "btn-outline"} ${local.class ?? ""}`}
      disabled={local.disabled || local.busy}
      aria-busy={local.busy || undefined}
    >
      {local.children}
    </button>
  );
}

export function TextField(props: {
  label: string;
  value: string;
  onInput: (value: string) => void;
  error?: string;
  type?: "text" | "email" | "password";
  autocomplete?: string;
}) {
  const id = createUniqueId();
  return (
    <div class="field">
      <label for={id}>{props.label}</label>
      <input
        id={id}
        class="input field-input"
        type={props.type ?? "text"}
        value={props.value}
        autocomplete={props.autocomplete}
        aria-invalid={Boolean(props.error)}
        aria-describedby={props.error ? `${id}-error` : undefined}
        onInput={(event) => props.onInput(event.currentTarget.value)}
      />
      <Show when={props.error}>
        <p id={`${id}-error`} class="field-error">
          {props.error}
        </p>
      </Show>
    </div>
  );
}

export function SelectField(props: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const id = createUniqueId();
  return (
    <div class="field">
      <label for={id}>{props.label}</label>
      <select
        class="select field-input"
        id={id}
        value={props.value}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      >
        <For each={props.options}>
          {(option) => <option value={option.value}>{option.label}</option>}
        </For>
      </select>
    </div>
  );
}

export function ChoiceGroup<T extends string>(props: {
  legend: string;
  value: T;
  choices: readonly { value: T; label: string; description: string }[];
  onChange: (value: T) => void;
}) {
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

export const Surface: ParentComponent<{ class?: string }> = (props) => (
  <section class={`surface ${props.class ?? ""}`}>{props.children}</section>
);
export function Feedback(props: {
  kind: "loading" | "empty" | "error" | "denied" | "ready";
  title: string;
  description: string;
  retry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div
      class="feedback"
      role={
        props.kind === "error" || props.kind === "denied" ? "alert" : "status"
      }
      aria-live="polite"
    >
      <div class="feedback-heading">
        <span
          class="status-dot"
          classList={{
            "status-good": props.kind === "ready",
            "status-bad": props.kind === "error" || props.kind === "denied",
          }}
          aria-hidden="true"
        />
        <h2>{props.title}</h2>
      </div>
      <p>{props.description}</p>
      <Show when={props.retry}>
        <Button onClick={() => props.retry?.()}>{props.retryLabel}</Button>
      </Show>
    </div>
  );
}

export function Dialog(props: {
  open: boolean;
  title: string;
  close: () => void;
  closeLabel: string;
  children: JSX.Element;
}) {
  const id = createUniqueId();
  let dialog!: HTMLDialogElement;
  let opener: HTMLElement | undefined;
  createEffect(() => {
    if (props.open && !dialog.open) {
      opener =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : undefined;
      dialog.showModal();
    } else if (!props.open && dialog.open) dialog.close();
  });
  return (
    <dialog
      ref={dialog}
      class="modal"
      aria-labelledby={id}
      onClose={() => {
        props.close();
        opener?.focus();
        opener = undefined;
      }}
    >
      <div class="modal-box surface">
        <h2 id={id}>{props.title}</h2>
        {props.children}
        <div class="modal-action">
          <Button onClick={() => dialog.close()}>{props.closeLabel}</Button>
        </div>
      </div>
    </dialog>
  );
}

export function Avatar(props: { name: string }) {
  return (
    <span class="avatar-placeholder" aria-label={props.name} role="img">
      {Array.from(props.name.trim()).slice(0, 1).join("").toLocaleUpperCase() ||
        "?"}
    </span>
  );
}

export function Tabs<T extends string>(props: {
  label: string;
  entries: readonly { key: T; label: string; content: JSX.Element }[];
  value: T;
  choose: (key: T) => void;
}) {
  const group = createUniqueId();
  const buttons = new Map<T, HTMLButtonElement>();
  function keydown(event: KeyboardEvent, key: T) {
    const index = props.entries.findIndex((entry) => entry.key === key);
    const count = props.entries.length;
    if (!count) return;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (index + 1) % count;
        break;
      case "ArrowLeft":
        next = (index - 1 + count) % count;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const entry = props.entries[next];
    if (entry) {
      props.choose(entry.key);
      buttons.get(entry.key)?.focus();
    }
  }
  return (
    <div>
      <div role="tablist" aria-label={props.label} class="tabs tabs-border">
        <For each={props.entries}>
          {(entry) => (
            <button
              ref={(element) => buttons.set(entry.key, element)}
              type="button"
              class="tab action"
              classList={{ "tab-active": props.value === entry.key }}
              role="tab"
              id={`${group}-${entry.key}`}
              aria-selected={props.value === entry.key}
              aria-controls={`${group}-${entry.key}-panel`}
              tabindex={props.value === entry.key ? 0 : -1}
              onKeyDown={(event) => keydown(event, entry.key)}
              onClick={() => props.choose(entry.key)}
            >
              {entry.label}
            </button>
          )}
        </For>
      </div>
      <For each={props.entries}>
        {(entry) => (
          <div
            role="tabpanel"
            id={`${group}-${entry.key}-panel`}
            aria-labelledby={`${group}-${entry.key}`}
            hidden={props.value !== entry.key}
            tabindex="0"
          >
            <Show when={props.value === entry.key}>{entry.content}</Show>
          </div>
        )}
      </For>
    </div>
  );
}

export function DisclosureMenu(props: {
  label: string;
  items: readonly { label: string; action: () => void }[];
}) {
  let details!: HTMLDetailsElement;
  let summary!: HTMLElement;
  const close = () => {
    details.open = false;
    summary.focus();
  };
  return (
    <details
      ref={details}
      onKeyDown={(event) => {
        if (event.key === "Escape" && details.open) {
          event.preventDefault();
          close();
        }
      }}
    >
      <summary ref={summary} class="btn btn-ghost action">
        {props.label}
      </summary>
      <ul class="menu">
        <For each={props.items}>
          {(item) => (
            <li>
              <Button
                variant="quiet"
                onClick={() => {
                  close();
                  item.action();
                }}
              >
                {item.label}
              </Button>
            </li>
          )}
        </For>
      </ul>
    </details>
  );
}

export function Collection<T>(props: {
  items: readonly T[];
  render: (item: T) => JSX.Element;
  emptyTitle: string;
  emptyDescription: string;
}) {
  return (
    <Show
      when={props.items.length > 0}
      fallback={
        <Feedback
          kind="empty"
          title={props.emptyTitle}
          description={props.emptyDescription}
        />
      }
    >
      <ul class="collection">
        <For each={props.items}>{(item) => <li>{props.render(item)}</li>}</For>
      </ul>
    </Show>
  );
}

export function MediaPreview(props: {
  src: string;
  alt: string;
  width: number;
  height: number;
}) {
  const safe = () =>
    /^\/api\/v1\/media\/[0-9a-f-]{36}\/preview$/.test(props.src) &&
    Number.isInteger(props.width) &&
    Number.isInteger(props.height) &&
    props.width > 0 &&
    props.height > 0 &&
    props.width <= 8192 &&
    props.height <= 8192;
  return (
    <Show when={safe()}>
      <img
        class="media-preview"
        src={props.src}
        alt={props.alt}
        width={props.width}
        height={props.height}
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
      />
    </Show>
  );
}
