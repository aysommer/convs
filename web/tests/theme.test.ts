import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  loadTheme,
  saveTheme,
  resolveTheme,
  themePreference,
} from "../src/services/theme.ts";
import { routeFor } from "../src/routes/router.ts";
test("system alone follows device and invalid preference defaults to light", () => {
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(themePreference("unknown"), "light");
});
test("guest and account theme choices do not bleed across accounts", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  saveTheme(storage, "dark", "a");
  saveTheme(storage, "system");
  assert.equal(loadTheme(storage, "b"), "light");
  assert.equal(loadTheme(storage, "a"), "dark");
  assert.equal(loadTheme(storage), "system");
  assert.equal(
    loadTheme({
      getItem: () => {
        throw Error("blocked");
      },
    }),
    "light",
  );
});
test("only enabled app routes are resolved", () => {
  assert.equal(routeFor("/"), "overview");
  assert.equal(routeFor("/appearance"), "appearance");
  assert.equal(routeFor("/messages"), "missing");
});
