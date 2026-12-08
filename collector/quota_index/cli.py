"""quota-index: measure how many tokens 1% of your Claude Code or Codex plan limit buys.

Commands:
  init        create a random contributor id and declare your plans
  snap        ask Claude Code for a fresh /usage snapshot (runs `claude -p /usage`)
  preview     show your data points and the exact payload a submit would send
  submit      send the payload (asks first; nothing is sent without "yes")
  forget      delete everything this contributor id has submitted
  statusline  optional statusLine command that records Claude Code limit readings
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from . import __version__, claude_usage, codex_logs, points
from .claude_logs import iter_calls

HOME = Path(os.environ.get("QUOTA_INDEX_HOME", Path.home() / ".quota-index"))
CONFIG = HOME / "config.json"
SNAPSHOTS = HOME / "claude_snapshots.jsonl"
SENT = HOME / "sent.jsonl"
DEFAULT_ENDPOINT = "https://quota-index.virginai-shop.workers.dev"
LOOKBACK_DAYS = 35  # Claude Code keeps transcripts for 30 days by default


def _load_config():
    try:
        return json.loads(CONFIG.read_text())
    except (OSError, ValueError):
        return {}


def _save_config(cfg):
    HOME.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps(cfg, indent=2) + "\n")


def _stored_snapshots():
    out = []
    try:
        with open(SNAPSHOTS, encoding="utf-8") as f:
            for line in f:
                try:
                    out.append(json.loads(line))
                except ValueError:
                    pass
    except OSError:
        pass
    return out


def _store_snapshots(snaps):
    """Append snapshots not stored yet (keyed by fetch time). Returns how many were new."""
    have = {round(s["fetched_at"]) for s in _stored_snapshots()}
    new = [s for s in snaps if round(s["fetched_at"]) not in have]
    if new:
        HOME.mkdir(parents=True, exist_ok=True)
        with open(SNAPSHOTS, "a", encoding="utf-8") as f:
            for s in new:
                f.write(json.dumps(s) + "\n")
    return len(new)


def _ask(prompt, choices, default):
    if not sys.stdin.isatty():
        return default
    hint = "/".join(c.upper() if c == default else c for c in choices)
    while True:
        a = input(f"{prompt} [{hint}]: ").strip().lower() or default
        if a in choices:
            return a


def cmd_init(a):
    cfg = _load_config()
    cfg.setdefault("contributor", str(uuid.uuid4()))
    cfg["endpoint"] = a.endpoint or cfg.get("endpoint") or DEFAULT_ENDPOINT
    hint = claude_usage.plan_hint()
    claude_plan = a.claude_plan or _ask(
        f"Claude Code plan (from your Claude Code settings: {hint or 'unknown'})",
        points.PLANS["claude-code"], hint or "pro")
    codex_plan = a.codex_plan or _ask(
        "Codex plan, used only when a session file does not name it", points.PLANS["codex"], "plus")
    other = a.other_use or _ask(
        "In the windows you submit, did you also use the same plan elsewhere "
        "(claude.ai or ChatGPT chat, another computer, cloud tasks)?", points.OTHER_USE, "unsure")
    cfg["claude"] = {"plan": claude_plan, "other_use": other}
    cfg["codex"] = {"plan": codex_plan, "other_use": other}
    _save_config(cfg)
    print(f"Saved {CONFIG}")
    print(f"  Claude Code plan: {claude_plan}   Codex plan (fallback): {codex_plan}   other use: {other}")
    print(f"  Endpoint: {cfg['endpoint']}")
    print("  Your contributor id is random. It is not derived from any account.")
    return 0


def cmd_snap(a):
    HOME.mkdir(parents=True, exist_ok=True)
    ok, err = claude_usage.refresh(HOME)
    if not ok:
        print(f"Could not refresh Claude Code usage: {err}", file=sys.stderr)
    n = _store_snapshots(claude_usage.cached_snapshots())
    snaps = sorted(_stored_snapshots(), key=lambda s: s["fetched_at"])
    if snaps:
        s = snaps[-1]
        when = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(s["fetched_at"]))
        parts = [f"{k} {w['pct']:g}%" for k, w in sorted(s["windows"].items())]
        print(f"Latest Claude Code reading ({when}): " + ", ".join(parts))
    print(f"{n} new snapshot(s) stored; {len(snaps)} in total at {SNAPSHOTS}")
    return 0 if ok else 1


def build_payload(cfg, verbose=True):
    snaps = _stored_snapshots()
    _store_snapshots(claude_usage.cached_snapshots())
    snaps = _stored_snapshots()
    accounts = {s.get("account") for s in snaps if s.get("account")}
    notes = []
    if len(accounts) > 1:
        notes.append("warning: Claude Code snapshots come from more than one account on this machine")
    pts = []
    c = cfg.get("claude") or {}
    if snaps and c.get("plan"):
        since = max(time.time() - LOOKBACK_DAYS * 86400,
                    min(w["resets_at"] - points.WINDOW_SECONDS[k] for s in snaps for k, w in s["windows"].items()))
        calls = list(iter_calls(since))
        p, n = points.claude_points(snaps, calls, c["plan"], c.get("other_use", "unsure"))
        pts += p
        notes += n
    elif not snaps:
        notes.append("no Claude Code snapshot yet: run `quota-index snap`")
    x = cfg.get("codex") or {}
    p, n = points.codex_points(codex_logs.read_events(), x.get("plan"), x.get("other_use", "unsure"))
    pts += p
    notes += n
    pts.sort(key=lambda q: (q["tool"], q["window"], q["week"]))
    pts = pts[-60:]
    for q in pts:
        errs = points.validate_point(q)
        if errs:
            raise SystemExit(f"internal error, invalid point {q['tool']} {q['week']}: {errs}")
    payload = {"schema": 1, "client": f"quota-index/{__version__}", "contributor": cfg["contributor"], "points": pts}
    return payload, notes


def _table(pts):
    rows = [("tool", "plan", "window", "week of", "% used", "requests", "all tokens", "all tokens per 1%")]
    for q in pts:
        a, _, _ = points.totals(q["tokens"])
        rows.append((q["tool"], q["plan"], q["window"], q["week"], f"{q['pct_used']:g}", f"{q['calls']:,}",
                     f"{a:,}", f"{round(a / q['pct_used']):,}"))
    w = [max(len(r[i]) for r in rows) for i in range(len(rows[0]))]
    return "\n".join("  ".join(r[i].rjust(w[i]) if i > 3 else r[i].ljust(w[i]) for i in range(len(r))) for r in rows)


def _need_init(cfg):
    if not cfg.get("contributor"):
        print("Run `quota-index init` first.", file=sys.stderr)
        return True
    return False


def cmd_preview(a):
    cfg = _load_config()
    if _need_init(cfg):
        return 2
    payload, notes = build_payload(cfg)
    if a.json:
        print(json.dumps(payload, indent=2))
        return 0
    print(_table(payload["points"]) if payload["points"] else "No data points yet.")
    for n in notes:
        print("  " + n)
    print("\nExact payload `submit` would send:\n")
    print(json.dumps(payload, indent=2))
    return 0


def _post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json",
                                          "User-Agent": f"quota-index/{__version__}"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}


def cmd_submit(a):
    cfg = _load_config()
    if _need_init(cfg):
        return 2
    endpoint = (a.endpoint or cfg.get("endpoint") or DEFAULT_ENDPOINT).rstrip("/")
    payload, notes = build_payload(cfg)
    if not payload["points"]:
        print("No data points to send.")
        for n in notes:
            print("  " + n)
        return 1
    print(json.dumps(payload, indent=2))
    print()
    print(_table(payload["points"]))
    if not (a.yes and cfg.get("confirmed_once")):
        print(f"\nThis is everything that will be sent to {endpoint}. Nothing else leaves this machine.")
        try:
            ans = input("Send it? Type yes: ").strip().lower()
        except EOFError:
            ans = ""
        if ans != "yes":
            print("Not sent.")
            return 1
    status, body = _post(endpoint + "/api/submit", payload)
    print(f"HTTP {status}: {json.dumps(body)}")
    if status == 200:
        cfg["confirmed_once"] = True
        _save_config(cfg)
        HOME.mkdir(parents=True, exist_ok=True)
        with open(SENT, "a", encoding="utf-8") as f:
            f.write(json.dumps({"sent_at": int(time.time()), "endpoint": endpoint, "payload": payload}) + "\n")
    return 0 if status == 200 else 1


def cmd_forget(a):
    cfg = _load_config()
    if _need_init(cfg):
        return 2
    endpoint = (a.endpoint or cfg.get("endpoint") or DEFAULT_ENDPOINT).rstrip("/")
    status, body = _post(endpoint + "/api/forget", {"contributor": cfg["contributor"]})
    print(f"HTTP {status}: {json.dumps(body)}")
    if status == 200 and a.new_id:
        cfg["contributor"] = str(uuid.uuid4())
        cfg["confirmed_once"] = False
        _save_config(cfg)
        print("New contributor id created.")
    return 0 if status == 200 else 1


def cmd_statusline(a):
    """Read Claude Code's statusLine JSON on stdin, store a reading when it changed, print one line."""
    try:
        data = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        data = {}
    snap = claude_usage.from_statusline(data)
    if not snap:
        print("quota-index: no limit data")
        return 0
    HOME.mkdir(parents=True, exist_ok=True)
    state_file = HOME / "statusline_last.json"
    key = {k: [w["pct"], w["resets_at"]] for k, w in snap["windows"].items()}
    try:
        last = json.loads(state_file.read_text())
    except (OSError, ValueError):
        last = None
    if key != last:
        _store_snapshots([snap])
        state_file.write_text(json.dumps(key))
    names = {"5h": "5h", "weekly": "week"}
    print(" · ".join(f"{names[k]} {w['pct']:g}%" for k, w in sorted(snap["windows"].items())))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(prog="quota-index", description=__doc__.split("\n")[0])
    ap.add_argument("--version", action="version", version=__version__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("init", help="create a contributor id and declare your plans")
    s.add_argument("--claude-plan", choices=points.PLANS["claude-code"])
    s.add_argument("--codex-plan", choices=points.PLANS["codex"])
    s.add_argument("--other-use", choices=points.OTHER_USE)
    s.add_argument("--endpoint")
    s.set_defaults(fn=cmd_init)
    s = sub.add_parser("snap", help="store a fresh Claude Code /usage reading")
    s.set_defaults(fn=cmd_snap)
    s = sub.add_parser("preview", help="show data points and the exact payload")
    s.add_argument("--json", action="store_true", help="print only the payload")
    s.set_defaults(fn=cmd_preview)
    s = sub.add_parser("submit", help="send the payload after you confirm it")
    s.add_argument("--endpoint")
    s.add_argument("--yes", action="store_true", help="skip the prompt (only after one confirmed submit)")
    s.set_defaults(fn=cmd_submit)
    s = sub.add_parser("forget", help="delete everything this contributor id submitted")
    s.add_argument("--endpoint")
    s.add_argument("--new-id", action="store_true", help="also start a new contributor id")
    s.set_defaults(fn=cmd_forget)
    s = sub.add_parser("statusline", help="statusLine command that records limit readings")
    s.set_defaults(fn=cmd_statusline)
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())
