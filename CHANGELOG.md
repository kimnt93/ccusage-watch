# Changelog

## 1.6.0 (2026-12-25)

- **A slow host now loads instead of timing out.** A computer with a very large history could need more than the 180 s a load had, so it failed on every Refresh and never got a cache. A load, full or incremental, now has 30 minutes per host. ccusage's `--since` skips old files but reads every recently changed one in full, so an incremental Refresh has the same limit.
- **A host that does not answer is still given up early**: 20 s per orca call and 3 minutes for a server's terminal to start. Check for updates (60 s) and Install and Update (10 minutes) keep their limits.
- **ccusage runs at low CPU priority** (`nice -n 10`) during a load, on this machine and on servers, and plainly where there is no `nice`.
- **Loads that reach the limit say so**: "ccusage was still running on <host> after 30 min, the longest a load may take, so it was stopped". The old cache and numbers stay.
- **Large histories are cached.** Orca takes at most 256 KiB in one stored value, so a larger cache was refused and every Refresh read everything again. It is now stored in parts. A host's cache is kept under about 1.5 MB; over that its oldest sessions are left out, never a day. If a load cannot be cached, the row says why.
- **Long loads on the page**: a panel opened during a load shows it, with the time run and the limit in minutes; a few unanswered questions no longer end it on the page; and a load that ended because the plugin was restarted is no longer shown as loading for ever.
- A server whose terminal cannot be read for a moment is read again for up to 2 minutes, and closing a terminal is tried three times.
- While something runs, the plugin makes one small call to its own storage each minute, so Orca does not stop it as idle when the panel is closed.

## 1.5.0 (2026-12-13)

- **Incremental loads.** The first Refresh of a host calls ccusage for everything. Every Refresh after that asks only for the newest days with `--since` (the day of the last load, minus a day for time zones, minus 3 days of overlap) and merges them into what the plugin kept: days from there on are replaced, sessions are merged by id.
- **Local history cache**, per host, kept in the plugin's own storage on the machine that runs Orca. It holds aggregates only (token counts, cost, models, agents, session ids, project folder names, last activity), no prompts or chat text, and nothing is kept on the remote hosts. At most 1,830 days and 20,000 sessions per host are kept, the newest first. An incremental answer is checked before it is merged; one that fails is not used and the old cache stays, with a note. A failed, cancelled or timed-out call leaves the cache untouched.
- **Split Refresh.** Refresh keeps its place; a caret next to it opens **Reload all history** (asks first, because it can be slow) and **Clear cache**. Config has a Cache card with the size, days, sessions and dates per host.
- **Per-host line** under each host: "last synced <time> · cached through <date> · ccusage <version>", plus a note when the cache rebuilt itself or the host kept its old cache.
- **Automatic full reload** when the host's ccusage version changes, when the host's Config changes in a way that changes what ccusage reads, when the cache is missing, unreadable or from another schema, or when the last full load is more than 30 days old. The host's row says why ("Cache rebuilt: ccusage was updated").
- **Sessions that span the cut** (active both inside the overlap and again since the last load) cannot be put together exactly; they are shown as a lower bound (**≥**) in the Sessions view until Reload all history. Days, weeks and months are always exact.
- **Old days change only after Reload all history.** Cost stays ccusage's own number, so a ccusage price update, history imported or synced into a folder ccusage reads, and logs that were deleted reach days older than the overlap only after Reload all history (or the monthly automatic full reload).
- **Offline tip.** On one development machine (191 days, 3,196 sessions), an incremental Refresh was 2.0 to 2.6 times faster than a full one with Offline ticked (about 2.6 s to 1.3 s through the plugin). With Offline off, ccusage fetches its price list on every call and the gain depends on that fetch: 1.6 to 1.9 times when it answered fast, no clear gain when it was slow. The gain should grow with longer histories; it was not measured on remote hosts.
- The plain call a host runs is unchanged from 1.4.0; the incremental call adds only `--since <day>` and a `--version` check in the same terminal.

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
