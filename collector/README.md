# quota-index (collector)

Measures how many tokens 1% of your Claude Code or Codex plan limit buys, from files already on your machine, and lets you opt in to a public index.

```
quota-index init       # random contributor id, declare your plans
quota-index snap       # store a Claude Code limit reading (runs `claude -p /usage`)
quota-index preview    # your points and the exact payload
quota-index submit     # prints the payload, sends only after you type "yes"
quota-index forget     # deletes everything your id submitted
```

Python 3.9+, no dependencies. Reading Codex session files needs Python 3.14+ or the `zstd` command.

See the repository README for what is measured, what is sent and what is never read.
