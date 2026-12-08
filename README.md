# Quota Index

What does 1% of your Claude Code or Codex plan limit buy? Contributors measure it on their own machines and opt in to a public index. Every point on the chart shows how many contributors are behind it.

Live page: https://quota-index.virginai-shop.workers.dev

## Add your numbers

Python 3.9+, no dependencies. Codex session files need Python 3.14+ or the `zstd` command.

```bash
pipx install "git+https://github.com/techwithtk/quota-index#subdirectory=collector"
quota-index init
quota-index snap
quota-index submit
```

`submit` prints the exact payload and sends nothing until you type `yes`.

## Questions

The [live page](https://quota-index.virginai-shop.workers.dev/#faq) answers these with the latest readings, each with its n. As of December 8, 2026 there is one contributor, with readings for Claude Code Max 5x and Codex Plus only.

**How much Claude Code usage do you get with Pro?**
Claude Code's `/usage` screen shows percent used, not tokens. No Pro readings yet. Add yours to put Pro on the board.

**What is the Claude Code weekly limit? Does Claude Code have a token limit?**
It has a 5-hour limit and a weekly limit, both shown as percent used with a reset time. How many tokens fit is not shown; this index measures it as tokens per 1% of each limit, by plan and week.

**Were Claude Code limits reduced?**
The week-by-week chart is built to show it: if 1% of the same plan buys fewer tokens than before, its line drops. With few contributors, one person switching models or working differently moves the line just as much, so read a drop as a signal only in weeks with 5 or more contributors. No week has that yet.

**When do Claude Code and Codex limits reset?**
Claude Code's `/usage` prints when each of your limits resets. Codex writes the reset time of each window into its session logs on every turn. The collector counts tokens from the window start: the reset time minus 5 hours, or minus 7 days.

**How do Codex usage limits compare with Claude Code? Codex Plus vs Pro?**
Both show limits as percent used, so the index compares tokens per 1%. Tokens are not priced and the models differ, so read the numbers next to each plan's price, and compare a plan with itself across weeks first. No Codex Pro readings yet.

## Run your own copy

```bash
cd worker && npm install && npm run db:local && npm run dev
```

Open http://localhost:8799 and send to it with `quota-index submit --endpoint http://localhost:8799`. Without pipx: `cd collector && python3 -m quota_index <command>`.

## Parts

1. `collector/`: Python CLI, no dependencies. Reads Claude Code and Codex files that are already on your machine.
2. `worker/`: Cloudflare Worker + D1. `POST /api/submit`, `POST /api/forget`, `GET /api/index?window=weekly|5h`, and the static chart page.
3. `FEASIBILITY.md`: what each tool exposes, field by field, and what the Anthropic and OpenAI consumer terms say.

## How a point is measured

1. Limit reading. Codex writes `rate_limits` (percent used, window length, reset time) into its session files on every turn. Claude Code does not log it, so `quota-index snap` runs Claude Code's own `claude -p "/usage"` (no model call) and stores the reading Claude Code caches in `~/.claude.json`.
2. Tokens. The collector sums the tokens the same tool logged from the start of that limit window up to the reading.
3. Tokens divided by percent used = tokens per 1%. Three measures: all tokens, without cache reads, output only. Nothing is priced, projected to 100% or filled in for weeks without a reading.
4. A reading must be at least 10 meter steps (Codex 10%, Claude Code 1%), so rounding moves a point by 10% at most.
5. One point per contributor, tool, plan, limit window and week the window started. The page shows the median per plan and week, with n. Spread (25th to 75th percentile) appears from n = 5.

## What is sent

`quota-index preview` prints the exact payload. Per point: tool, plan (you declare it; Codex logs name it), limit window, week, percent used and its meter step, whether you used the same plan elsewhere (yes/no/unsure), request count, and token counts by model. Plus a random contributor id and the client version.

Never sent: prompts, responses, file paths, project names, account ids, emails, hostnames. The collector does not open `~/.codex/auth.json` or any credential file.

`submit` asks for a typed `yes` before it sends anything. `quota-index forget` deletes every row for your id.

## Server side

1. Strict validation: unknown fields, a non-UUID-v4 id, an odd model name or a body over 32 KB is rejected.
2. Rate limit: 10 writes per IP per hour, 2,000 in total per hour. The IP is not stored. The rate table keeps a salted SHA-256 of it and the date, deleted by the first request that arrives two hours later.
3. A deployed Worker refuses writes until the `RATE_SALT` secret is set.

## Tests

```bash
cd collector && python3 -m unittest discover -s tests
cd worker && npm test
```

## Limits of the data

1. Use on other surfaces (claude.ai or ChatGPT chat, another computer, cloud tasks) moves the meter but not the local token count, so it lowers a contributor's figure.
2. Claude Code readings exist only from the first `snap`. Claude Code overwrites its cached reading, so history before you install the collector is lost.
3. Claude Code keeps transcripts for 30 days by default; the collector looks back 35 days at most.

## License

MIT. The Claude Code log reader reuses code from tokwrap (MIT, same author).

Not affiliated with Anthropic or OpenAI.
