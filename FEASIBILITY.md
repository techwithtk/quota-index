# Feasibility: can a local tool pair "percent of plan limit used" with "tokens used"?

**Answer: yes, for both tools.** Checked first-hand on this Mac on 2026-12-08 (Claude Code 2.1.337, Codex CLI 0.149.1). Codex already logs the percentage next to the tokens on every turn, with history back to March 2026. Claude Code does not log it, but it hands out an exact snapshot on demand, and the tokens for any time window can be summed from its transcripts.

## 1. Codex CLI: limit percentages are in the session files

1. **Where:** `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl.zst` (zstd-compressed JSONL; older versions wrote plain `.jsonl`).
2. **Record:** `type: "event_msg"`, `payload.type: "token_count"`. One per model response.
3. **Limit fields** (`payload.rate_limits`):
   - `primary.used_percent`, `primary.window_minutes` (300 = 5-hour), `primary.resets_at` (Unix seconds)
   - `secondary.used_percent`, `secondary.window_minutes` (10080 = weekly), `secondary.resets_at`
   - `plan_type` (for example `"plus"`), `limit_id` (`"codex"`), `credits`
4. **Token fields** (`payload.info`): `last_token_usage` and `total_token_usage`, each with `input_tokens` (includes cached), `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens` (includes reasoning), `reasoning_output_tokens`.
5. **Model:** not on the token event. It is on the latest `turn_context` record (`payload.model`) in the same file.
6. **Update rate:** every model response. **Resolution: whole percent.** All 3,621 window readings on this Mac were integers.
7. **Pairing:** exact. Each token event carries the window it was counted against. Key a window by its `resets_at`, sum `last_token_usage` of every event that names that window, and divide by the highest `used_percent` seen in it.
8. **History on this Mac:** 66 session files with `rate_limits`, March to November 2026, 24 distinct weekly windows, all `plan_type: "plus"`.
9. **Quirks found:**
   - The weekly window starts at first use after the last one ended, so weeks do not line up across users. Bucket each window by the ISO week it starts in.
   - Two windows can run at once when more than one account has used the same machine; a meter then appears to drop to 0% mid-week. Keying by `resets_at` keeps them apart.
   - `resets_at` jitters by about 1 second between events. Round to the minute.
10. **`/status`:** not run. It is an interactive screen, and `codex exec "/status"` would be sent to the model as a prompt. The session files hold the same numbers.

## 2. Claude Code: three surfaces, none of them a log

1. **Statusline input (live).** The JSON piped to a `statusLine` command has `rate_limits.five_hour.used_percentage`, `rate_limits.seven_day.used_percentage` and `.resets_at` (Unix seconds). Only for Pro/Max/Ultra subscribers, after the first API response. The binary builds it from the API response headers with `Math.round(utilization*1000)/10`, so **resolution is 0.1%**, refreshed after every API response. It is not written to disk. A statusline script would have to log it. This Mac has no `statusLine` set. Not verified: whether the desktop app's Code tab runs statusline commands at all.
2. **`cachedUsageUtilization` in `~/.claude.json` (snapshot).** Written when Claude Code fetches the `/usage` data. Fields: `fetchedAtMs`, `utilization.five_hour.utilization_precise`, `utilization.seven_day.utilization_precise`, `.resets_at` (ISO), plus a `limits[]` list with `kind` = `session`, `weekly_all` or `weekly_scoped` (a per-model weekly cap, here for Fable). **Resolution 0.1%.**
3. **`claude -p "/usage"` (on demand).** Prints the same numbers without starting a model turn and refreshes the snapshot above. Tested: it moved `fetchedAtMs` from 2026-12-07 09:31 UTC to 2026-12-08 16:59 UTC. This is the collector's Claude Code source.
4. **Transcripts do not log limits.** Scanned 124 transcript files from the last 2 days: no record type carries `rate_limits` or utilization.
5. **Tokens:** `~/.claude/projects/**/*.jsonl` (subagents included). Each `assistant` record has `timestamp`, `message.model` and `message.usage` (`input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`). A request is logged once per content block. All 3,110 repeated requests checked had identical usage, so counting each `requestId` once (what `tokwrap` already does) is exact.
6. **Pairing:** the weekly window is fixed for the account (both weeks seen reset Monday 18:00 UTC), so it starts at `resets_at` minus 7 days at 0%. Tokens from window start to `fetchedAtMs`, divided by `utilization_precise`, gives tokens per 1%.
7. **The snapshot is overwritten, and backups do not keep it.** `~/.claude.json` holds only the latest reading, and Claude Code keeps 5 backups that it rewrites every few minutes. The Dec 7 reading below rotated out of the backups within minutes of the first `/usage` call today; it survives only because the collector's first run had stored it. So the collector must store every reading itself, and Claude Code history starts on the day a user installs it.
8. **Snapshots on the test Mac:** three, across two weekly windows, each with `utilization_precise` at 0.1%. The plan tier is stored in `~/.claude.json` as `oauthAccount.organizationRateLimitTier` (for example `default_claude_max_5x`).

## 3. What the numbers cannot tell you

1. **Other surfaces share the meter.** Claude's weekly limit also counts claude.ai chat, Cowork and other machines. Codex's counts the IDE extension, cloud tasks and, from December 2026, ChatGPT. Local logs see only this machine. So a data point is "tokens this machine logged per 1%", and it undercounts work if the person also used other surfaces. The collector asks each contributor to say whether this machine was their only use.
2. **Token mix matters.** Cache reads are most of the token count and are cheap. The page shows three measures (all tokens, all except cache reads, output only) and does not price them.
3. **Codex rounds to whole percent.** A window at 3% can be off by a third. The page prints the percent span next to every point.
4. **One account per machine is assumed for Claude Code.** Transcripts do not record the account. The collector warns if the account changes between snapshots (it compares a local hash and never sends it).

## 4. Terms of use (read 2026-12-08; my reading, not legal advice)

1. **Anthropic Consumer Terms** (effective Oct 8, 2025), section 3, ban: automated access "except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it", scraping or harvesting data from the Services, and reverse engineering. The Claude Code legal page adds that third parties may not collect, store or route Claude.ai credentials or session tokens, and that plan limits "assume ordinary, individual usage of Claude Code and the Agent SDK".
2. **OpenAI Terms of Use** (effective Jan 1, 2026) ban: automatically or programmatically extracting data or Output, circumventing rate limits, and reverse engineering.
3. **Neither forbids a person publishing their own usage figures.** Nothing in either document mentions it.
4. **How the collector stays inside them:**
   - It reads only files the official tools already wrote on the user's own disk.
   - For Claude Code it runs the official binary's built-in `/usage` command, and only when the user runs the collector. No scheduler is installed by default.
   - It never reads OAuth tokens or `auth.json`, and never calls a vendor endpoint itself.
   - It sends no prompts, outputs, file paths, project names, account ids or emails.
5. **Remaining risk:** a strict reading of "automated access" could cover a cron job that runs `claude -p "/usage"` every hour. Keep the default manual.
6. **Your duty once others submit:** you hold pseudonymous data from other people (a random contributor id per install). The page needs a short privacy note, and the CLI has a `forget` command that deletes a contributor's rows.

## 5. Verdict

1. Codex: feasible from history today, exact pairing, 1% resolution.
2. Claude Code: feasible going forward, 0.1% resolution, one snapshot per collector run. History is limited to readings the collector stored, which on this Mac starts 2026-12-07.
3. Build continues.
