import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHealth, readHealth } from "../src/services/health.ts";

test("recognizes only a successful health payload", () => {
  assert.equal(readHealth({ status: "ok" }), "ready");
  assert.equal(readHealth({ status: "unavailable" }), "unavailable");
  assert.equal(readHealth(null), "unavailable");
  assert.equal(readHealth("ok"), "unavailable");
});

test("requests a same-origin uncached read", async () => {
  const controller = new AbortController();
  const result = await checkHealth(controller.signal, async (path, options) => {
    assert.equal(path, "/api/v1/health/ready");
    assert.equal(options?.method, "GET");
    assert.equal(options?.cache, "no-store");
    assert.equal(options?.redirect, "error");
    assert.equal(options?.signal, controller.signal);
    return Response.json({ status: "ok" });
  });
  assert.equal(result, "ready");
});

test("handles a failed response without exposing response content", async () => {
  const result = await checkHealth(new AbortController().signal, async () => {
    return new Response("private database error", { status: 503 });
  });
  assert.equal(result, "unavailable");
});

test("handles network and malformed response errors", async () => {
  const signal = new AbortController().signal;
  assert.equal(
    await checkHealth(signal, async () => {
      throw new Error("network");
    }),
    "unavailable",
  );
  assert.equal(
    await checkHealth(signal, async () => new Response("bad json")),
    "unavailable",
  );
});
