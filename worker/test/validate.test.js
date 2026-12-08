import { test } from "node:test";
import assert from "node:assert/strict";
import { validatePayload, validatePoint } from "../src/validate.js";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const point = () => ({
  tool: "claude-code", plan: "max_5x", plan_source: "declared", window: "weekly", week: "2026-12-07",
  pct_used: 22.4, pct_resolution: 0.1, other_use: "unsure", calls: 10,
  tokens: { "claude-opus-5-5": { input: 1, cache_write: 2, cache_read: 3, output: 4 } },
});
const payload = (points = [point()]) => ({
  schema: 1, client: "quota-index/0.1.0", contributor: "4a2c2f50-8c21-4a4f-ac63-92ee3727ea57", points,
});

test("accepts a good payload", () => assert.deepEqual(validatePayload(payload(), NOW), { ok: true }));

test("rejects bad points", () => {
  const cases = [["week", "2026-12-08"], ["week", "2027-02-01"], ["pct_used", 0.9], ["plan", "plus"],
    ["calls", 1.5], ["tokens", { "/Users/me/x": { input: 1, cache_write: 0, cache_read: 0, output: 0 } }]];
  for (const [k, v] of cases) {
    const p = point(); p[k] = v;
    assert.ok(validatePoint(p, NOW).length, `${k}=${JSON.stringify(v)}`);
  }
  const p = point(); p.cwd = "/Users/me";
  assert.ok(validatePoint(p, NOW).length);
});

test("rejects extra top-level fields, bad ids and duplicates", () => {
  assert.equal(validatePayload({ ...payload(), email: "a@b.c" }, NOW).ok, false);
  assert.equal(validatePayload({ ...payload(), contributor: "acct-123" }, NOW).ok, false);
  assert.equal(validatePayload(payload([point(), point()]), NOW).ok, false);
});

test("codex whole-percent rule", () => {
  const p = { ...point(), tool: "codex", plan: "plus", plan_source: "log", pct_resolution: 1, pct_used: 9 };
  assert.ok(validatePoint(p, NOW).includes("pct_used below 10 meter steps"));
  assert.deepEqual(validatePoint({ ...p, pct_used: 10 }, NOW), []);
});
