import {
  createSignal,
  createEffect,
  lazy,
  onCleanup,
  onMount,
  Switch,
  Match,
  Suspense,
  ErrorBoundary,
  Show,
} from "solid-js";
import type { JSX } from "solid-js";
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
import { Skeleton } from "./Skeleton";
import { Surface } from "@/controls/surface";
import { en } from "@/i18n";
const Workspace = lazy(() =>
  import("./Workspace").then((m) => ({ default: m.Workspace })),
);
const Guest = lazy(() => import("@/views/account/Guest"));
const Feedback = lazy(() =>
  import("@/controls/feedback").then((m) => ({ default: m.Feedback })),
);
const Overview = lazy(() => import("@/views/overview"));
const Appearance = lazy(() => import("@/views/appearance"));
const Account = lazy(() => import("@/views/account"));
const ProfileEditor = lazy(() => import("@/views/profile/Edit"));
const Privacy = lazy(() => import("@/views/profile/Privacy"));
const PublicProfileScreen = lazy(() => import("@/views/profile/PublicProfile"));
const Friends = lazy(() => import("@/views/friends/Friends"));
const Photos = lazy(() => import("@/views/photos/Photos"));
const Settings = lazy(() => import("@/views/settings"));
/** Coordinates routing, account-scoped requests and the active theme. */
export default function App(): JSX.Element {
  const [path, setPath] = createSignal(location.pathname);
  const route = (): Route => routeFor(path());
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
  /** The session identifier is valid only after the viewer check. */
  const session = (): string => {
    const current = viewer();
    return current?.kind === "member" ? current.scope : "";
  };
  const account = (): string | undefined => {
    const current = viewer();
    return current?.kind === "member" ? current.account : undefined;
  };
  /** Writes the current preferences with a revision guard before caching the choice. */
  async function updateTheme(value: ThemePreference): Promise<void> {
    const current = viewer();
    if (current?.kind !== "member" || themeBusy()) return;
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
    setViewerLoading(true);
    setViewer(undefined);
    syncTheme();

    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(4000),
    ]);
    const result = await fetchViewer(signal);
    if (active !== controller || controller.signal.aborted) return;
    const access = ["/login", "/register"].includes(location.pathname);
    if (result?.kind === "anonymous" && !access)
      history.replaceState(null, "", "/login");
    if (result?.kind === "member" && access)
      history.replaceState(null, "", "/");
    setPath(location.pathname);
    scope.switchTo(scopeKey(result));
    setViewer(result);
    syncTheme();
    if (result?.kind === "member") {
      setThemeBusy(true);
      const r = await identityRequest("me/settings", "GET", undefined, signal);
      if (active !== controller || controller.signal.aborted) return;
      if (r.status === 401) {
        setViewer(undefined);
        scope.invalidate();
        syncTheme();
        setThemeBusy(false);
        setViewerLoading(false);
        return;
      }
      const settings = r.ok ? parseSettings(r.data) : undefined;
      if (settings) {
        setTheme(settings.preferences.theme);
        saveTheme(browserStorage(), settings.preferences.theme, result.account);
      } else setThemeError("Could not load account preferences.");
      setThemeBusy(false);
    }
    setViewerLoading(false);
  }
  /** Updates history and moves focus to the main content. */
  function changeRoute(path: string): void {
    if (location.pathname !== path) history.pushState(null, "", path);
    setPath(path);
    requestAnimationFrame(() => main?.focus());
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
      void refresh().then(() => requestAnimationFrame(() => main?.focus()));
    };
    const visibility = () => {
      if (viewer()?.kind === "anonymous") return;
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
    const expired = (): void => {
      if (account() && !viewerLoading()) void refresh();
    };
    addEventListener("convs:expired", expired);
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
      removeEventListener("convs:expired", expired);
      removeEventListener("popstate", pop);
      document.removeEventListener("visibilitychange", visibility);
      removeEventListener("pageshow", restored);
      removeEventListener("pagehide", pagehide);
    });
  });
  return (
    <ErrorBoundary
      fallback={
        <main role="alert">
          Page unavailable.{" "}
          <button onClick={() => location.reload()}>Reload page</button>
        </main>
      }
    >
      <Show
        when={!viewerLoading() && account()}
        fallback={
          <main class="access-page">
            <h1>{en.brand}</h1>
            <Suspense fallback={<Skeleton kind="credentials" />}>
              <Switch fallback={<Skeleton kind="credentials" />}>
                <Match
                  when={!viewerLoading() && viewer()?.kind === "anonymous"}
                >
                  <Guest refresh={() => void refresh()} />
                </Match>
                <Match when={!viewerLoading() && !viewer()}>
                  <Surface>
                    <p role="alert">{en.sessionUnavailable}</p>
                    <button class="text-link" onClick={() => void refresh()}>
                      Check again
                    </button>
                  </Surface>
                </Match>
              </Switch>
            </Suspense>
          </main>
        }
      >
        <Suspense fallback={<Skeleton kind={route()} member />}>
          <Workspace route={route()} navigate={navigate} open={changeRoute}>
            <main id="main-content" ref={main} tabindex="-1">
              <Suspense
                fallback={
                  <Skeleton
                    kind={route()}
                    member={viewer()?.kind === "member"}
                  />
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
                    <Overview navigate={navigate} />
                  </Match>
                  <Match when={route() === "account"}>
                    <Account refresh={() => void refresh()} />
                  </Match>
                  <Match when={route() === "profile"}>
                    <ProfileEditor />
                  </Match>
                  <Match when={route() === "privacy"}>
                    <Privacy />
                  </Match>
                  <Match when={route() === "settings"}>
                    <Settings
                      session={session()}
                      refresh={() => void refresh()}
                    />
                  </Match>
                  <Match when={route() === "photos"}>
                    <Photos />
                  </Match>
                  <Match when={route() === "friends"}>
                    <Friends />
                  </Match>
                  <Match when={route() === "public-profile"}>
                    <Show when={profileHandle(path())} keyed>
                      {(handle) => (
                        <PublicProfileScreen
                          handle={handle}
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
          </Workspace>
        </Suspense>
      </Show>
    </ErrorBoundary>
  );
}
