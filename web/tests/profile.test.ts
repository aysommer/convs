import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  parsePublicProfile,
  parseOwnProfile,
  parseSettings,
  profileHandle,
  profileFields,
} from "../src/services/profile.ts";
test("profile projection only renders known, present fields", () => {
  assert.deepEqual(
    parsePublicProfile({
      id: "11111111-1111-4111-8111-111111111111",
      handle: "example",
      fields: {
        display_name: "Example",
        status: "",
        city: "City",
        password_hash: "hidden",
        unknown: "hidden",
      },
      email: "hidden",
    }),
    {
      id: "11111111-1111-4111-8111-111111111111",
      handle: "example",
      fields: { display_name: "Example", city: "City" },
    },
  );
  assert.equal(parsePublicProfile({ foo: "bad" }), undefined);
  assert.equal(profileHandle("/profiles/hello_1"), "hello_1");
  assert.equal(profileHandle("/profiles/../settings"), undefined);
});
test("owner profile parser only accepts expected fields and policies", () => {
  const fields = Object.fromEntries(profileFields.map(([key]) => [key, ""]));
  const parsed = parseOwnProfile({
    id: "11111111-1111-4111-8111-111111111111",
    handle: "example",
    display_name: "Example",
    revision: 1,
    fields: { ...fields, unknown: "secret" },
    privacy: {
      guest_visible: false,
      directory_visible: true,
      audiences: { display_name: "members", unknown: "public" },
      interactions: { message: "public", call: "friends" },
    },
  });
  assert.ok(parsed);
  assert.equal(Object.keys(parsed.fields).length, 8);
  assert.deepEqual(parsed.privacy.audiences, { display_name: "members" });
  assert.deepEqual(parsed.privacy.interactions, { call: "friends" });
  assert.equal(parseOwnProfile({ ...parsed, revision: 0 }), undefined);
});
test("settings require a valid revision and explicit typed preferences", () => {
  const preferences = {
    theme: "dark",
    message_alerts: false,
    social_alerts: true,
  };
  assert.deepEqual(parseSettings({ revision: 2, preferences }), {
    revision: 2,
    preferences,
  });
  assert.equal(
    parseSettings({
      revision: 2,
      preferences: { ...preferences, theme: "bogus" },
    }),
    undefined,
  );
  assert.equal(
    parseSettings({
      revision: 2,
      preferences: { ...preferences, social_alerts: "true" },
    }),
    undefined,
  );
});
test("list rules keep only recognized keys and valid list IDs", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const fields = Object.fromEntries(profileFields.map(([key]) => [key, ""]));
  const parsed = parseOwnProfile({
    id: "11111111-1111-4111-8111-111111111111",
    handle: "example",
    display_name: "Example",
    revision: 1,
    fields,
    privacy: {
      guest_visible: false,
      directory_visible: false,
      audiences: { biography: "private" },
      interactions: { message: "private" },
      list_rules: {
        "field:biography": id,
        "action:message": id,
        "field:unknown": id,
        "field:status": "bad",
      },
    },
  });
  assert.deepEqual(parsed?.privacy.list_rules, {
    "field:biography": id,
    "action:message": id,
  });
});
