import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSecurity } from "../src/services/security.ts";
import { parsePublicProfile, parseSettings } from "../src/services/profile.ts";
import { validPreview } from "../src/controls/media-preview/validate.ts";
const id = "11111111-1111-4111-8111-111111111111";
test("security responses project only verified data and reject unsafe record identifiers", () => {
  const info = {
    email: "user@example.test",
    factor_enabled: true,
    privileged: false,
  };
  const row = {
    id,
    current: true,
    created_at: 1,
    last_seen_at: 2,
    expires_at: 3,
  };
  const invite = { id, status: "available", expires_at: 3 };
  const parse = (session: unknown, invitation: unknown) =>
    parseSecurity(info, { sessions: [session] }, { invitations: [invitation] });
  assert.deepEqual(parse({ ...row, secret: "hidden" }, invite)?.sessions, [
    row,
  ]);
  assert.equal(parse({ ...row, id: "../logout-all" }, invite), undefined);
  assert.equal(parse(row, { ...invite, id: "../sessions" }), undefined);
  assert.equal(parse(row, { ...invite, status: "unknown" }), undefined);
  assert.equal(parse({ ...row, current: "false" }, invite), undefined);
});
test("profile and theme parsing rejects path fragments and coerced values", () => {
  assert.equal(
    parsePublicProfile({ id, handle: "../settings", fields: {} }),
    undefined,
  );
  assert.equal(
    parsePublicProfile({ id: "bad", handle: "person", fields: {} }),
    undefined,
  );
  assert.equal(
    parseSettings({
      revision: 1,
      preferences: {
        theme: ["dark"],
        message_alerts: true,
        social_alerts: true,
      },
    }),
    undefined,
  );
});
test("media previews require a local canonical path and integer dimensions", () => {
  const path = "/api/v1/media/" + id + "/preview";
  assert.ok(validPreview(path, 1, 8192));
  for (const src of [
    "https://example.test" + path,
    path + "?token=x",
    path.replace(id, "-".repeat(36)),
    path.replace(id, "00000000-0000-0000-0000-000000000000"),
  ])
    assert.equal(validPreview(src, 10, 10), false);
  for (const size of [0, 0.5, 8193, NaN])
    assert.equal(validPreview(path, size, 10), false);
});
