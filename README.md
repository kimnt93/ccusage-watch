# ccusage-watch

An Orca plugin that shows [ccusage](https://github.com/ryoppippi/ccusage) token use and its cost
estimate for every Orca node: this machine and the Orca servers saved in the Orca app where the
plugin is installed. It reads nothing until you press **Refresh**. The first Refresh asks ccusage for
the whole history and keeps it in a cache on this machine; the Refreshes after that ask only for the
newest days.

![ccusage-watch: cost by model, three series chosen in the legend, with a tooltip (demo data)](images/chart-legend-dark.png)

All images in this README are drawn from invented demo data (hosts `pc-1` to `pc-6`, made-up models and numbers).

## What it does

- Lists the Orca nodes, each once (see [Hosts](#hosts)), and, on **Refresh**, runs ccusage on each
  of them: on this machine directly, on any other host in a short-lived Orca terminal
  that is always closed again. Every host loads on its own, within its own time limit, and shows up
  as soon as it is in.
- Keeps a **history cache** per host (see [History cache](#history-cache)): **Refresh** reads only
  the newest days with ccusage's `--since` and merges them into what it kept; **Reload all history**
  (in the caret menu next to Refresh) calls everything again, after a confirmation. The cache
  rebuilds itself when ccusage or the host's Config changes. Each host's row says when it was last
  synced, how far the cache reaches and which ccusage made it.
- Shows totals (input, output, cache write and cache read tokens, cost, sessions, top model), a
  per-host table when more than one host has data, one bar chart and a table per day, week (from
  Monday) or calendar month.
- The chart shows **Cost** (default) or **Tokens**, stacked by **Machine** (default), **Harness**
  (claude, codex, opencode, pi and the other agents ccusage reads) or **Model**. Hovering a bar shows
  that period's cost and tokens, then every group's input, output, cache write, cache read, tokens
  and cost, sorted by the chosen metric.
- A **Grafana-style legend**: click a name to show only it, ctrl/shift-click or the checkbox to add
  or remove one, **only**, **All** and **None**. It filters the chart, the tooltip and the totals; a
  switched-off series keeps its colour. It works for every Group by, keeps the top six plus **Other**
  (Other can be chosen too) and is remembered per Group by.
- A **Hosts** dropdown with checkboxes, a search box, **All** and chips filters the charts and
  totals. It is separate from the servers you tick for Install, Update and Config (see [Hosts](#hosts)).
- A **Range** picker: 7, 30, 90, 120 days, a year, all time, or a custom from-to. Daily opens on the
  last 30 days, Weekly on 120 days, Monthly on all time; Sessions keeps all time.
- **Merged** or **Raw** model names: Merged folds router prefixes (`cx/`, `openrouter/`) and
  `-high/-medium/-low` into one label for display only; costs are ccusage's own per original name.
  `model_placeholder_*` names are one bucket, **unknown**.
- **Updates**: **Check for updates** asks npm once, on the machine that runs Orca, for the latest
  ccusage and lists every host with its installed version and a status (up to date, outdated, not
  installed, unreachable), with **Update**, **Install** and **Update all outdated**. **Keep ccusage
  latest** (on by default, after a one-time consent) updates hosts you allowed before a Refresh.
- **Sessions** opens on all hosts and all time, and sorts by any column.
- Says which agents a number includes, which were skipped and why (a locked database, or left out
  in Config), which models have no price, and when each host was last refreshed.
- A result from a host with an outdated ccusage says **outdated ccusage: models may show as
  placeholder**.
- A host that cannot be reached, has no ccusage, has no project to start a terminal in, does not
  answer in time or was cancelled shows a plain message, never zeros. A host without ccusage gets an
  **Install ccusage** button on its row (below).
- **Offline**, next to Refresh, makes ccusage use its cached prices instead of fetching them.
- Cost is ccusage's own estimate, labelled as such. It is not a bill.
- Per-host **Config**, driven by ccusage's own options and a row per harness (below), an **Install
  ccusage** button and an **Update ccusage** button. Each works on one server or on several ticked
  ones (or **All servers**) and changes hosts only after you confirm, once for the whole batch.
- Follows Orca's light and dark theme. Built for a wide panel or editor tab (760 px and up).

| | |
|---|---|
| ![Legend with three series chosen](images/chart-legend-light.png) | ![Hosts dropdown: search, All, chips](images/hosts-select-dark.png) |
| ![Range picker: presets and a custom range](images/range-dark.png) | ![Check for updates: a status per host](images/updates-check-dark.png) |
| ![Update all outdated, one line per host](images/updates-running-dark.png) | ![The outdated note and the unknown bucket](images/outdated-note-dark.png) |
| ![One-time consent for Keep ccusage latest](images/consent-dark.png) | ![Merged model names, with the folded names in the tooltip](images/models-merged-dark.png) |
| ![Raw model names](images/models-raw-dark.png) | ![Update confirmation for a batch](images/updates-confirm-light.png) |

![Config: every setting with its default, Use default and the command preview](images/config-dark.png)

| | |
|---|---|
| ![Collector rows and Add harness](images/harnesses-dark.png) | ![Add harness where the ccusage is too old](images/harnesses-unsupported-dark.png) |

## Install

```sh
orca plugin install kimnt93/ccusage-watch --environment local
```

Orca prints the permissions and a fingerprint. Read them, then run the same command again with
`--approve <fingerprint>`. A fingerprint belongs to one commit: after a new push it changes, and an
installed copy pinned to an older commit needs a new approval. Open the **ccusage-watch** panel (bar
chart icon), or create a `.ccusagewatch` file (**New file → ccusage-watch board**) to open it as an
editor tab.

**Install it in each Orca app you use it from (for example the Orca app on your Mac).** The plugin
lists the nodes that Orca app knows: its own machine and the Orca servers saved in it. The Orca
desktop app lists, shows and runs only the plugins installed in itself, and the plugin's worker runs
on that app's machine. A plugin installed
on a server (with `--environment <server>`) is not seen from a Mac or PC that connects to that
server. So on a Mac that has two servers saved, install it on the Mac (`--environment local` in a
terminal on the Mac): it then lists the Mac as this machine plus the two servers, and reads the
servers through Orca terminals. It works on macOS and Linux.

## How to use

1. Press **Refresh**. The first time it calls ccusage for everything; after that only for the newest
   days (see [History cache](#history-cache)). Every host loads in parallel and on its own: a host that answers is shown at
   once, while a slow one says how long it has run against its limit (`loading… 12 s of 30 min`; a
   computer with a very large history can need many minutes, see [Limits](#limits)). A
   server that cannot be reached fails on its own and holds nothing up. The button shows a spinner and
   is disabled until all are done. You can close the panel meanwhile: the load goes on, and a panel
   opened during it shows it. Pressing Refresh again, or from another panel, joins the running
   refresh; no host is loaded twice at once. **Cancel** next to it stops the hosts still loading (their terminals are closed) and
   keeps the ones already in. Refresh always loads every host; the Hosts filter only changes what is
   shown. The caret next to Refresh opens **Reload all history** and **Clear cache**.
2. Pick the **Hosts** to show, a **Range** and a view (Daily, Weekly, Monthly, Sessions). These only
   change the view; they run nothing, and they are kept for next time.
3. Above the chart, pick **Show** (Cost or Tokens), **Group by** (Machine, Harness or Model) and
   **Model names** (Merged or Raw), and use the legend to choose series. These also run nothing.
4. Hover a bar for everything in that period.
5. **Updates** opens the versions panel (below). To change how hosts are read, tick one or more
   servers in the list (or **All servers**) and press **Config**. Saved values are used from the
   next Refresh.

A failed refresh shows **Retry**. A host that failed, timed out or was cancelled keeps the cache it
had, and its old numbers stay on screen with a line that says so. Results stay in the worker's
memory until they are taken by the panel, and are dropped two minutes after the refresh ends or
when the plugin stops; the history cache is what stays.

### Range

Presets count today as the last day: 7 days is today and the six days before. **Custom** takes two
real calendar dates, in your local time zone, with from on or before to; anything else is refused
with a message and not stored. Each view keeps its own range (defaults: Daily 30 days, Weekly 120
days, Monthly all time, Sessions all time). The range applies to the charts, the totals and the
tables; the host filter and the legend apply on top of it.

### Chart groups

- **Machine**: one colour per host, the same colour as the host's dot and its row in the per-host
  table. With one host there is no legend.
- **Harness** and **Model**: ccusage's own per-agent and per-model figures for each day
  (`--by-agent` and its model breakdowns). The six largest by the chosen metric get a colour; with
  more than six, the rest are folded into a grey **Other**, the page names them under the chart, and
  the tooltip still lists each one (in grey).
- ccusage gives no total per model, only its input, output and cache tokens. Some agents (seen with
  Antigravity and OpenCode) report tokens in a day's total that are in none of those kinds. In the
  Model view these show as their own **not split by model** part, and every tooltip says how many such
  tokens it holds. They are never spread over the models. The same holds for usage ccusage gives no
  agent row for (**not split by harness**).

### Legend

Each series has a checkbox, a name and an **only** button. Click a name to show only that series
(click it again to bring all back); ctrl-, shift- or meta-click or the checkbox adds or removes one.
**All** and **None** switch every series. A switched-off series is struck through, keeps its colour
and stays in the legend, so it can be switched on again. The chosen series decide the bars, the
tooltip groups, the total tokens and cost cards, and the sessions count (by host, harness or model,
depending on Group by). The Top model card follows the legend when you group by Machine or Model;
ccusage gives no model split per harness, so it does not when you group by Harness. The choice is
kept per Group by in the plugin's own storage. A saved choice naming series that are no longer in
the data is ignored, and one that matches nothing means all.

### Model names

ccusage prices each model name by itself. **Merged** (default) changes only the label, and adds up
the costs ccusage gave for the names that get the same label; nothing is repriced and no token is
dropped, so Merged and Raw show the same total tokens and cost to the cent (a test checks this, and
a read-only check against ccusage 20.1.3 output on a development machine gave the same).

- **Router prefix**: everything before the last `/` goes when what is left is a model this page
  knows (it also appears without a prefix in the data, or it starts like a known family: `gpt`,
  `claude`, `gemini`, `glm`, `qwen`, …). `cx/gpt-5-codex`, `openrouter/gpt-5-codex` and `a/b/gpt-5-codex`
  become `gpt-5-codex`; an unknown prefix and name (`weird/new-thing`) are left alone. A tag such as
  `[pi] ` stays, since it names the harness.
- **Effort suffix**: `-high`, `-medium` and `-low` fold into the base model, after a versioned name
  (`gemini-2.5-flash-high` becomes `gemini-2.5-flash`). `-thinking`, `-max`, `-xhigh` and
  `-minimal` are **not** folded: the data checked so far holds only `-high` and `-low`, so they are
  added to the list in `ui/models.js` when real data shows them to be efforts. `-lite`, `-pro`,
  `-mini` and `-free` are other models or other prices and are never folded.
- The tooltip lists every original name under a merged one with its own tokens and cost.
- `model_placeholder_*` (what some ccusage versions print for a model they cannot name) is one
  bucket, **unknown**, in both modes; its tokens and cost are kept.

## Hosts

The hosts are the Orca nodes, as the Orca app lists them in its server picker:

- **this machine**, named by its machine name (`orca host name`), and
- each Orca server saved in this Orca (`orca environment list`), named as it was saved.

SSH targets (`orca host list` shows them too) are not nodes: they are never listed or read.

Every host has one key, its kind and id: `local:local`, or `environment:<server id>`. The display
name is never used to tell hosts apart. Each Refresh reads the list again, and that list replaces
the last one: a server that was removed is gone from the page with its data.

A node is shown once:

1. A server saved twice with the same id: one row.
2. A server whose Orca runtime is this machine's own Orca (this machine saved as a server of
   itself): not listed, since **this machine** already reads it; its row says the saved name
   (`also paired as …`).
3. Two or more servers with the same Orca runtime (one server paired more than once): one row, the
   first listed, with the other names on it.
4. Rows that still share a name get a number: `lab`, `lab (2)`.

The runtime ids come from `orca status` (this Orca's own) and `orca environment list` (each saved
server's). Without them rules 2 and 3 are skipped.

Config is kept by host key. A Config saved by version 1.1.0 (kept by the bare id) is still read.

**The Hosts filter and the ticked servers are separate.** The **Hosts** dropdown above the charts
only chooses what the charts, totals and tables show (it is kept for next time and never reloads
anything). The tick boxes in the server list below choose what **Config**, **Install** and **Update**
touch. Changing one never changes the other, so a filter can never make an Update reach a host you
did not tick. Every confirmation lists each host it will touch, and the hosts it skips with the
reason; the Config area says which servers its settings apply to.

## Offline

Off by default: ccusage runs with its default settings and fetches its model prices from LiteLLM's
price list on the internet (ccusage does this, not the plugin). Tick **Offline** next to Refresh to add
`--offline`, so ccusage uses the prices it already has and fetches nothing. It applies from the next
Refresh, cannot change while a refresh or update runs, and is kept in the plugin's own storage with
the chart switches. If that storage cannot be read, Offline is off, Show is Cost and Group by is
Machine.

## History cache

Reading a long history with ccusage takes time on every Refresh, however little changed. The plugin
therefore keeps what ccusage reported for each host, on the machine that runs Orca, and asks only
for what is new.

![Refresh with its caret menu, and what each host row says about the cache (demo data)](images/cache-menu-dark.png)

**How a Refresh works**

1. **First load** (no cache for the host): the same full call as before. The result is shown and
   kept.
2. **Every Refresh after that**: `ccusage daily --json --sections daily,session --by-agent --since
   <day>`. `<day>` is the day the cache was last fetched, minus a day for time zones, minus 3 days of
   overlap, so a day that was still changing is read again. Every day from `<day>` on **replaces**
   what the cache had for it (a day that is no longer there is dropped); the days before it stay as
   they were. A Config "Only load since" later than that day wins; an older one changes nothing.
3. **Reload all history** (caret menu): a full call that rebuilds that host's cache. It asks first,
   because it can be slow. Use it after importing or syncing another history, or after a ccusage
   price update.

**What `--since` does** (ccusage 20.1.3; probed on a development machine, numbers only)

- `--since` takes `YYYY-MM-DD` or `YYYYMMDD` and is **inclusive**: the day itself is returned.
  Days are grouped in ccusage's time zone (`--timezone`, else the host's own), which is why the cache
  starts a day early and why a Config time zone change rebuilds the cache.
- It is usually faster, **but it has no upper bound**: ccusage picks files by age, not rows. In its
  [source](https://github.com/ccusage/ccusage/tree/v20.1.3/rust/adapters) it skips a Claude or Codex
  log file that is older than the day, after looking at each file (for Claude also at the start and
  the end of an old one), and reads every file that was changed since in full, whatever days it
  holds. So on a computer with a very large history, or one whose files were just copied or synced, an
  incremental Refresh can take as long as a full one, and it has the same limit.
- The daily rows it returns are exactly the rows a full call gives for those days.
- A **session** is returned when it has any activity from that day on, but its tokens and cost count
  only the activity from that day on; its last activity is the whole session's. So a session that
  began before the cut comes back partial. The merge handles this per session: a session not in the
  cache is taken as it is; one whose last activity did not change keeps its cached row; one whose
  cached last activity is more than two days before the cut gets the new figures **added**
  (exact); and a session that was active both inside the overlap and again since the last load
  cannot be put together, because the part before the cut is not known. Its figures keep the larger
  of the cached and the new value, which is a **lower bound**, and it is shown with **≥**. The
  daily, weekly and monthly figures never depend on sessions and are exact. Reload all history
  makes every session exact again.

**What an incremental Refresh does not see: by design.** It does not read days older than the
overlap. History that was added there afterwards (an import, another machine's history synced into
the folders ccusage reads) appears only after **Reload all history**, and the page says so. A
session event that arrives late for a day inside the overlap is not added to a session whose last
activity it does not change; the day is right, and the session is corrected by the next full load.

**Rebuilds that happen by themselves** (a full call, with a line on the host's row such as "Cache
rebuilt: ccusage was updated"): the cache is missing, unreadable, from another schema version or
dated in the future; the host's ccusage version differs from the one that made the cache; the host's
Config or the Offline switch changed anything that changes what ccusage reads (ccusage command,
project folder, left-out agents, data folders, `--timezone`, `--since`, `--until`, `--mode`,
`--config`); the last full load is more than 30 days old (so price updates and history synced since
reach the page at least monthly). Sort order, thread count, the telemetry ping and the log level do
not rebuild it. The version is compared on the host, in the same call: a host whose ccusage was
updated gets the full call at once, not a wrong incremental one.

**Cost stays ccusage's own number.** Nothing is repriced or estimated. A cached day is the day as
ccusage reported it when it was loaded; a later ccusage price update reaches older days only after
**Reload all history**, and the page says so.

**What is never merged.** An incremental answer is checked before it is used: every day is a real
date inside the requested range (and not in the future), every figure is a plain non-negative
number, a day appears once, the totals add up to the days, and every session was active in the
range. An answer that fails, or one that came from a call that skipped a locked agent, is not merged:
the cache stays as it was, the page shows it with a line that says why, and the note points at
Reload all history. A failed, timed-out or cancelled call, and a failed Reload all history, leave the
cache untouched too. A full load that skipped an agent is shown but not cached.

![A host that did not answer keeps its old numbers, labelled (demo data)](images/cache-failed-dark.png)

**What is kept, and where.** In the plugin's own storage (`storage:own`) on the machine that runs
Orca, one entry per host, compressed and checksummed. A large one is cut into parts, since Orca takes at
most 256 KiB in one value; the new parts are written beside the old ones and the entry is switched
last, so a write that is cut off leaves the old cache. Only what the
page already shows: per day the token kinds, cost, models, agents and the per-agent and per-model
figures; per session its id, project folder name as ccusage prints it (what the Sessions table
shows today), agents, models, tokens, cost and last activity; and the ccusage version, a hash of
the Config, the times of the last load and of the last full load. No prompt, no chat text, no
token or key. Nothing is kept on the remote hosts or in the repository, and nothing new is sent
anywhere. Orca's plugin storage is a JSON store that Orca manages; its files are private to your
user on the machine it ran on (modes were read there, not set by the plugin).

**Size.** About 280 kB per host for 191 days and 3,196 sessions (about 900 kB before compression).
At most 1,830 days and 20,000 sessions per host are kept, the newest first; a host with more loses its
oldest rows from the cache. A host's cache is kept under about 1.5 MB (compressed): over that, its oldest
sessions are left out of the cache, never a day. Orca gives a plugin 5 MiB for everything, so with several
hosts of that size one may not fit; its row then says that the load could not be cached and why, and its next
Refresh reads everything again. A value that unpacks to more than 96 MB or fails its checks is
dropped, not read.

**Reading it back is strict.** Everything read from storage is untrusted: the checksum, the schema
version, the host key, every field's type and range, names that would reach an object's prototype,
duplicate days and sessions, and the size are checked, and the record is rebuilt field by field.
A record that fails any check is dropped whole and the next Refresh calls everything; it is never
repaired. Nothing from it is run or rendered as HTML.

**Clear cache** (caret menu, or per host in **Config**) deletes it; the next Refresh calls
everything again. The Config area lists, per host, the size, the days and sessions, how far it reaches and
when it was last synced and last fully loaded, never the data.

![Config: the Cache card lists each host and clears it (demo data)](images/cache-config-dark.png)

**Speed.** Measured on one machine with ccusage 20.1.3 (191 days, 3,196 sessions; see the numbers
below): with Offline ticked a Refresh took about 1.3 s against 2.6 s for a full call; with Offline
off (the default) ccusage downloads its price list on every call, and that download, not the
history, decided the time, so the two were about equal. For a speed-up that holds, tick **Offline**.
The gain grows with the length of the history, which was short here.

## Config

Per host, kept in the plugin's own storage on the Orca host (`storage:own`), each under its own host
key. Tick the servers it applies to in the server list, then press **Config**. The Config area draws
itself from a table in `lib/options.js` made from ccusage's own `config-schema.json` (20.0.49 and
20.1.3), `ccusage daily --help` and ccusage's documentation
(<https://ccusage.com/guide/environment-variables>, `/cli-options`, `/config-files`).

**Every setting shows its default and a *Use default* button, and *Reset all* puts them all back.
A setting at its default is not stored and adds nothing to the command: no flag, no environment
variable.** A *changed* tag marks a row that is not at its default. A **command preview** below the
rows shows the variables and the command exactly as the plugin will run them, made by the same code
that builds the real script; words the plugin fixes are dimmed, Config's are bold. Edits are only
stored when you press **Save**.

> **This reverses version 1.1.0.** 1.1.0 removed the per-agent data paths and the TZ field, because
> less environment configuration was wanted then. They are back, as one setting per harness and as
> ccusage's options, with the rule above (nothing passed at the default) and a stricter check on
> every value. A Config saved by 1.3.0 or earlier still loads unchanged; what 1.0.0 stored for data
> paths and TZ is still ignored.

With several servers ticked, the area shows what they share. A field whose value differs shows
**differs** (or a switch with a dash) and keeps each server's own value unless you change it.
**Save** checks every server's values first and stores them for all of them or for none. A server
that was not reached at the last Refresh can still have its Config edited: only Install and Update
skip it.

**Where ccusage runs**

| Field | Default | Used as |
|---|---|---|
| ccusage command or path | `ccusage` on the host's PATH | the program to run |
| Project folder for the terminal | any workspace on that host, main checkout first | the Orca workspace the terminal starts in |

**Report options** (flags of `ccusage daily`, probed on 20.0.49 and 20.1.3; a flag is passed only
when set)

| Setting | Flag / variable | Default | Check |
|---|---|---|---|
| Timezone | `--timezone` | the host's own | `UTC`, `local` or an IANA name |
| Only load since / until | `--since`, `--until` | no limit | a real date, `YYYY-MM-DD` or `YYYYMMDD`; since not after until |
| Sort order | `--order` | oldest first | `asc` or `desc` |
| Cost mode | `--mode` | `auto` | `auto`, `calculate`, `display` |
| One thread | `--single-thread` | parallel | a switch |
| ccusage config file | `--config` (20.1.3 and later) | auto-discovery | an absolute file path |
| No anonymous usage ping | `CCUSAGE_TELEMETRY_DISABLED=1` | ccusage sends one ping a day | a switch |
| ccusage log level | `LOG_LEVEL` | warnings and progress | `0` or `4` |

Not passed, with the reason (also listed in the area): `--no-cost` (it removes what the page shows),
`--last` (ccusage refuses it with `--sections`; use the Range), table and debug output flags (the
plugin reads JSON), `--project`, `--instances`, `--start-of-week`, `--speed`, `--pi-agent-dir` and
`--pi-path` (the unified `daily` command in 20.1.3 does not accept them), and objects such as
`pricingOverrides` and `modelLabelAliases` (only a config file holds them: point *ccusage config
file* at yours). The plugin's own words are fixed: `daily --json --sections daily,session
--by-agent`, and `--offline` from the Offline switch.

**Collectors: one row per harness.** Each row has an enable switch, a data folder (or a comma list
where ccusage takes one), the default it shows, where that default comes from, and *Use default*.
Claude Code, Codex, opencode, Antigravity, pi and Oh My Pi are shown; **Add harness** lists the
others (Amp, GitHub Copilot CLI, Gemini CLI, Grok Build CLI, Hermes Agent, Kilo, Kimi, OpenClaw,
ZCode, Droid, Codebuff, Cline, Goose, Qwen, DeepSeek Harness) for the hosts whose ccusage reads
them, and a harness a host's ccusage is too old for is listed as unavailable. If no ticked host's
ccusage supports any more, the area says "not supported by this ccusage" instead of a form. A
harness ccusage does not know cannot be added: ccusage reads each from its own fixed variable, so a
free-form name or variable would do nothing.

| Harness | Variable | Default folder (what ccusage reads when nothing is set) | Where that comes from |
|---|---|---|---|
| Claude Code | `CLAUDE_CONFIG_DIR` | `~/.config/claude` and `~/.claude` | ccusage docs |
| Codex | `CODEX_HOME` | `~/.codex` | docs; strings of the 20.1.3 binary |
| opencode | `OPENCODE_DATA_DIR` | `${XDG_DATA_HOME:-~/.local/share}/opencode` | docs; 20.1.3 binary |
| Antigravity | `ANTIGRAVITY_DATA_DIR` | `~/.gemini/antigravity*/` and `~/.config/antigravity` | docs; 20.1.3 binary |
| pi | `PI_AGENT_DIR` | `~/.pi/agent/sessions` | docs; 20.1.3 binary |
| Oh My Pi | none: its folder joins `PI_AGENT_DIR` | not read by default | tested: `PI_AGENT_DIR='~/.pi/agent,~/.omp/agent'` on 20.1.3 reads both |
| Amp, Copilot, Gemini, Grok, Hermes, Kilo, Kimi, OpenClaw, ZCode, Droid, Codebuff, Cline, Qwen, DeepSeek Harness | `AMP_DATA_DIR`, `COPILOT_HOME`, `GEMINI_DATA_DIR`, `GROK_HOME`, `HERMES_HOME`, `KILO_DATA_DIR`, `KIMI_DATA_DIR`, `OPENCLAW_DIR`, `ZCODE_HOME`, `DROID_SESSIONS_DIR`, `CODEBUFF_DATA_DIR`, `CLINE_DATA_DIR`, `QWEN_DATA_DIR`, `DSH_HOME` | as in `lib/options.js` | ccusage docs only |
| Goose | `GOOSE_PATH_ROOT` | **unverified**: the docs name no path | not proved |

The pi row's "use `~/.pi/agent,~/.omp/agent`" link fills the value that reads both pi and Oh My Pi;
it is a suggestion, not the default, since the default must pass nothing. ccusage 20.1.3's own
default for pi has no `.omp` folder (checked: with the variable unset, the 20.1.3 binary reads only
`~/.pi/agent`). Defaults marked *verified* were read in ccusage's documentation and, where noted, in
the strings of the 20.1.3 binary; the rest follow the documentation only, and the area marks any
default that could not be proved as **unverified**.

**The old *Agents to include* boxes are these same rows.** Switching a harness row off points its
data variable at a path that does not exist (`/nonexistent/ccusage-watch-skip`), so ccusage skips
it, and the panel shows it as "left out in Config". A folder set for a harness that is switched off
is not used.

**Values cannot become shell commands, a second argument or a flag.** Every value is checked by its
type against the table, then written into the host script inside single quotes (`'` itself can
never pass a check). Variable names come only from an allow-list (the harness variables above and
the two switches); nothing else can be set. The script reaches the terminal base64-encoded, so the
terminal only ever sees `echo <base64> | base64 --decode | bash`.

- ccusage: a bare command name or an absolute path of `[A-Za-z0-9_./+-]`.
- Project folder: an absolute path of letters, digits, space and `_ . / + @ , -`. It must also be
  one of the workspace paths Orca lists for that host.
- Enumerations (`--order`, `--mode`, `LOG_LEVEL`): one of the listed values.
- Dates: real calendar dates. Time zones: `UTC`, `local` or `Area/City` names. Config file:
  absolute path, no `..`.
- Harness folders: absolute or starting `~/`, no `..`, no quotes, `$`, backticks, `;`, `|`, `&`,
  `<`, `>`, `\`, newlines or a leading `-`; at most 8 comma separated folders, one where ccusage
  takes one. A value of the wrong JSON type (a number, an object) is refused.

The tests run attack strings (command substitutions, quotes, newlines, `--flags`, `..`, a fake
`CW_END` marker, NUL) through the validator and, for every one it lets through, through a real bash
with a fake ccusage, and check that nothing ran and each value arrived as one argument or one
variable.

## Install and Update ccusage

Both run only after you confirm one dialog, and are disabled while any refresh or other change runs.
The worker refuses them without a fresh, single-use confirmation from that dialog, and runs one job
at a time: a batch over several servers is one job.

**Which servers.** Tick servers in the list (or **All servers**) and press **Install ccusage on
selected**, or open **Config** and press **Update ccusage … on N servers**. A server that was not
connected at the last Refresh (no answer in time, no project folder to start a terminal in, a
project folder in Config that is not a workspace there, a failed or cancelled load) cannot be
ticked, is never touched, and is listed as skipped with the reason in the dialog and in the
results. The button on a row (shown where the last Refresh found no ccusage, npm and node) is the
same thing for that one server.

**The confirmation** shows every server it will touch with the exact commands for it, and the
servers it will skip. One Confirm starts the whole batch. Each server then runs on its own, in its
own Orca terminal, within its own limit of 10 minutes; one that is slow or fails holds nothing up.
**Cancel** next to Refresh stops the servers still working (their terminals are closed, which also
ends an npm install that was running there) and keeps the ones already done. The results card shows
one line per server: done, failed with the reason, cancelled or skipped.

**Install** is Update for a server whose last Refresh found no ccusage, followed by one load of
that server; it is skipped on a server that already has ccusage ("use Update"). **Update** runs the
same install on the ticked servers without the load.

**Which npm command runs** is decided on each server, never with sudo, a password or a changed
permission. The script asks `npm prefix -g` for npm's global folder, and checks that this user can
write the folder, its `lib/node_modules` and its `bin`:

- Writable: `npm install -g 'ccusage@20.1.3'`, as npm does by default.
- Not writable (for example the prefix is `/usr`, which fails with `EACCES mkdir
  /usr/lib/node_modules/ccusage`): `npm install -g --prefix "$HOME/.local" 'ccusage@20.1.3'`.
  This writes only under `~/.local` of the user who runs it: `~/.local/lib/node_modules/ccusage`
  and a link `~/.local/bin/ccusage`.
- If npm cannot tell its prefix, the first command runs and npm's own error shows.

The dialog shows both commands and this rule, since the folder can only be checked on the server.
The result line says which was used, for example *npm prefix /usr is not writable, installed to
~/.local instead*, and on a failure shows npm's own error text, trimmed to a few lines. Credentials
npm echoes (tokens, passwords, a login in a URL, long keys) and home folders are replaced before
anything is shown.

**ccusage is found in `~/.local/bin` on every host.** Every script the plugin runs on a host starts
with `export PATH="$HOME/.local/bin:$PATH"` itself (it runs under `bash` from an Orca terminal, so
it never depends on the login shell, its profile files or fish), and the check after an install,
`ccusage --version`, runs with that same PATH as the load. On this machine the worker looks in
`~/.local/bin` first as well. A successful install is therefore found by the next load, and a copy
in `~/.local/bin` comes before an older one elsewhere on PATH. That folder is on PATH only inside
the plugin's own calls; add it to your shell's PATH if you also want to run `ccusage` yourself.
After an install the result is checked: if `ccusage --version` does not say the installed version,
the line says so and shows what it printed.

**npm contacts the npm registry from that host to download the package.** The version is the one
the last **Check for updates** returned (`20.1.3` in the examples), or, before any Check, the one
fixed in `lib/config.js` (`CCUSAGE_VERSION`). The confirmation says which. It is always a pinned
`x.y.z`, never `@latest`.

### Check for updates

The **Updates** panel has a **Check for updates** button. Pressed, it runs `npm view ccusage version`
**once, on the machine that runs Orca** (the plugin itself has no HTTP code and calls no registry; npm
does the lookup), then reads `ccusage --version` on every host through the same terminal transport as
a Refresh, each host on its own with a limit of 60 s. It lists each host with its installed version,
the latest, and a status:

| Status | Meaning |
|---|---|
| up to date | installed version is the latest or newer |
| outdated | older than the latest, or a version the plugin cannot read |
| not installed | no ccusage on the host (an **Install** button) |
| unreachable | the host did not answer, has no project to start a terminal in, or was cancelled |

The row has **Update** (outdated hosts), and **Update all outdated (N)** makes one confirmation that
lists every host it will touch and the exact command. **Update selected** does the same for the
ticked servers. Buttons are disabled while anything runs and **Cancel** stops the hosts still
working. The check runs only when you press the button (press it again to repeat it); there is no
timer.

**The version string from npm is untrusted.** It is accepted only as strict `x.y.z` (digits, no
`v`, no pre-release, no spaces; at most 4, 5 and 6 digits), compared as numbers, and then
single-quoted in the command. Anything else (an error, extra output, a hijacked answer) is refused:
nothing is stored and nothing reaches a host.

### Keep ccusage latest

A switch next to Offline, **on by default**. It is a flagged deviation from "nothing changes a host
unless you press a button and confirm", so it is bounded:

1. **One-time consent.** The first Refresh after a Check that has hosts not asked about shows
   a dialog: the hosts, each with a checkbox **ticked by default**, and the exact commands (with the
   version). **Save and Refresh** stores the choice; **Not now, just Refresh** loads without storing
   anything (and no host is updated). A host that appears later asks again. **Change…** in the
   Updates panel reopens it. Nothing is installed on a host that was not ticked. The consent is
   stored with a fingerprint of the install command's shape; if a later version changes that shape,
   it asks again.
2. **Pinned.** It installs the exact version string the last Check returned, never an unpinned
   `@latest`, and never "run `npx ccusage@latest` on every call" (that is not implemented). Without
   a Check there is no version, so nothing is updated.
3. **At most once per host per 6 hours**, success or failure, counted by the clock in storage before
   the install runs.
4. **A failed update never blocks the load.** The host is loaded with the version it has, and its
   result carries the **outdated** note and the failure.
5. Only a host that is reached, already has ccusage, is behind the latest and was allowed is
   touched; the install is the same script as Update, and does nothing where the version is already
   there.
6. The switch, the consent and the attempt times are in the plugin's own storage. The whole rule
   lives in one named constant, `KEEP_LATEST` in `lib/config.js` (`on`, `everyMs`, `timeoutMs`), and the
   switch turns it off for good. A storage read error fails closed: nothing is updated.

**Why this deviates from "never automatic":** a ccusage older than the one that names a model prints
`model_placeholder_*` instead of the model, so cost and model charts are wrong until it is updated,
and a person who runs this on several machines does not want to press Update on each. The deviation
is limited to hosts you ticked, one pinned version, a 6 hour spacing and one visible switch, and
Refresh itself still never asks npm: it uses the version the last Check stored.

## Permissions

`orca plugin validate` lists:

- **trusted-worker**: the plugin's worker runs as a separate Node.js process on the Orca host with
  your user account's access to that machine. It needs this to run `orca` and ccusage.
- **storage:own**: stores the per-host Config, the view settings (Offline, Keep ccusage latest,
  Show, Group by, Model names, legend, ranges, host filter), the version the last Check returned, the
  Keep ccusage latest consent and the time of each host's last attempt, and the per-host
  [history cache](#history-cache), in the plugin's own storage folder.

## What runs on each host

On **this machine** (Refresh):

```sh
ccusage daily --json --sections daily,session --by-agent            # Offline off (default)
ccusage daily --json --sections daily,session --by-agent --offline  # Offline ticked
```

and, on a Refresh after the first (the cache holds a host and its ccusage is the version that made it):

```sh
ccusage daily --json --sections daily,session --by-agent --since 2026-12-08    # the days from there on
```

Each of these loads runs at low CPU priority, as `nice -n 10 ccusage …`, so other programs on the computer
go first. `nice` turns into ccusage, so the exit code and the output are ccusage's own and Cancel ends
ccusage itself. Without a `nice`, ccusage runs plainly.

plus the flags and variables Config adds (none at the defaults), and, only on the **Check for
updates** button, once:

```sh
npm view ccusage version            # on this machine; npm asks the registry, the plugin does not
ccusage --version                   # on each host, to read the installed version
```

started directly (no shell), with the worker's environment plus `CCUSAGE_MODE=local` and any
"left out" agent variables. ccusage is looked for in `~/.local/bin`, then on the worker's PATH, then
in `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin` and `/bin`; its PATH starts with ccusage's own
folder and those places, since a macOS app starts plugins with a short PATH and an npm-installed
ccusage needs `node`. `CCUSAGE_MODE=local` is for a local ccusage wrapper that would otherwise
`docker exec` into a container: it makes such a wrapper run ccusage on this machine, where the
plugin's skip variables and its timeout reach it. Real ccusage ignores it. If one agent's database is
locked, the plugin waits 3 s, tries once more, then runs again with only that agent left out and
shows it as skipped.

**Orca commands** the worker runs. The CLI is `orca-ide` on Linux (on PATH or in `/opt/Orca`;
`/usr/bin/orca` is the GNOME screen reader and is never used), and `orca` on macOS (in the app
bundle, on PATH, in `/usr/local/bin` or `~/.local/bin`).

```sh
orca environment list --json   # the saved Orca servers: the nodes besides this machine
orca status --json             # this Orca's runtime id, to show a node once
orca host name --json          # this machine's name
orca worktree ps --limit 300 --environment <env> --json
orca terminal create --environment <env> --worktree id:<worktree> --title ccusage-watch --command "echo <base64> | base64 --decode | bash" --json
orca terminal read --terminal <handle> --cursor <n> --limit 4000 --environment <env> --json
orca terminal close --terminal <handle> --environment <env> --json
orca terminal list --worktree id:<worktree> --environment <env> --json   # only if a create failed, to close a stray ccusage-watch terminal
```

**On any other host** the terminal runs one of these scripts (shown with an empty Config; Config sets
`cc` and adds an `export NAME='/nonexistent/ccusage-watch-skip'` line per left-out agent).

Refresh (Offline adds ` --offline` after `--by-agent`; Config adds `export` lines and flags after it, none at the defaults; `CW_VERSION` is the installed version, read before the run):

```sh
set -o pipefail
pace() { n=0; while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "$line"; n=$((n + 1)); if [ $((n % 25)) -eq 0 ]; then sleep 1; fi; done; }
echo CW_BEGIN
export PATH="$HOME/.local/bin:$PATH"
cc='ccusage'
if ! command -v "$cc" >/dev/null 2>&1; then echo CW_NO_CCUSAGE
  command -v npm >/dev/null 2>&1 || echo CW_NO_NPM
  command -v node >/dev/null 2>&1 || echo CW_NO_NODE
  echo CW_EXIT_127
else
  echo "CW_VERSION $("$cc" --version 2>&1 | head -n 1)"
  low=; nice -n 10 true >/dev/null 2>&1 && low='nice -n 10'
  { err=$( { $low "$cc" daily --json --sections daily,session --by-agent | gzip -c | base64 | tr -d '\n' | fold -w 2000 | pace >&3; } 2>&1 ); code=$?; } 3>&1
  if [ -n "$err" ]; then printf '%s\n' "$err" | head -c 2000 | sed 's/^/CW_ERR /'; fi
  echo "CW_EXIT_$code"
fi
echo CW_END
```

Orca keeps only the last 2000 lines, or about 256 KiB, of a terminal, and a long history can be
several hundred KB even compressed. So the payload goes out in lines of 2000 characters, 25 lines
(50 KB) at a time with a one-second pause, which the worker reads before they are dropped. The exit
line is always the last before `CW_END`, and a result is read once either has arrived: some shells
(seen with fish) never show the script's last line.

Install and Update ccusage (after confirmation, once per server of the batch):

```sh
echo CW_BEGIN
export PATH="$HOME/.local/bin:$PATH"
cc='ccusage'
writable() { d=$1; while [ ! -d "$d" ] && [ "$d" != / ]; do d=$(dirname "$d"); done; [ -w "$d" ] && [ -x "$d" ]; }
if ! command -v npm >/dev/null 2>&1; then echo CW_NO_NPM; echo CW_EXIT_127; else
  prefix=$(npm prefix -g 2>/dev/null </dev/null | head -n 1)
  fix=unknown
  case "$prefix" in /*)
    fix=local
    if writable "$prefix" && writable "$prefix/lib/node_modules" && writable "$prefix/bin"; then fix=global; fi ;;
  esac
  echo "CW_FIX $fix $prefix"
  if [ "$fix" = local ]; then
    out=$(npm install -g --prefix "$HOME/.local" 'ccusage@20.1.3' 2>&1 </dev/null); code=$?
  else
    out=$(npm install -g 'ccusage@20.1.3' 2>&1 </dev/null); code=$?
  fi
  if [ "$code" -ne 0 ]; then
    errs=$(printf '%s\n' "$out" | grep -E '^npm (error|ERR!)' | head -n 12)
    [ -n "$errs" ] || errs=$(printf '%s\n' "$out" | tail -n 6)
    printf '%s\n' "$errs" | cut -c1-300 | sed 's/^/CW_LOG /'
  fi
  echo "CW_VERSION $("$cc" --version 2>&1 | head -n 1)"
  echo "CW_EXIT_$code"
fi
echo CW_END
```

Install and Update on this machine also go through an Orca terminal, with the same script. The only
folders the plugin ever writes to on a host are npm's global folder (when you can write it) or
`~/.local/lib/node_modules` and `~/.local/bin` (when you cannot), and only by npm.

## Data read and network

Only what ccusage itself reads (the agents' local session logs and databases), and only its JSON
output: per day the four token counts, cost, models and agents, with per-agent and per-model figures;
per session its id, project folder, agents, models, tokens, cost and last activity. Everything
ccusage prints is treated as untrusted text and is never rendered as HTML. Nothing is written to disk
except the Config and view settings, the [history cache](#history-cache) (the same figures, in the plugin's own storage on the
machine that runs Orca), and what npm installs on a host after you confirm an Install or Update (or consent to Keep ccusage latest).

The plugin itself makes no network request and sends nothing anywhere: it has no HTTP code. Three
things reach the network, each started by something you did:

- **ccusage**, run the default way, fetches LiteLLM's public model price list over the internet on
  each Refresh; tick **Offline** to stop that.
- **Check for updates** runs `npm view ccusage version` on the machine that runs Orca, which asks the
  npm registry for one version string. It runs only on that button.
- **Install, Update and Keep ccusage latest** make npm download ccusage from the npm registry on each
  host they run on, after your confirmation (or, for Keep ccusage latest, the one-time consent).

The plugin never starts `npx`, and never runs an install on its own on a host you did not tick.

## Limits

- At most 20,000 sessions and 1,830 days per host are kept in the cache (the newest).
- **A load gets 30 minutes per host**, full or incremental, counted from its first orca call and
  covering every step (listing its workspaces, opening the terminal, ccusage, a retry after a locked
  database). A computer with a very large history was seen to need 220 s for 30 days; 30 minutes is
  about eight times that, and still an end. After it ccusage is stopped (on a server by closing its
  terminal), the row says "ccusage was still running on <host> after 30 min, the longest a load may take,
  so it was stopped", and the cache and the numbers on screen stay as they were.
- **A host that does not answer is given up much sooner**: each orca call gets at most 20 s, a server's
  terminal must start the script within 3 minutes (the row says "did not answer in time (180 s)"), and a
  server whose terminal cannot be read for 2 minutes in the middle of a load is given up too. On this
  machine `ccusage --version` before the load gets 10 s.
- The hosts run side by side, so a whole Refresh ends within about 30 minutes and 20 s (the host list,
  then the slowest host), however many hosts there are; **Cancel** ends it sooner.
- The page asks the worker every second while something runs. It gives up after five questions in a row
  without an answer, and says so when the plugin was restarted and the load ended with it.
- If Orca or the plugin quits in the middle of a load, or a server cannot be reached to close its terminal
  (tried three times), ccusage on that server may run to its own end.
- Install and Update get 10 minutes per server, since npm can be slow. Servers run side by side, so a batch ends within about 10 minutes (plus up to 30 for the load of an Install). **Cancel** stops the servers still working; closing the terminal of a running npm install ends it, which can leave that install half done.
- Check for updates gives each host 60 s, and Keep ccusage latest 180 s for its unattended update.
- The chart shows the latest 31 periods of the chosen range; the tables show all of them.
- Remote output passes through terminal text, so a host needs `bash`, `base64`, `gzip`, `tr` and
  `fold`. It is sent at 50 KB a second: a host whose compressed history is 400 KB takes about 8 s
  longer than ccusage itself.
- Older ccusage versions fail a whole run on a locked Antigravity database; the plugin retries
  without that agent. ccusage 20.0.49 and later skip it themselves with a warning, which the panel
  shows.
- Six colours, then a grey Other. Orca does not pass its chart colours to plugin panels, so the
  palette is a fixed one, picked per theme. A Machine view with more than six hosts repeats colours.

## CPU and memory

Measured with version 1.0.0 (one chart and the Offline switch came later and were not measured), on Linux with the worker run in a stand-in for Orca's worker host (Orca's own panel host
was not available for this test), sampling `/proc/<pid>/stat` (including the CPU of exited child
processes) and `/proc/<pid>/status`, over three runs, with three listed hosts (two reachable):

| State | CPU | Memory |
|---|---|---|
| Panel closed | no work is done until a panel asks; if Orca keeps the worker process alive, it idles as in the next row | as in the next row, or 0 if the worker is not started |
| Panel open, no Refresh (60 s) | 0.02–0.05 % | 51 MB worker RSS |
| During Refresh (15–81 s) | worker 0.1–0.2 s CPU; ccusage and orca children 46–88 s CPU | worker peak 71–72 MB; whole process tree peak 1.3–1.6 GB, almost all of it ccusage |
| After Refresh (30 s) | 0.00 % | 71–72 MB while results are held, until they are dropped |

Nothing runs between refreshes. While a load, check, install or update runs, the plugin makes one small call to its
own storage each minute, because Orca stops a plugin's worker that has had no call for 5 minutes, as
happens when the panel is closed during a long load; that ends with the job.

## Uninstall

```sh
orca plugin uninstall kimnt93.ccusage-watch --environment local
```

This removes the plugin. The Config, view settings, last version and consent it stored hold no secrets. Anything **Install** or
**Update ccusage** installed stays: remove it on that host with `npm uninstall -g ccusage`, or, if
the result said it was installed to `~/.local`, with `npm uninstall -g --prefix ~/.local ccusage`. A
`~/.local/bin/ccusage` wrapper that version 1.0.0's **Set up wrapper** wrote also stays: delete that
file if you no longer want it.

## Development

```sh
npm test                    # unit, cache (a fake ccusage that replays invented history and honours --since), worker (fake orca, fake ccusage, fake npm, fake host) and page tests
node scripts/build.js       # inlines ui/ into plugin/panel.html and plugin/board.html
node scripts/shots.js       # demo images into images/, light and dark (--out <dir> writes elsewhere, --only <name> one)
orca plugin validate .
```

Tests never touch a real host or a real npm: the worker's `npm view` goes to a fake npm
(`CCUSAGE_WATCH_NPM` points the worker at it; the tests set it, the plugin has no setting for it),
Install and Update go to a fake orca. Tests never run `npm install` or `npx` outside it.

The time limits are in `lib/limits.js`. The tests cut them short, with a fake ccusage that takes longer than
the old limit at the same scale, so none waits for minutes. `test/rules-*.test.js`
check the rules of how a load ends and of the stored cache over many cases (`LOGIC_CASES` sets how many).
`logic.json` lists those rules, with a planted fault for each.

Tests never touch a real host: Install and Update are tested against a fake orca that runs the host
scripts with bash in a temporary home, with a fake npm and a fake ccusage. The fake npm can have a
writable or a read-only prefix (a real read-only folder, so the script's own check is what decides),
fail, or fail with a secret in its error; servers can differ from each other (their own tools, home,
prefix and mode) to test a batch.

## License

MIT
