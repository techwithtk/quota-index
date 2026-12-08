"""Limit readings and token usage from Codex CLI session files.

Codex writes ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (zstd-compressed as
.jsonl.zst in recent versions). Every model response adds an `event_msg` record
of payload type `token_count` that carries both:

- info.last_token_usage: tokens of that response
- rate_limits.primary / .secondary: used_percent, window_minutes, resets_at

The model is not on that record; it is on the latest `turn_context` record.
Only those two record types are parsed.
"""

import calendar
import json
import os
import subprocess
import time
from collections import namedtuple
from pathlib import Path

Event = namedtuple("Event", "ts model usage windows plan_type")
KINDS = {300: "5h", 10080: "weekly"}


def _iso(v):
    try:
        return calendar.timegm(time.strptime(v[:19], "%Y-%m-%dT%H:%M:%S"))
    except (ValueError, TypeError):
        return 0.0


def _lines(path):
    if path.name.endswith(".zst"):
        try:
            from compression import zstd  # Python 3.14+
        except ImportError:
            zstd = None
        if zstd is not None:
            with zstd.open(path, "rt", encoding="utf-8", errors="replace") as f:
                yield from f
            return
        try:
            out = subprocess.run(["zstd", "-dc", str(path)], capture_output=True, check=False).stdout
        except FileNotFoundError:
            return  # no decompressor; skip compressed files
        yield from out.decode("utf-8", "replace").splitlines()
        return
    with open(path, encoding="utf-8", errors="replace") as f:
        yield from f


def find_rollouts(root=None, since=0.0):
    root = Path(root or os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    for sub in ("sessions", "archived_sessions"):
        d = root / sub
        if not d.is_dir():
            continue
        for f in sorted(d.rglob("rollout-*.jsonl*")):
            try:
                if f.stat().st_mtime >= since:
                    yield f
            except OSError:
                continue


def _usage(last):
    inp = int(last.get("input_tokens") or 0)
    cached = int(last.get("cached_input_tokens") or 0)
    written = int(last.get("cache_write_input_tokens") or 0)
    return {
        "input": max(0, inp - cached - written),  # OpenAI counts cached tokens inside input_tokens
        "cache_write": written,
        "cache_read": cached,
        "output": int(last.get("output_tokens") or 0),  # includes reasoning tokens
    }


def read_events(root=None, since=0.0):
    """Yield Event for every token_count record.

    usage is None when the record repeats a response already counted: the same
    running total as the record before it in the file, or the same record copied
    into another file by a resume or fork.
    """
    seen = set()
    for path in find_rollouts(root, since):
        model, prev_total = "", None
        for line in _lines(path):
            if '"token_count"' not in line and '"turn_context"' not in line:
                continue
            try:
                r = json.loads(line)
            except ValueError:
                continue
            p = r.get("payload")
            if not isinstance(p, dict):
                continue
            if r.get("type") == "turn_context":
                model = p.get("model") or model
                continue
            if p.get("type") != "token_count":
                continue
            info = p.get("info") or {}
            total, last = info.get("total_token_usage"), info.get("last_token_usage")
            usage = None
            if isinstance(last, dict) and isinstance(total, dict) and total != prev_total:
                key = (r.get("timestamp"), json.dumps(total, sort_keys=True))
                if key not in seen:
                    seen.add(key)
                    usage = _usage(last)
            if isinstance(total, dict):
                prev_total = total
            rl = p.get("rate_limits") or {}
            windows = []
            for k in ("primary", "secondary"):
                w = rl.get(k)
                if not isinstance(w, dict):
                    continue
                try:
                    kind = KINDS.get(int(w.get("window_minutes") or 0))
                    pct, resets = float(w["used_percent"]), int(w["resets_at"])
                except (KeyError, TypeError, ValueError):
                    continue
                if kind:
                    windows.append((kind, pct, resets))
            yield Event(_iso(r.get("timestamp")), model, usage, windows, rl.get("plan_type"))
