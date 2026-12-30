import "./workspace.css";
import { createSignal, createEffect, For, Show, type JSX } from "solid-js";
import { en } from "@/i18n";
import type { Route } from "@/routes/router";
import type { Viewer } from "@/services/account";

const paths = {
  overview: "M3 10 12 3l9 7v11h-6v-7H9v7H3z",
  appearance:
    "M12 3a9 9 0 1 0 0 18 2 2 0 0 0 2-3c-1-2 0-3 2-3h1a5 5 0 0 0 5-5C21 6 17 3 12 3ZM7 11h.3M10 7.5h.3M15 7.5h.3M18 11h.3",
  friends:
    "M3 20v-1q0-5 6-5t6 5v1zM9 5a3 3 0 1 0 .01 0M15 5a3 3 0 0 1 0 6m2 3q5 1 4 6h-3",
  profile: "M12 4a4 4 0 1 0 .01 0M4 21v-1q0-5 8-5t8 5v1z",
  settings:
    "M10 2h4l.6 2.6 2.3 1.3 2.6-.7 2 3.5-2 2v2.6l2 2-2 3.5-2.6-.7-2.3 1.3L14 22h-4l-.6-2.6-2.3-1.3-2.6.7-2-3.5 2-2v-2.6l-2-2 2-3.5 2.6.7 2.3-1.3ZM12 8.5a3.5 3.5 0 1 0 .01 0",
  account: "M13 3h7v18h-7M3 12h12m-5-5 5 5-5 5",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6",
  privacy: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
} as const;

/** Pictograms inherit the foreground color of their labeled control. */
export function Icon(props: { name: keyof typeof paths }): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={paths[props.name]} />
    </svg>
  );
}

/** Only static page labels enter the search index. */
type Page = { route: Route & keyof typeof paths; href: string; label: string };
const common: [Page, Page] = [
  { route: "overview", href: "/", label: en.overview },
  { route: "appearance", href: "/appearance", label: en.appearance },
];
const personal: [Page, Page, Page] = [
  { route: "profile", href: "/profile", label: "Profile" },
  { route: "friends", href: "/friends", label: "Connections" },
  { route: "settings", href: "/settings", label: "Settings" },
];

/** The router owns navigation, session changes and the main focus target. */
type WorkspaceProps = {
  viewer?: Viewer | undefined;
  loading: boolean;
  route: Route;
  navigate: (event: MouseEvent, path: string) => void;
  open: (path: string) => void;
  children: JSX.Element;
};

/** The overview places this action between its summary and service details. */
export function AccountAction(
  props: Pick<WorkspaceProps, "route" | "navigate"> & { member: boolean },
): JSX.Element {
  return (
    <a
      class="account-action"
      href="/account"
      aria-current={props.route === "account" ? "page" : undefined}
      onClick={(e) => props.navigate(e, "/account")}
    >
      <Icon name={props.member ? "profile" : "account"} />
      {props.member ? en.accountTitle : "Sign in"}
    </a>
  );
}

/** Keeps page search local and discards the query on navigation or session changes. */
export function Workspace(props: WorkspaceProps): JSX.Element {
  const member = (): boolean => props.viewer?.kind === "member";
  const pages = (): Page[] =>
    member()
      ? [personal[0], common[0], personal[1], personal[2], common[1]]
      : common;
  const [query, setQuery] = createSignal("");
  const [expanded, setExpanded] = createSignal(false);
  let input!: HTMLInputElement;
  /** Clear both visible and hidden search state. */
  function reset(): void {
    setExpanded(false);
    setQuery("");
  }
  createEffect(() => {
    void props.route;
    void props.viewer;
    reset();
  });
  /** Include the account route even when its visible label is Sign in. */
  function matches(): Page[] {
    const index: Page[] = [
      ...pages(),
      {
        route: "account",
        href: "/account",
        label: member() ? en.accountTitle : "Sign in",
      },
    ];
    if (member())
      index.push({ route: "privacy", href: "/privacy", label: "Privacy" });
    return index.filter((page) =>
      (page.label + " " + page.route)
        .toLowerCase()
        .includes(query().trim().toLowerCase()),
    );
  }
  return (
    <>
      <a href="#main-content" class="skip-link">
        {en.skip}
      </a>
      <header class="topbar">
        <div class="topbar-inner">
          <a href="/" class="wordmark" onClick={(e) => props.navigate(e, "/")}>
            <svg aria-hidden="true" width="36" height="36" viewBox="0 0 36 36">
              <path
                fill="#4285f4"
                d="M3 12a9 9 0 0 1 9-9h12a9 9 0 0 1 9 9v8a9 9 0 0 1-9 9H14L4 35V23Q3 21 3 19Z"
              />
              <path fill="#154bbd" d="M4 23h18l-8 6-10 6Z" />
              <path
                d="M12 12h12m-12 6h8"
                stroke="white"
                stroke-width="3"
                stroke-linecap="round"
              />
            </svg>
            {en.brand}
          </a>
          <form
            role="search"
            class="page-search"
            onFocusOut={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                setExpanded(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                input.focus();
                reset();
              }
            }}
            onSubmit={(e) => {
              e.preventDefault();
              const page = matches()[0];
              if (page && query().trim()) {
                reset();
                props.open(page.href);
              } else setExpanded(true);
            }}
          >
            <button aria-label="Search pages" type="submit">
              <Icon name="search" />
            </button>
            <input
              ref={input}
              type="search"
              aria-label="Search in convs"
              placeholder="Search in convs"
              autocomplete="off"
              maxLength={64}
              value={query()}
              onFocus={() => setExpanded(true)}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setExpanded(true);
              }}
            />
            <Show when={expanded()}>
              <div class="results">
                <For
                  each={matches()}
                  fallback={<p role="status">No matching pages</p>}
                >
                  {(page) => (
                    <a
                      href={page.href}
                      onClick={(e) => {
                        props.navigate(e, page.href);
                        reset();
                      }}
                    >
                      <Icon name={page.route} />
                      {page.label}
                    </a>
                  )}
                </For>
              </div>
            </Show>
          </form>
          <div class="header-account">
            <Show when={member()}>
              <a
                href="/settings"
                title="Settings"
                aria-label="Open settings"
                onClick={(e) => props.navigate(e, "/settings")}
              >
                <Icon name="settings" />
              </a>
            </Show>
            <span class="session-state" role="status">
              {props.viewer
                ? member()
                  ? en.signedIn
                  : en.signedOut
                : props.loading
                  ? en.checking
                  : en.sessionUnavailable}
            </span>
            <a
              class="user-icon"
              href="/account"
              title={en.accountTitle}
              aria-label={en.accountTitle}
              onClick={(e) => props.navigate(e, "/account")}
            >
              <Icon name="profile" />
            </a>
          </div>
        </div>
      </header>
      <div class="layout">
        <aside>
          <nav class="navigation" aria-label={en.navigation}>
            <For each={pages()}>
              {(page) => (
                <a
                  href={page.href}
                  title={page.label}
                  aria-current={props.route === page.route ? "page" : undefined}
                  onClick={(e) => props.navigate(e, page.href)}
                >
                  <Icon name={page.route} />
                  <span>{page.label}</span>
                </a>
              )}
            </For>
          </nav>
          <Show when={props.route !== "overview"}>
            <AccountAction
              member={member()}
              route={props.route}
              navigate={props.navigate}
            />
          </Show>
        </aside>
        {props.children}
      </div>
    </>
  );
}
