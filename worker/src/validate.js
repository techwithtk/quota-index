// Submission rules. Mirrors collector/quota_index/points.py (validate_point).

export const PLANS = {
  "claude-code": ["pro", "max_5x", "max_20x", "ultra", "team", "enterprise", "other"],
  codex: ["free", "go", "plus", "pro", "business", "enterprise", "edu", "other"],
};
export const WINDOWS = ["weekly", "5h"];
export const CLASSES = ["input", "cache_write", "cache_read", "output"];
export const MIN_STEPS = 10;
export const MAX_POINTS = 60;
export const MAX_MODELS = 12;
export const MAX_BODY = 32 * 1024;

const POINT_KEYS = ["tool", "plan", "plan_source", "window", "week", "pct_used", "pct_resolution",
  "other_use", "calls", "tokens"];
const TOP_KEYS = ["schema", "client", "contributor", "points"];
const MODEL_RE = /^(claude|gpt|o[0-9]|codex)[a-z0-9.\-]{0,60}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CLIENT_RE = /^quota-index\/\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const WEEK_RE = /^\d{4}-\d{2}-\d{2}$/;
const FIRST_WEEK = "2025-01-06";

const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function totals(tokens) {
  let all = 0, cacheRead = 0, output = 0;
  for (const v of Object.values(tokens)) {
    for (const c of CLASSES) all += v[c];
    cacheRead += v.cache_read;
    output += v.output;
  }
  return { all, noCacheRead: all - cacheRead, output };
}

function checkWeek(week, now) {
  if (typeof week !== "string" || !WEEK_RE.test(week)) return false;
  const d = new Date(week + "T00:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== week || d.getUTCDay() !== 1) return false;
  return week >= FIRST_WEEK && d.getTime() <= now + 7 * 86400e3;
}

export function validatePoint(p, now = Date.now()) {
  const errs = [];
  if (!isObj(p)) return ["not an object"];
  const extra = Object.keys(p).filter((k) => !POINT_KEYS.includes(k));
  if (extra.length) errs.push(`unknown fields ${extra.join(",")}`);
  if (!Object.hasOwn(PLANS, p.tool)) return [...errs, "tool"];
  if (!PLANS[p.tool].includes(p.plan)) errs.push("plan");
  if (!["log", "declared"].includes(p.plan_source)) errs.push("plan_source");
  if (!WINDOWS.includes(p.window)) errs.push("window");
  if (!checkWeek(p.week, now)) errs.push("week");
  const res = p.pct_resolution;
  if (res !== 0.1 && res !== 1) errs.push("pct_resolution");
  const pct = p.pct_used;
  if (typeof pct !== "number" || !Number.isFinite(pct) || pct <= 0 || pct > 100) errs.push("pct_used");
  else if ((res === 0.1 || res === 1) && pct < MIN_STEPS * res - 1e-9) errs.push("pct_used below 10 meter steps");
  if (!["yes", "no", "unsure"].includes(p.other_use)) errs.push("other_use");
  if (!isInt(p.calls, 1, 10_000_000)) errs.push("calls");
  const tok = p.tokens;
  if (!isObj(tok) || Object.keys(tok).length < 1 || Object.keys(tok).length > MAX_MODELS) {
    errs.push("tokens");
  } else {
    for (const [name, v] of Object.entries(tok)) {
      if (!(name === "other" || MODEL_RE.test(name))) errs.push("model name");
      const keys = isObj(v) ? Object.keys(v) : [];
      if (keys.length !== CLASSES.length || !CLASSES.every((c) => isInt(v[c], 0, 50_000_000_000))) {
        errs.push("token counts");
      }
    }
    if (!errs.length && totals(tok).all <= 0) errs.push("zero tokens");
  }
  return errs;
}

export function validatePayload(body, now = Date.now()) {
  if (!isObj(body)) return { ok: false, errors: ["body must be a JSON object"] };
  const extra = Object.keys(body).filter((k) => !TOP_KEYS.includes(k));
  const errors = [];
  if (extra.length) errors.push(`unknown fields ${extra.join(",")}`);
  if (body.schema !== 1) errors.push("schema must be 1");
  if (typeof body.client !== "string" || !CLIENT_RE.test(body.client)) errors.push("client");
  if (typeof body.contributor !== "string" || !UUID_RE.test(body.contributor)) errors.push("contributor must be a random UUID v4");
  if (!Array.isArray(body.points) || body.points.length < 1 || body.points.length > MAX_POINTS) {
    errors.push(`points must be an array of 1 to ${MAX_POINTS}`);
  } else {
    const seen = new Set();
    body.points.forEach((p, i) => {
      const e = validatePoint(p, now);
      if (e.length) errors.push(`points[${i}]: ${e.join("; ")}`);
      else {
        const k = [p.tool, p.plan, p.window, p.week].join("|");
        if (seen.has(k)) errors.push(`points[${i}]: duplicate of an earlier point`);
        seen.add(k);
      }
    });
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}
