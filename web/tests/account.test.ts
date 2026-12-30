import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  AccountScope,
  fetchViewer,
  readViewer,
  scopeKey,
} from "../src/services/account.ts";
const a = {
  kind: "member",
  account: "11111111-1111-4111-8111-111111111111",
  scope: "33333333-3333-4333-8333-333333333333",
  policy_revision: 1,
} as const;
const b = {
  ...a,
  account: "22222222-2222-4222-8222-222222222222",
  scope: "44444444-4444-4444-8444-444444444444",
};
test("account switch aborts requests, drops cached data and rejects stale replies", () => {
  const store = new AccountScope();
  store.switchTo(scopeKey(a));
  const pending = store.begin()!;
  assert.equal(pending.commit("inbox", ["private"]), true);
  assert.deepEqual(store.get("inbox"), ["private"]);
  store.switchTo(scopeKey(b));
  assert.equal(pending.signal.aborted, true);
  assert.equal(pending.commit("inbox", ["stale"]), false);
  assert.equal(store.get("inbox"), undefined);
  const second = store.begin()!;
  assert.equal(second.commit("inbox", ["new"]), true);
  second.finish();
  store.invalidate();
  assert.equal(store.get("inbox"), undefined);
  assert.equal(store.begin(), undefined);
});
test("policy revision and session changes invalidate the scope", () => {
  assert.notEqual(scopeKey(a), scopeKey({ ...a, policy_revision: 2 }));
  assert.notEqual(scopeKey(a), scopeKey({ ...a, scope: b.scope }));
  assert.equal(scopeKey({ kind: "anonymous" }), undefined);
  assert.equal(readViewer({ ...a, policy_revision: 0 }), undefined);
  assert.equal(
    readViewer({ ...a, account: "00000000-0000-0000-0000-000000000000" }),
    undefined,
  );
});
test("viewer read is same origin, no store, and accepts only validated identity", async () => {
  const result = await fetchViewer(
    new AbortController().signal,
    async (input, init) => {
      assert.equal(input, "/api/v1/viewer");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.credentials, "same-origin");
      assert.equal(init?.redirect, "error");
      return new Response(JSON.stringify(a));
    },
  );
  assert.deepEqual(result, a);
  assert.equal(
    await fetchViewer(
      new AbortController().signal,
      async () => new Response("{}", { status: 401 }),
    ),
    undefined,
  );
});
