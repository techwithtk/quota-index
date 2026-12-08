"""Claude Code plan-limit snapshots.

Claude Code does not log limit percentages. It exposes them in three places:

1. `claude -p "/usage"`: a built-in command that runs no model turn, prints the
   limits and stores them in ~/.claude.json under `cachedUsageUtilization`
   (0.1% resolution, field `utilization_precise`).
2. Claude Code's 5 rotating backups of ~/.claude.json (rewritten every few
   minutes) sometimes still hold an earlier snapshot. Not a reliable history:
   the collector stores every reading it sees in its own file.
3. The JSON piped to a statusLine command (`rate_limits`, 0.1% resolution).

A snapshot is {"fetched_at", "source", "account", "windows": {kind: {"pct",
"resolution", "resets_at"}}}. "account" is a 12-character hash of the account
id, kept only on this machine to warn when two accounts are mixed. It is never
part of a submission.
"""

import calendar
import glob
import hashlib
import json
import os
import shutil
import subprocess
import time
from pathlib import Path

KEYS = (("5h", "five_hour"), ("weekly", "seven_day"))


def _claude_dir():
    return Path(os.environ.get("CLAUDE_CONFIG_DIR", Path.home() / ".claude"))


def _claude_json():
    if os.environ.get("CLAUDE_CONFIG_DIR"):
        return Path(os.environ["CLAUDE_CONFIG_DIR"]) / ".claude.json"
    return Path.home() / ".claude.json"


def _iso(v):
    """ISO 8601 with offset (as the usage API returns it) -> Unix seconds."""
    try:
        return float(calendar.timegm(time.strptime(v[:19], "%Y-%m-%dT%H:%M:%S")))
    except (ValueError, TypeError):
        return None


def _account_hash(uuid):
    return hashlib.sha256((uuid or "").encode()).hexdigest()[:12] if uuid else ""


def _from_config(path):
    try:
        with open(path, encoding="utf-8") as f:
            c = json.load(f).get("cachedUsageUtilization")
    except (OSError, ValueError, AttributeError):
        return None
    if not isinstance(c, dict) or not c.get("fetchedAtMs"):
        return None
    u = c.get("utilization") or {}
    windows = {}
    for kind, key in KEYS:
        w = u.get(key)
        if not isinstance(w, dict) or w.get("resets_at") is None:
            continue
        precise = w.get("utilization_precise")
        pct, res = (precise, 0.1) if precise is not None else (w.get("utilization"), 1.0)
        resets = _iso(w["resets_at"])
        if pct is None or resets is None:
            continue
        windows[kind] = {"pct": float(pct), "resolution": res, "resets_at": resets}
    if not windows:
        return None
    return {"fetched_at": c["fetchedAtMs"] / 1000.0, "source": "usage",
            "account": _account_hash(c.get("accountUuid")), "windows": windows}


def cached_snapshots():
    """Every distinct snapshot in ~/.claude.json and its backups."""
    paths = [_claude_json()] + sorted(glob.glob(str(_claude_dir() / "backups" / ".claude.json.backup.*")))
    out = {}
    for p in paths:
        s = _from_config(p)
        if s:
            out[round(s["fetched_at"])] = s
    return list(out.values())


def refresh(workdir):
    """Run Claude Code's own /usage command so it stores a fresh snapshot. True on success."""
    exe = shutil.which("claude")
    if not exe:
        return False, "claude is not on PATH"
    try:
        r = subprocess.run([exe, "-p", "/usage"], cwd=workdir, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as e:
        return False, str(e)
    if r.returncode != 0:
        return False, (r.stderr or r.stdout).strip()[:300]
    return True, ""


def from_statusline(data, now=None):
    """Snapshot from the JSON Claude Code pipes to a statusLine command, or None."""
    rl = (data or {}).get("rate_limits") or {}
    windows = {}
    for kind, key in KEYS:
        w = rl.get(key)
        if isinstance(w, dict) and w.get("used_percentage") is not None and w.get("resets_at") is not None:
            windows[kind] = {"pct": float(w["used_percentage"]), "resolution": 0.1, "resets_at": float(w["resets_at"])}
    if not windows:
        return None
    return {"fetched_at": now or time.time(), "source": "statusline", "account": "", "windows": windows}


def plan_hint():
    """Suggest a plan from the rate-limit tier Claude Code stores locally. The user confirms it."""
    try:
        with open(_claude_json(), encoding="utf-8") as f:
            tier = ((json.load(f).get("oauthAccount") or {}).get("organizationRateLimitTier") or "").lower()
    except (OSError, ValueError, AttributeError):
        return None
    for needle, plan in (("max_20x", "max_20x"), ("max_5x", "max_5x"), ("ultra", "ultra"), ("pro", "pro"),
                         ("team", "team"), ("enterprise", "enterprise")):
        if needle in tier:
            return plan
    return None
