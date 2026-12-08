"""Per-request token usage from Claude Code transcripts.

Reused from tokwrap (https://github.com/techwithtk/tokwrap, MIT, same author):
`find_sessions` and `_ts` are copied unchanged from tokwrap/analyze.py, and
`iter_calls` keeps tokwrap's request rules from `analyze.parse`:

- Claude Code logs one API request once per content block, with the same usage
  each time, so each requestId (or message id) is counted once.
- Resumed sessions copy their history into a new file, so the "seen" set is
  shared across files.
- "<synthetic>" messages are not API calls and are skipped.

Only timestamps, model ids and the four usage numbers are read. Prompts, replies,
tool output and file paths are never read into memory beyond the JSON parse.
"""

import calendar
import json
import os
import time
from pathlib import Path


def _ts(v):
    try:
        return calendar.timegm(time.strptime(v[:19], "%Y-%m-%dT%H:%M:%S"))
    except (ValueError, TypeError):
        return 0.0


def find_sessions(root=None, days=30, project=None):
    """Yield (path, project, is_subagent) for session files changed in the last `days`."""
    root = Path(root or os.environ.get("CLAUDE_CONFIG_DIR", Path.home() / ".claude")) / "projects"
    if not root.is_dir():
        return
    cutoff = time.time() - days * 86400 if days else 0
    for proj in sorted(root.iterdir()):
        if not proj.is_dir() or (project and project.lower() not in proj.name.lower()):
            continue
        for f in proj.rglob("*.jsonl"):
            try:
                if f.stat().st_mtime < cutoff:
                    continue
            except OSError:
                continue
            yield f, proj.name, "subagents" in f.parts


def iter_calls(since, until=None, root=None):
    """Yield (unix_ts, model, usage) for every Claude Code API request in [since, until].

    usage = {"input", "cache_write", "cache_read", "output"} token counts.
    """
    days = max(1, int((time.time() - since) // 86400) + 1)
    seen = set()
    for path, _project, _sub in find_sessions(root, days=days):
        try:
            f = open(path, encoding="utf-8", errors="replace")
        except OSError:
            continue
        with f:
            for line in f:
                if '"assistant"' not in line or '"usage"' not in line:
                    continue
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if r.get("type") != "assistant":
                    continue
                m = r.get("message")
                if not isinstance(m, dict):
                    continue
                rid = r.get("requestId") or m.get("id")
                u = m.get("usage")
                if not rid or rid in seen or not isinstance(u, dict) or m.get("model") == "<synthetic>":
                    continue
                seen.add(rid)
                ts = _ts(r.get("timestamp"))
                if ts < since or (until is not None and ts > until):
                    continue
                yield ts, m.get("model") or "", {
                    "input": int(u.get("input_tokens") or 0),
                    "cache_write": int(u.get("cache_creation_input_tokens") or 0),
                    "cache_read": int(u.get("cache_read_input_tokens") or 0),
                    "output": int(u.get("output_tokens") or 0),
                }
