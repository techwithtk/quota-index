"""Turn limit readings and token logs into data points, and check them.

A data point is one limit window on one machine:

    tokens this machine logged from the window's start to the reading
    ---------------------------------------------------------------- = tokens per 1%
                 percent of the limit used at that reading

The window start is `resets_at` minus the window length, where the meter is 0%
by definition. No value is projected to 100% or to weeks without a reading.

Rules (the Worker enforces the same ones):
- pct_used must be at least 10 steps of the meter's resolution (1% for Codex,
  0.1% for Claude Code), so rounding moves the result by at most 10%.
- One point per tool, plan, window kind and week. A window belongs to the ISO
  week (Monday, UTC) in which it starts. The reading with the highest percent wins.
- Only the fields in POINT_KEYS are sent. No timestamps finer than a week.
"""

import re
from collections import Counter
from datetime import datetime, timedelta, timezone

WINDOW_SECONDS = {"5h": 5 * 3600, "weekly": 7 * 86400}
MIN_STEPS = 10
CLASSES = ("input", "cache_write", "cache_read", "output")
PLANS = {
    "claude-code": ("pro", "max_5x", "max_20x", "ultra", "team", "enterprise", "other"),
    "codex": ("free", "go", "plus", "pro", "business", "enterprise", "edu", "other"),
}
OTHER_USE = ("yes", "no", "unsure")
POINT_KEYS = {"tool", "plan", "plan_source", "window", "week", "pct_used", "pct_resolution",
              "other_use", "calls", "tokens"}
MAX_MODELS = 12
_MODEL_RE = re.compile(r"^(claude|gpt|o[0-9]|codex)[a-z0-9.\-]{0,60}$")
_WEEK_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
CODEX_PLAN_MAP = {"free": "free", "go": "go", "plus": "plus", "pro": "pro", "team": "business",
                  "business": "business", "enterprise": "enterprise", "edu": "edu"}


def clean_model(name):
    """Keep public model ids; anything else (custom or gateway names) becomes 'other'."""
    n = (name or "").strip().lower()
    return n if _MODEL_RE.match(n) else "other"


def week_of(ts):
    """Monday (UTC) of the ISO week containing ts."""
    d = datetime.fromtimestamp(ts, timezone.utc).date()
    return (d - timedelta(days=d.weekday())).isoformat()


def _add(acc, model, usage):
    t = acc.setdefault(clean_model(model), dict.fromkeys(CLASSES, 0))
    for c in CLASSES:
        t[c] += int(usage.get(c) or 0)


def totals(tokens):
    """(all, all except cache reads, output) summed over models."""
    a = sum(sum(v.values()) for v in tokens.values())
    cr = sum(v["cache_read"] for v in tokens.values())
    out = sum(v["output"] for v in tokens.values())
    return a, a - cr, out


def _cap_models(tokens):
    """At most MAX_MODELS keys; the smallest are merged into 'other'."""
    if len(tokens) <= MAX_MODELS:
        return tokens
    ranked = sorted(tokens.items(), key=lambda kv: -sum(kv[1].values()))
    keep = dict(ranked[: MAX_MODELS - 1])
    rest = keep.setdefault("other", dict.fromkeys(CLASSES, 0))
    for name, v in ranked[MAX_MODELS - 1:]:
        if name == "other":
            continue
        for c in CLASSES:
            rest[c] += v[c]
    return keep


def claude_points(snapshots, calls, plan, other_use):
    """snapshots: see claude_usage; calls: [(ts, model, usage)]. Returns (points, notes)."""
    best = {}
    for s in snapshots:
        for kind, w in s["windows"].items():
            if kind not in WINDOW_SECONDS:
                continue
            start = w["resets_at"] - WINDOW_SECONDS[kind]
            if not start <= s["fetched_at"] <= w["resets_at"]:
                continue
            key = (kind, week_of(start))
            cand = (w["pct"], s["fetched_at"], w)
            if key not in best or cand[:2] > best[key][:2]:
                best[key] = cand
    points, notes = [], []
    for (kind, week), (pct, fetched, w) in sorted(best.items()):
        label = f"claude-code {kind} week {week}"
        if pct < MIN_STEPS * w["resolution"]:
            notes.append(f"skip {label}: {pct}% used is under {MIN_STEPS * w['resolution']:g}%")
            continue
        start = w["resets_at"] - WINDOW_SECONDS[kind]
        tokens, n = {}, 0
        for ts, model, usage in calls:
            if start <= ts <= fetched:
                _add(tokens, model, usage)
                n += 1
        if not n:
            notes.append(f"skip {label}: no Claude Code requests logged in that window")
            continue
        points.append({"tool": "claude-code", "plan": plan, "plan_source": "declared", "window": kind,
                       "week": week, "pct_used": round(pct, 1), "pct_resolution": w["resolution"],
                       "other_use": other_use, "calls": n, "tokens": _cap_models(tokens)})
    return points, notes


def codex_points(events, declared_plan, other_use):
    """events: codex_logs.Event iterable. Returns (points, notes)."""
    wins = {}
    for e in events:
        for kind, pct, resets in e.windows:
            key = (kind, round(resets / 60))
            w = wins.setdefault(key, {"kind": kind, "resets_at": resets, "pct": 0.0, "tokens": {},
                                      "calls": 0, "plans": Counter()})
            w["pct"] = max(w["pct"], pct)
            if e.plan_type:
                w["plans"][e.plan_type] += 1
            if e.usage:
                _add(w["tokens"], e.model, e.usage)
                w["calls"] += 1
    best = {}
    for w in wins.values():
        key = (w["kind"], week_of(w["resets_at"] - WINDOW_SECONDS[w["kind"]]))
        if key not in best or w["pct"] > best[key]["pct"]:
            best[key] = w
    points, notes = [], []
    for (kind, week), w in sorted(best.items()):
        label = f"codex {kind} week {week}"
        if w["pct"] < MIN_STEPS * 1.0:
            notes.append(f"skip {label}: {w['pct']:g}% used is under {MIN_STEPS}%")
            continue
        if not w["calls"]:
            notes.append(f"skip {label}: no token records in that window")
            continue
        if w["plans"]:
            plan, source = CODEX_PLAN_MAP.get(w["plans"].most_common(1)[0][0], "other"), "log"
        elif declared_plan:
            plan, source = declared_plan, "declared"
        else:
            notes.append(f"skip {label}: plan unknown (run init with --codex-plan)")
            continue
        points.append({"tool": "codex", "plan": plan, "plan_source": source, "window": kind,
                       "week": week, "pct_used": round(w["pct"], 1), "pct_resolution": 1.0,
                       "other_use": other_use, "calls": w["calls"], "tokens": _cap_models(w["tokens"])})
    return points, notes


def validate_point(p):
    """Return a list of problems; empty means valid. Mirrors worker/src/validate.js."""
    errs = []
    if not isinstance(p, dict):
        return ["not an object"]
    extra = set(p) - POINT_KEYS
    if extra:
        errs.append(f"unknown fields {sorted(extra)}")
    if p.get("tool") not in PLANS:
        errs.append("tool")
        return errs
    if p.get("plan") not in PLANS[p["tool"]]:
        errs.append("plan")
    if p.get("plan_source") not in ("log", "declared"):
        errs.append("plan_source")
    if p.get("window") not in WINDOW_SECONDS:
        errs.append("window")
    wk = p.get("week")
    try:
        if not (isinstance(wk, str) and _WEEK_RE.match(wk) and datetime.fromisoformat(wk).weekday() == 0):
            errs.append("week")
    except ValueError:
        errs.append("week")
    res = p.get("pct_resolution")
    if res not in (0.1, 1.0):
        errs.append("pct_resolution")
    pct = p.get("pct_used")
    if not isinstance(pct, (int, float)) or isinstance(pct, bool) or not 0 < pct <= 100:
        errs.append("pct_used")
    elif res in (0.1, 1.0) and pct < MIN_STEPS * res - 1e-9:
        errs.append("pct_used below 10 meter steps")
    if p.get("other_use") not in OTHER_USE:
        errs.append("other_use")
    calls = p.get("calls")
    if not isinstance(calls, int) or isinstance(calls, bool) or not 1 <= calls <= 10_000_000:
        errs.append("calls")
    tok = p.get("tokens")
    if not isinstance(tok, dict) or not 1 <= len(tok) <= MAX_MODELS:
        errs.append("tokens")
    else:
        for name, v in tok.items():
            if not (name == "other" or _MODEL_RE.match(name)):
                errs.append(f"model name {name!r}")
            if not isinstance(v, dict) or set(v) != set(CLASSES) or not all(
                    isinstance(v[c], int) and not isinstance(v[c], bool) and 0 <= v[c] <= 50_000_000_000 for c in CLASSES):
                errs.append(f"token counts for {name!r}")
        if not errs and totals(tok)[0] <= 0:
            errs.append("zero tokens")
    return errs
