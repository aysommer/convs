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
import { checkHealth } from "./health";
import type { HealthState } from "./health";
import { AccountScope, fetchViewer, scopeKey } from "./account";
import type { Viewer } from "./account";
import { loadTheme, resolveTheme, saveTheme, browserStorage } from "./theme";
import type { ThemePreference } from "./theme";
import { routeFor } from "./router";
import { Feedback, Surface } from "./components/controls";
import { en } from "./messages";
const Overview = lazy(() => import("./screens/Overview"));
const Appearance = lazy(() => import("./screens/Appearance"));
const Account = lazy(() => import("./screens/Account"));
const links = [
  { href: "/", route: "overview", label: en.overview },
  { href: "/appearance", route: "appearance", label: en.appearance },
] as const;

export default function App() {
  const [route, setRoute] = createSignal(routeFor(location.pathname));
  const [status, setStatus] = createSignal<HealthState>("loading");
  const [viewer, setViewer] = createSignal<Viewer>();
  const [viewerLoading, setViewerLoading] = createSignal(true);
  const [theme, setTheme] = createSignal<ThemePreference>(
    loadTheme(browserStorage()),
  );
  const [systemDark, setSystemDark] = createSignal(
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const scope = new AccountScope();
  let active: AbortController | undefined;
  let main!: HTMLElement;
  let lastAccount: string | undefined;
  const account = () => {
    const current = viewer();
    return current?.kind === "member" ? current.account : undefined;
  };
  function updateTheme(value: ThemePreference) {
    setTheme(value);
    saveTheme(browserStorage(), value, account());
  }
  createEffect(() => {
    document.documentElement.dataset.theme = resolveTheme(
      theme(),
      systemDark(),
    );
  });
  function syncTheme() {
    const current = account();
    if (lastAccount !== current) {
      lastAccount = current;
      setTheme(loadTheme(browserStorage(), current));
    }
  }
  async function refresh() {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    scope.invalidate();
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
    const identity = fetchViewer(signal).then((result) => {
      if (active !== controller || controller.signal.aborted) return;
      scope.switchTo(scopeKey(result));
      setViewer(result);
      setViewerLoading(false);
      syncTheme();
    });
    await Promise.all([health, identity]);
  }
  function changeRoute(path: string) {
    if (location.pathname !== path) history.pushState(null, "", path);
    setRoute(routeFor(path));
    requestAnimationFrame(() => main.focus());
  }
  function navigate(event: MouseEvent, path: string) {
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
      setRoute(routeFor(location.pathname));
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
      if (document.visibilityState !== "visible" || current?.kind !== "member") return;
      const result = await fetchViewer(AbortSignal.timeout(4000));
      if (viewer() === current && scopeKey(result) !== scopeKey(current)) void refresh();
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
  const nav = (): JSX.Element => (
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
          <div class="header-account"><a class="text-link" href="/account" onClick={(event) => navigate(event, "/account")}>{viewer()?.kind === "member" ? en.accountTitle : "Sign in"}</a>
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
          </span></div>
        </div>
      </header>
      <div class="layout">
        <nav class="navigation" aria-label={en.navigation}>
          {nav()}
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
              <Match when={route() === "account"}><Account viewer={viewer()} loading={viewerLoading()} refresh={()=>void refresh()}/></Match>
              <Match when={route() === "appearance"}>
                <Appearance theme={theme()} choose={updateTheme} />
              </Match>
            </Switch>
          </Suspense>
        </main>
      </div>
    </>
  );
}
