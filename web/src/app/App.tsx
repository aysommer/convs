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
import { Skeleton } from "./Skeleton";
import { Surface } from "@/controls/surface";
import { en } from "@/i18n";
import { Workspace } from "./Workspace";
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
const Settings = lazy(() => import("@/views/settings"));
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
  return (
    <Workspace
      viewer={viewer()}
      loading={viewerLoading()}
      route={route()}
      navigate={navigate}
      open={changeRoute}
    >
      <main id="main-content" ref={main} tabindex="-1">
        <ErrorBoundary
          fallback={
            <section role="alert">
              <h1>Page unavailable</h1>
              <p>Reload the page to try again.</p>
              <button
                type="button"
                class="text-link"
                onClick={() => location.reload()}
              >
                Reload page
              </button>
            </section>
          }
        >
          <Suspense
            fallback={
              <Skeleton kind={route()} member={viewer()?.kind === "member"} />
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
                  navigate={navigate}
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
                    viewerLoading() ? (
                      <Skeleton kind={route()} />
                    ) : (
                      <Surface>
                        <h1>Sign in to continue</h1>
                        <a class="text-link" href="/account">
                          Account
                        </a>
                      </Surface>
                    )
                  }
                >
                  <Show
                    when={route() === "settings"}
                    fallback={
                      <Show when={route() as "profile" | "privacy"} keyed>
                        {(section) =>
                          section === "privacy" ? (
                            <Privacy />
                          ) : (
                            <ProfileEditor />
                          )
                        }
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
                    viewerLoading() ? (
                      <Skeleton kind={route()} />
                    ) : (
                      <Surface>
                        <h1>Sign in to continue</h1>
                        <a href="/account">Account</a>
                      </Surface>
                    )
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
                    <Show
                      when={!viewerLoading()}
                      fallback={<Skeleton kind="public-profile" />}
                    >
                      <Surface>
                        <p>{en.sessionUnavailable}</p>
                      </Surface>
                    </Show>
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
        </ErrorBoundary>
      </main>
    </Workspace>
  );
}
