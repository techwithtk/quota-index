// quota-index Worker: accepts opt-in data points and serves the aggregate the page charts.
//
//   POST /api/submit   validated, rate-limited upsert of a contributor's points
//   POST /api/forget   delete every row of a contributor id
//   GET  /api/index    per tool, plan and week: sample size and medians of tokens per 1%
//   GET  /api/health
//
// Nothing here stores IP addresses. Rate limiting keeps a salted hash per hour
// and deletes it after two hours.

import { MAX_BODY, totals, validatePayload, WINDOWS } from "./validate.js";

const PER_IP_PER_HOUR = 10;
const GLOBAL_PER_HOUR = 2000;

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", ...extra },
  });

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function rateLimited(request, env) {
  const now = Date.now();
  const hour = Math.floor(now / 3600e3);
  const day = new Date(now).toISOString().slice(0, 10);
  const ip = request.headers.get("cf-connecting-ip") || "local";
  const key = await sha256(`${env.RATE_SALT || "dev-only-salt"}|${day}|${ip}`);
  const [, mine, all] = await env.DB.batch([
    env.DB.prepare("DELETE FROM rate WHERE hour < ?").bind(hour - 1),
    env.DB.prepare(
      "INSERT INTO rate (key, hour, n) VALUES (?, ?, 1) ON CONFLICT (key, hour) DO UPDATE SET n = n + 1 RETURNING n",
    ).bind(key, hour),
    env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM rate WHERE hour = ?").bind(hour),
  ]);
  return mine.results[0].n > PER_IP_PER_HOUR || all.results[0].n > GLOBAL_PER_HOUR;
}

async function readJson(request) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_BODY) return { error: "body too large", status: 413 };
  const text = await request.text();
  if (text.length > MAX_BODY) return { error: "body too large", status: 413 };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { error: "body is not JSON", status: 400 };
  }
}

async function submit(request, env) {
  if (await rateLimited(request, env)) return json({ error: "too many submissions, try again in an hour" }, 429);
  const { body, error, status } = await readJson(request);
  if (error) return json({ error }, status);
  const check = validatePayload(body);
  if (!check.ok) return json({ error: "invalid payload", details: check.errors }, 400);

  const who = await sha256(body.contributor);
  const day = new Date().toISOString().slice(0, 10);
  const stmt = env.DB.prepare(
    `INSERT INTO points (contributor_hash, tool, plan, plan_source, win, week, pct_used, pct_resolution,
       other_use, calls, tokens_all, tokens_no_cache_read, tokens_output, tokens_json, client, received_day)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (contributor_hash, tool, plan, win, week) DO UPDATE SET
       plan_source = excluded.plan_source, pct_used = excluded.pct_used, pct_resolution = excluded.pct_resolution,
       other_use = excluded.other_use, calls = excluded.calls, tokens_all = excluded.tokens_all,
       tokens_no_cache_read = excluded.tokens_no_cache_read, tokens_output = excluded.tokens_output,
       tokens_json = excluded.tokens_json, client = excluded.client, received_day = excluded.received_day`,
  );
  await env.DB.batch(
    body.points.map((p) => {
      const t = totals(p.tokens);
      return stmt.bind(who, p.tool, p.plan, p.plan_source, p.window, p.week, p.pct_used, p.pct_resolution,
        p.other_use, p.calls, t.all, t.noCacheRead, t.output, JSON.stringify(p.tokens), body.client, day);
    }),
  );
  return json({ accepted: body.points.length });
}

async function forget(request, env) {
  if (await rateLimited(request, env)) return json({ error: "too many requests, try again in an hour" }, 429);
  const { body, error, status } = await readJson(request);
  if (error) return json({ error }, status);
  if (typeof body?.contributor !== "string" || body.contributor.length > 64) return json({ error: "contributor" }, 400);
  const r = await env.DB.prepare("DELETE FROM points WHERE contributor_hash = ?").bind(await sha256(body.contributor)).run();
  return json({ deleted: r.meta.changes });
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const METRICS = { all: "tokens_all", no_cache_read: "tokens_no_cache_read", output: "tokens_output" };

async function index(url, env) {
  const win = url.searchParams.get("window") || "weekly";
  if (!WINDOWS.includes(win)) return json({ error: "window must be weekly or 5h" }, 400);
  const { results } = await env.DB.prepare(
    `SELECT tool, plan, week, pct_used, pct_resolution, other_use, tokens_all, tokens_no_cache_read,
            tokens_output, tokens_json FROM points WHERE win = ? ORDER BY tool, plan, week`,
  ).bind(win).all();

  const groups = new Map();
  for (const r of results) {
    const k = `${r.tool}|${r.plan}|${r.week}`;
    if (!groups.has(k)) groups.set(k, { tool: r.tool, plan: r.plan, week: r.week, rows: [] });
    groups.get(k).rows.push(r);
  }
  const series = new Map();
  for (const g of groups.values()) {
    const point = { week: g.week, n: g.rows.length, n_no_other_use: g.rows.filter((r) => r.other_use === "no").length };
    for (const [name, col] of Object.entries(METRICS)) {
      const vals = g.rows.map((r) => r[col] / r.pct_used).sort((a, b) => a - b);
      point[name] = {
        median: Math.round(quantile(vals, 0.5)),
        // Spread only from 5 contributors up; below that it would describe individuals.
        ...(vals.length >= 5 && { p25: Math.round(quantile(vals, 0.25)), p75: Math.round(quantile(vals, 0.75)) }),
      };
    }
    point.pct_used = { min: Math.min(...g.rows.map((r) => r.pct_used)), max: Math.max(...g.rows.map((r) => r.pct_used)) };
    point.pct_resolution = Math.max(...g.rows.map((r) => r.pct_resolution));
    const byModel = {};
    let sum = 0;
    for (const r of g.rows) {
      for (const [m, v] of Object.entries(JSON.parse(r.tokens_json))) {
        const t = v.input + v.cache_write + v.cache_read + v.output;
        byModel[m] = (byModel[m] || 0) + t;
        sum += t;
      }
    }
    point.models = Object.entries(byModel).sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([model, t]) => ({ model, share: sum ? Math.round((t / sum) * 1000) / 1000 : 0 }));
    const sk = `${g.tool}|${g.plan}`;
    if (!series.has(sk)) series.set(sk, { tool: g.tool, plan: g.plan, points: [] });
    series.get(sk).points.push(point);
  }
  const contributors = await env.DB.prepare("SELECT COUNT(DISTINCT contributor_hash) AS n FROM points").first("n");
  return json(
    { window: win, generated_at: new Date().toISOString(), contributors, min_steps: 10, series: [...series.values()] },
    200,
    { "cache-control": "public, max-age=60" },
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      if (request.method === "POST" && !env.RATE_SALT && !local) {
        // Without a secret salt the hashed IPs in the rate table could be reversed. Refuse writes.
        return json({ error: "server not configured: RATE_SALT secret missing" }, 503);
      }
      if (url.pathname === "/api/submit" && request.method === "POST") return await submit(request, env);
      if (url.pathname === "/api/forget" && request.method === "POST") return await forget(request, env);
      if (url.pathname === "/api/index" && request.method === "GET") return await index(url, env);
      if (url.pathname === "/api/health") return json({ ok: true });
      if (url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404);
      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error(err);
      return json({ error: "server error" }, 500);
    }
  },
};
