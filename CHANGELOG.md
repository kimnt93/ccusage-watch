# Changelog

## Unreleased

- **History cache and incremental Refresh.** The first Refresh of a host calls ccusage for everything and keeps the result in the plugin's own storage; every Refresh after that asks only for the newest days with `--since` (last load minus a day for time zones minus 3 days of overlap) and merges them in. Days from there on are replaced; sessions are merged by id, and a session that cannot be put together exactly is shown as a lower bound (**≥**) until the next full load. An answer is checked before it is merged and is dropped, with a note, if it is not valid; a failed, cancelled or timed-out call leaves the cache untouched.
- **Reload all history** (caret menu next to Refresh, with a confirmation) and **Clear cache** (that menu and Config). The cache also rebuilds itself, with a note on the host's row, when it is missing, unreadable, from another schema, older than 30 days since its last full load, or when ccusage's version or the host's Config changes.
- Every host row shows when it was last synced, how far the cache reaches and which ccusage made it; Config has a Cache card with size, days and sessions per host. Costs stay ccusage's own: a price update reaches old days after Reload all history. Days older than the overlap that are imported later also appear after Reload all history.

## 1.4.0 (2026-12-11)

- **Check for updates.** One button asks npm once, on the machine the Orca app runs on, for the latest ccusage version (`npm view ccusage version`; only a plain x.y.z is accepted). Hosts do not need network access for it: each one only answers `ccusage --version`. The Updates panel lists installed, latest and status per host, and **Update all outdated** installs that exact version on the outdated hosts after one confirmation that shows the commands. Refresh itself never calls npm.
- **Keep ccusage latest** (on by default). Before a Refresh, a host that is behind is updated to the version the last Check returned, but only on hosts you allowed in a one-time consent that shows the host list and the exact commands. At most one try per host every 6 hours, success or failure; no sudo, no `npx`, never an unpinned `@latest`; a failed update never stops the load. One switch turns it off.
- **Grafana-style legend** for the chart, per Group by: click isolates one series, Ctrl, Shift or the checkbox add or remove one, "only", All and None. A switched-off series keeps its colour.
- **Host multi-select** (a Hosts filter with search and chips) that narrows what the charts and totals show. It is separate from the ticks in the server list, which are the only thing Install, Update and Config act on.
- **Ranges** per view: presets (7 days to all time) and a custom from-to. Daily opens on 30 days, Weekly on 120 days, Monthly and Sessions on all time.
- **Full ccusage Config** with **Use default** on every row and a live **command preview** (timezone, since, until, sort order, cost mode, one thread, config file, telemetry ping, log level). Defaults pass nothing. A Config saved by an earlier version still loads.
- **Per-harness collectors**: one row per harness with its environment variable, its default folder and where that default comes from, including Oh My Pi (read through `PI_AGENT_DIR`). Add harness lists only what the host's ccusage supports.
- **Model names, Raw or Merged**: Merged folds a provider prefix (`cx/`, `openrouter/`) and effort suffixes (`-high`, `-medium`, `-low`) into one label, never merging variants such as `-lite` or `-pro`. Tokens and cost are exactly the same either way, to the cent, and the tooltip lists the original names with their own cost.
- Older ccusage placeholder model names show as "unknown" with their tokens and cost kept, and a result from an outdated host says so.
- Install the plugin in each Orca app you use it from.

## 1.3.0 (2026-12-10)

- Install ccusage no longer fails when npm's global folder is not writable: the host checks `npm prefix -g` and otherwise runs `npm install -g --prefix "$HOME/.local"`. Never sudo; the result line says which was used.
- Every host script puts `$HOME/.local/bin` first on PATH, so an install there is found by the next load.
- Install, Update and Config act on several servers at once: tick servers or All servers, confirm once, one result line per server.

## 1.2.0 (2026-12-09)

- Hosts follow Orca's nodes: this machine and the Orca servers saved in this Orca app, each shown once. SSH targets are no longer listed or read.
- Each host loads on its own within a 180 s limit and shows its loading time; Cancel stops a load and closes its terminals.
- Remote output is paced so a long history is not cut, and a result is read even when a shell drops its last line.
- macOS: the orca CLI and ccusage are found where a Mac puts them.

## 1.1.0 (2026-12-09)

- **Install ccusage** button on a host row where ccusage is missing and npm and node are there, after you confirm the exact command.
- Plain ccusage call with an **Offline** switch; one chart showing Cost or Tokens, stacked by Machine, Harness or Model, with the rest folded into Other.
- Smaller Config: agent data paths, TZ and Set up wrapper were removed (the 1.4.0 Config brings the data paths and timezone back as options).

## 1.0.0 (2026-12-09)

- First version, tagged without a GitHub release: ccusage token use and its cost estimate per Orca host, loaded only when you press Refresh, with totals, per-host table, stacked chart, Sessions, a per-host Config, and Update ccusage behind a confirmation.
