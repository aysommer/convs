import {
  createSignal,
  createEffect,
  lazy,
  onCleanup,
  onMount,
  Switch,
  Match,
  Suspense,
  For,
  Show,
} from "solid-js";
import type { JSX } from "solid-js";
import { checkHealth } from "@/services/health";
import type { HealthState } from "@/services/health";
import { AccountScope, fetchViewer, scopeKey } from "@/services/account";
import type { Viewer } from "@/services/account";
import {
  loadTheme,
  resolveTheme,
  saveTheme,
  browserStorage,
} from "@/services/theme";
import type { ThemePreference } from "@/services/theme";
import { routeFor, type Route } from "@/routes/router";
import { identityRequest, issue } from "@/services/auth";
import { parseSettings, profileHandle } from "@/services/profile";
import { Feedback, Surface } from "@/controls";
import { en } from "@/i18n";
const Overview = lazy(() => import("@/views/overview"));
const Appearance = lazy(() => import("@/views/appearance"));
const Account = lazy(() => import("@/views/account"));
const ProfileEditor = lazy(() => import("@/views/profile"));
const PublicProfileScreen = lazy(() =>
  import("@/views/profile").then((m) => ({ default: m.PublicProfileScreen })),
);
const Friends = lazy(() => import("@/views/friends"));
const Settings = lazy(() => import("@/views/settings"));
const links = [
  { href: "/", route: "overview", label: en.overview },
  { href: "/appearance", route: "appearance", label: en.appearance },
] as const;

/** Coordinates routing, account-scoped requests and the active theme. */
export default function App(): JSX.Element {
  const [path, setPath] = createSignal(location.pathname);
  const route = (): Route => routeFor(path());
  const [status, setStatus] = createSignal<HealthState>("loading");
  const [viewer, setViewer] = createSignal<Viewer>();
  const [viewerLoading, setViewerLoading] = createSignal(true);
  const [theme, setTheme] = createSignal<ThemePreference>(
    loadTheme(browserStorage()),
  );
  const [systemDark, setSystemDark] = createSignal(
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [themeBusy, setThemeBusy] = createSignal(false);
  const [themeError, setThemeError] = createSignal("");
  const scope = new AccountScope();
  let active: AbortController | undefined;
  let main!: HTMLElement;
  let lastAccount: string | undefined;
  const account = (): string | undefined => {
    const current = viewer();
    return current?.kind === "member" ? current.account : undefined;
  };
  /** Writes the current preferences with a revision guard before caching the choice. */
  async function updateTheme(value: ThemePreference): Promise<void> {
    const current = viewer();
    if (!current || themeBusy()) return;
    if (current.kind === "anonymous") {
      setTheme(value);
      saveTheme(browserStorage(), value);
      return;
    }
    const task = scope.begin();
    if (!task) return;
    setThemeBusy(true);
    setThemeError("");
    try {
      const loaded = await identityRequest(
        "me/settings",
        "GET",
        undefined,
        task.signal,
      );
      if (task.signal.aborted) return;
      const data = loaded.ok ? parseSettings(loaded.data) : undefined;
      if (!data) {
        setThemeError("Could not load account preferences.");
        return;
      }
      const r = await identityRequest(
        "me/settings",
        "PATCH",
        {
          revision: data.revision,
          preferences: { ...data.preferences, theme: value },
        },
        task.signal,
      );
      if (task.signal.aborted) return;
      const saved = r.ok ? parseSettings(r.data) : undefined;
      if (!saved) {
        setThemeError(
          r.status === 409
            ? "Preferences changed in another session. Choose again to save a new value."
            : issue(r.status),
        );
        return;
      }
      if (task.commit("settings", saved)) {
        setTheme(saved.preferences.theme);
        saveTheme(browserStorage(), saved.preferences.theme, current.account);
      }
    } finally {
      if (!task.signal.aborted) setThemeBusy(false);
      task.finish();
    }
  }
  createEffect(() => {
    document.documentElement.dataset.theme = resolveTheme(
      theme(),
      systemDark(),
    );
  });
  /** Restores the correct preference when the active account changes. */
  function syncTheme(): void {
    const current = account();
    if (lastAccount !== current) {
      lastAccount = current;
      setTheme(loadTheme(browserStorage(), current));
    }
  }
  /** Invalidates the previous account scope before starting fresh requests. */
  async function refresh(): Promise<void> {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    scope.invalidate();
    setThemeBusy(false);
    setThemeError("");
    setViewer(undefined);
    setViewerLoading(true);
    syncTheme();
    setStatus("loading");
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(4000),
    ]);
    const health = checkHealth(signal).then((result) => {
      if (active === controller && !controller.signal.aborted)
        setStatus(result);
    });
    const identity = fetchViewer(signal).then(async (result) => {
      if (active !== controller || controller.signal.aborted) return;
      scope.switchTo(scopeKey(result));
      setViewer(result);
      syncTheme();
      if (result?.kind === "member") {
        setThemeBusy(true);
        const r = await identityRequest(
          "me/settings",
          "GET",
          undefined,
          signal,
        );
        if (active !== controller || controller.signal.aborted) return;
        const settings = r.ok ? parseSettings(r.data) : undefined;
        if (settings) {
          setTheme(settings.preferences.theme);
          saveTheme(
            browserStorage(),
            settings.preferences.theme,
            result.account,
          );
        } else setThemeError("Could not load account preferences.");
        setThemeBusy(false);
      }
      setViewerLoading(false);
    });
    await Promise.all([health, identity]);
  }
  /** Updates history and moves focus to the main content. */
  function changeRoute(path: string): void {
    if (location.pathname !== path) history.pushState(null, "", path);
    setPath(path);
    requestAnimationFrame(() => main.focus());
  }
  /** Intercepts only unmodified primary clicks. */
  function navigate(event: MouseEvent, path: string): void {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    )
      return;
    event.preventDefault();
    changeRoute(path);
  }
  onMount(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener("change", update);
    const pop = () => {
      setPath(location.pathname);
      requestAnimationFrame(() => main.focus());
      void refresh();
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        active?.abort();
        scope.invalidate();
        setViewer(undefined);
        syncTheme();
      } else void refresh();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) void refresh();
    };
    const pagehide = () => {
      active?.abort();
      scope.invalidate();
      setViewer(undefined);
      syncTheme();
    };
    addEventListener("popstate", pop);
    document.addEventListener("visibilitychange", visibility);
    addEventListener("pageshow", restored);
    addEventListener("pagehide", pagehide);
    void refresh();
    const sessionTimer = window.setInterval(async () => {
      const current = viewer();
      if (document.visibilityState !== "visible" || current?.kind !== "member")
        return;
      const result = await fetchViewer(AbortSignal.timeout(4000));
      if (viewer() === current && scopeKey(result) !== scopeKey(current))
        void refresh();
    }, 30000);
    onCleanup(() => {
      window.clearInterval(sessionTimer);
      active?.abort();
      scope.invalidate();
      media.removeEventListener("change", update);
      removeEventListener("popstate", pop);
      document.removeEventListener("visibilitychange", visibility);
      removeEventListener("pageshow", restored);
      removeEventListener("pagehide", pagehide);
    });
  });
  /** Marks the current route and preserves native modified-link clicks. */
  function NavigationLinks(): JSX.Element {
    return (
      <For each={links}>
        {(link) => (
          <a
            href={link.href}
            aria-current={route() === link.route ? "page" : undefined}
            onClick={(event) => navigate(event, link.href)}
          >
            {link.label}
          </a>
        )}
      </For>
    );
  }
  return (
    <>
      <a href="#main-content" class="skip-link">
        {en.skip}
      </a>
      <header class="topbar">
        <div class="topbar-inner">
          <a
            href="/"
            class="wordmark"
            onClick={(event) => navigate(event, "/")}
          >
            {en.brand}
            <span aria-hidden="true" class="wordmark-dot" />
          </a>
          <div class="header-account">
            <Show when={viewer()?.kind === "member"}>
              <a
                class="text-link"
                href="/profile"
                onClick={(e) => navigate(e, "/profile")}
              >
                Profile
              </a>
              <a
                class="text-link"
                href="/settings"
                onClick={(e) => navigate(e, "/settings")}
              >
                Settings
              </a>
            </Show>
            <a
              class="text-link"
              href="/account"
              onClick={(event) => navigate(event, "/account")}
            >
              {viewer()?.kind === "member" ? en.accountTitle : "Sign in"}
            </a>
            <span class="session-state" role="status">
              <span
                class="session-dot"
                classList={{ active: viewer()?.kind === "member" }}
                aria-hidden="true"
              />
              <Show
                when={viewer()}
                fallback={viewerLoading() ? en.checking : en.sessionUnavailable}
              >
                {(current) =>
                  current().kind === "member" ? en.signedIn : en.signedOut
                }
              </Show>
            </span>
          </div>
        </div>
      </header>
      <div class="layout">
        <nav class="navigation" aria-label={en.navigation}>
          <NavigationLinks />
          <Show when={viewer()?.kind === "member"}>
            <a
              href="/friends"
              aria-current={route() === "friends" ? "page" : undefined}
              onClick={(e) => navigate(e, "/friends")}
            >
              Connections
            </a>
          </Show>
        </nav>
        <main id="main-content" ref={main} tabindex="-1">
          <Suspense
            fallback={
              <Surface>
                <Feedback
                  kind="loading"
                  title={en.loading}
                  description={en.loadingDescription}
                />
              </Surface>
            }
          >
            <Switch
              fallback={
                <Surface>
                  <Feedback
                    kind="denied"
                    title={en.missingTitle}
                    description={en.missingDescription}
                  />
                  <a
                    class="text-link"
                    href="/"
                    onClick={(event) => navigate(event, "/")}
                  >
                    {en.back}
                  </a>
                </Surface>
              }
            >
              <Match when={route() === "overview"}>
                <Overview
                  status={status()}
                  viewer={viewer()}
                  viewerLoading={viewerLoading()}
                  retry={() => void refresh()}
                />
              </Match>
              <Match when={route() === "account"}>
                <Account
                  viewer={viewer()}
                  loading={viewerLoading()}
                  refresh={() => void refresh()}
                />
              </Match>
              <Match
                when={
                  route() === "profile" ||
                  route() === "privacy" ||
                  route() === "settings"
                }
              >
                <Show
                  when={viewer()?.kind === "member" && !viewerLoading()}
                  fallback={
                    <Surface>
                      <h1>
                        {viewerLoading()
                          ? "Checking session"
                          : "Sign in to continue"}
                      </h1>
                      <a class="text-link" href="/account">
                        Account
                      </a>
                    </Surface>
                  }
                >
                  <Show
                    when={route() === "settings"}
                    fallback={
                      <Show when={route() as "profile" | "privacy"} keyed>
                        {(section) => <ProfileEditor section={section} />}
                      </Show>
                    }
                  >
                    <Settings />
                  </Show>
                </Show>
              </Match>
              <Match when={route() === "friends"}>
                <Show
                  when={viewer()?.kind === "member" && !viewerLoading()}
                  fallback={
                    <Surface>
                      <h1>Sign in to continue</h1>
                      <a href="/account">Account</a>
                    </Surface>
                  }
                >
                  <Friends />
                </Show>
              </Match>
              <Match when={route() === "public-profile"}>
                <Show
                  when={
                    viewer() && !viewerLoading() && profileHandle(path())
                      ? path() + ":" + (scopeKey(viewer()) ?? "guest")
                      : undefined
                  }
                  keyed
                  fallback={
                    <Surface>
                      <p>Checking access…</p>
                    </Surface>
                  }
                >
                  {(key) => (
                    <PublicProfileScreen
                      handle={profileHandle(key.split(":")[0] ?? "")!}
                      account={account()}
                    />
                  )}
                </Show>
              </Match>
              <Match when={route() === "appearance"}>
                <Appearance
                  theme={theme()}
                  choose={(value) => void updateTheme(value)}
                  busy={themeBusy() || viewerLoading() || !viewer()}
                  error={themeError()}
                  member={viewer()?.kind === "member"}
                />
              </Match>
            </Switch>
          </Suspense>
        </main>
      </div>
    </>
  );
}
