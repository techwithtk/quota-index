"""Tests use small synthetic fixtures only. They never touch real logs."""

import json
import os
import tempfile
import time
import unittest
from pathlib import Path

from quota_index import claude_logs, codex_logs, points

DAY = 86400


def usage(i=10, cw=0, cr=0, o=5):
    return {"input": i, "cache_write": cw, "cache_read": cr, "output": o}


class ClaudePoints(unittest.TestCase):
    def test_tokens_from_window_start_to_reading(self):
        resets = 1_800_000_000.0
        start = resets - 7 * DAY
        snap = {"fetched_at": start + 2 * DAY, "windows": {"weekly": {"pct": 20.0, "resolution": 0.1, "resets_at": resets}}}
        calls = [(start - 10, "claude-x", usage(1000)),       # before window: excluded
                 (start + 10, "claude-x", usage(100, 0, 0, 0)),
                 (start + DAY, "Claude-Y", usage(0, 0, 300, 0)),
                 (start + 3 * DAY, "claude-x", usage(999))]   # after reading: excluded
        pts, notes = points.claude_points([snap], calls, "max_5x", "no")
        self.assertEqual(len(pts), 1, notes)
        p = pts[0]
        self.assertEqual(p["calls"], 2)
        self.assertEqual(points.totals(p["tokens"]), (400, 100, 0))
        self.assertEqual(p["week"], points.week_of(start))
        self.assertEqual(set(p["tokens"]), {"claude-x", "claude-y"})
        self.assertEqual(points.validate_point(p), [])

    def test_small_percent_is_skipped(self):
        resets = 1_800_000_000.0
        snap = {"fetched_at": resets - DAY, "windows": {"weekly": {"pct": 0.9, "resolution": 0.1, "resets_at": resets}}}
        pts, notes = points.claude_points([snap], [(resets - DAY - 5, "claude-x", usage())], "pro", "no")
        self.assertEqual(pts, [])
        self.assertIn("under 1%", notes[0])

    def test_highest_reading_per_week_wins(self):
        resets = 1_800_000_000.0
        a = {"fetched_at": resets - 3 * DAY, "windows": {"weekly": {"pct": 10.0, "resolution": 0.1, "resets_at": resets}}}
        b = {"fetched_at": resets - 1 * DAY, "windows": {"weekly": {"pct": 30.0, "resolution": 0.1, "resets_at": resets}}}
        pts, _ = points.claude_points([a, b], [(resets - 5 * DAY, "claude-x", usage())], "pro", "no")
        self.assertEqual(pts[0]["pct_used"], 30.0)


class CodexPoints(unittest.TestCase):
    def ev(self, ts, pct_w, resets_w, u=True, model="gpt-5", plan="plus"):
        return codex_logs.Event(ts, model, usage(100, 0, 50, 10) if u else None,
                                [("5h", 1.0, resets_w - 3600), ("weekly", pct_w, resets_w)], plan)

    def test_window_keyed_by_reset_time(self):
        r1, r2 = 1_800_000_000, 1_800_000_000 + 2 * DAY   # two accounts, overlapping weeks
        evs = [self.ev(1, 5.0, r1), self.ev(2, 12.0, r1 + 1), self.ev(3, 11.0, r1, u=False), self.ev(4, 40.0, r2)]
        pts, notes = points.codex_points(evs, None, "unsure")
        weekly = [p for p in pts if p["window"] == "weekly"]
        by_pct = {p["pct_used"]: p for p in weekly}
        if points.week_of(r1 - 7 * DAY) == points.week_of(r2 - 7 * DAY):
            self.assertEqual(list(by_pct), [40.0])
        else:
            self.assertEqual(by_pct[12.0]["calls"], 2)
        for p in pts:
            self.assertEqual(p["plan"], "plus")
            self.assertEqual(p["plan_source"], "log")
            self.assertEqual(points.validate_point(p), [])

    def test_declared_plan_when_log_has_none(self):
        r = 1_800_000_000
        pts, _ = points.codex_points([self.ev(1, 15.0, r, plan=None)], "pro", "no")
        self.assertEqual((pts[0]["plan"], pts[0]["plan_source"]), ("pro", "declared"))


class Validation(unittest.TestCase):
    def good(self):
        return {"tool": "codex", "plan": "plus", "plan_source": "log", "window": "weekly", "week": "2026-11-02",
                "pct_used": 12.0, "pct_resolution": 1.0, "other_use": "no", "calls": 3,
                "tokens": {"gpt-5": {"input": 1, "cache_write": 0, "cache_read": 2, "output": 3}}}

    def test_good(self):
        self.assertEqual(points.validate_point(self.good()), [])

    def test_rejects(self):
        for key, val in (("week", "2026-11-03"), ("pct_used", 9.0), ("plan", "max_5x"), ("calls", 0),
                         ("tokens", {"/Users/me/secret": {"input": 1, "cache_write": 0, "cache_read": 0, "output": 0}})):
            p = self.good()
            p[key] = val
            self.assertTrue(points.validate_point(p), key)
        p = self.good()
        p["cwd"] = "/Users/me"
        self.assertTrue(points.validate_point(p))

    def test_model_names_are_cleaned(self):
        self.assertEqual(points.clean_model("my-company/gateway-model"), "other")
        self.assertEqual(points.clean_model("claude-opus-5-5"), "claude-opus-5-5")


class Readers(unittest.TestCase):
    def test_claude_requests_counted_once_across_files(self):
        with tempfile.TemporaryDirectory() as d:
            proj = Path(d) / "projects" / "-Users-me-proj"
            proj.mkdir(parents=True)
            rec = {"type": "assistant", "requestId": "req_1", "timestamp": "2026-12-08T10:00:00.000Z",
                   "message": {"model": "claude-x", "content": [{"type": "text", "text": "secret prompt text"}],
                               "usage": {"input_tokens": 3, "cache_creation_input_tokens": 4,
                                         "cache_read_input_tokens": 5, "output_tokens": 6}}}
            for name in ("a.jsonl", "b.jsonl"):
                (proj / name).write_text(json.dumps(rec) + "\n" + json.dumps(rec) + "\n")
            calls = list(claude_logs.iter_calls(0, root=d))
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][2], {"input": 3, "cache_write": 4, "cache_read": 5, "output": 6})

    def test_codex_repeats_and_forks_not_double_counted(self):
        with tempfile.TemporaryDirectory() as d:
            day = Path(d) / "sessions" / "2026" / "11" / "02"
            day.mkdir(parents=True)
            tc = lambda ts, total, last: json.dumps({"timestamp": ts, "type": "event_msg", "payload": {
                "type": "token_count",
                "info": {"total_token_usage": {"input_tokens": total, "output_tokens": 1},
                         "last_token_usage": {"input_tokens": last, "cached_input_tokens": 1, "output_tokens": 1}},
                "rate_limits": {"plan_type": "plus", "primary": {"used_percent": 3.0, "window_minutes": 300, "resets_at": 1793666284},
                                "secondary": {"used_percent": 12.0, "window_minutes": 10080, "resets_at": 1793902718}}}})
            ctx = json.dumps({"timestamp": "2026-11-02T19:38:00Z", "type": "turn_context", "payload": {"model": "gpt-6"}})
            lines = [ctx, tc("2026-11-02T19:38:09Z", 10, 10), tc("2026-11-02T19:38:10Z", 10, 10), tc("2026-11-02T19:39:00Z", 30, 20)]
            (day / "rollout-a.jsonl").write_text("\n".join(lines) + "\n")
            (day / "rollout-fork.jsonl").write_text("\n".join(lines) + "\n")
            evs = list(codex_logs.read_events(root=d))
            counted = [e for e in evs if e.usage]
            self.assertEqual(len(counted), 2)
            self.assertEqual(counted[0].usage, {"input": 9, "cache_write": 0, "cache_read": 1, "output": 1})
            self.assertEqual(counted[0].model, "gpt-6")
            self.assertEqual(counted[0].windows[1], ("weekly", 12.0, 1793902718))


if __name__ == "__main__":
    unittest.main()
