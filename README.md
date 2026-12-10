# ccusage-watch

An Orca plugin that shows [ccusage](https://github.com/ryoppippi/ccusage) token use and its cost
estimate for every Orca node: this machine and the Orca servers saved in the Orca app where the
plugin is installed. It reads nothing until you press **Refresh**.

![ccusage-watch: totals and weekly cost bars stacked by machine, with a tooltip (demo data)](images/cover.png)

All images in this README are drawn from invented demo data.

## What it does

- Lists the Orca nodes, each once (see [Hosts](#hosts)), and, on **Refresh**, runs ccusage on each
  of them: on this machine directly, on any other host in a short-lived Orca terminal
  that is always closed again. Every host loads on its own, within its own time limit, and shows up
  as soon as it is in.
- Shows totals (input, output, cache write and cache read tokens, cost, sessions, top model), a
  per-host table when more than one host has data, one bar chart and a table per day, week (from
  Monday) or calendar month.
- The chart shows **Cost** (default) or **Tokens**, stacked by **Machine** (default), **Harness**
  (claude, codex, opencode, pi and the other agents ccusage reads) or **Model**. Hovering a bar shows
  that period's cost and tokens, then every group's input, output, cache write, cache read, tokens
  and cost, sorted by the chosen metric.
- **Sessions** opens on all hosts and all time, and sorts by any column.
- Says which agents a number includes, which were skipped and why (a locked database, or left out
  in Config), which models have no price, and when each host was last refreshed.
- A host that cannot be reached, has no ccusage, has no project to start a terminal in, does not
  answer in time or was cancelled shows a plain message, never zeros. A host without ccusage gets an
  **Install ccusage** button on its row (below).
- **Offline**, next to Refresh, makes ccusage use its cached prices instead of fetching them.
- Cost is ccusage's own estimate, labelled as such. It is not a bill.
- Per-host **Config**, an **Install ccusage** button and an **Update ccusage** button. Each works on one server or on several ticked ones (or **All servers**) and changes hosts only after you confirm, once for the whole batch.
- Follows Orca's light and dark theme. Built for a wide panel or editor tab (760 px and up).

| | |
|---|---|
| ![Tokens by harness, daily, with a tooltip](images/overview.png) | ![Cost by model, weekly: the top six and Other](images/models.png) |
| ![Monthly view, light theme](images/light.png) | ![Sessions across every host](images/sessions.png) |
| ![Install ccusage on a host that has none](images/install.png) | ![Install shows the exact command first](images/confirm.png) |
| ![A Refresh in progress: one host in, one loading, one failed, with Cancel](images/loading.png) | ![Install into ~/.local when npm's folder is not writable](images/install-fix.png) |
| ![Several servers ticked: Config, and one result line per server](images/servers.png) | ![One confirmation for the whole batch](images/confirm-batch.png) |

![Per-host Config](images/config.png)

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

1. Press **Refresh**. Every host loads in parallel and on its own: a host that answers is shown at
   once, while a slow one says how long it has run against its limit (`loading… 12 s of 180 s`). A
   server that cannot be reached fails on its own and holds nothing up. The button shows a spinner and
   is disabled until all are done. Pressing it again, or from another panel, joins the running
   refresh. **Cancel** next to it stops the hosts still loading (their terminals are closed) and
   keeps the ones already in.
2. Pick a host (or **All hosts**), a range (7, 30, 90, 365 days or all time) and a view (Daily,
   Weekly, Monthly, Sessions). These only change the view; they run nothing.
3. Above the chart, pick **Show** (Cost or Tokens) and **Group by** (Machine, Harness or Model).
   These also run nothing, and are kept for next time.
4. Hover a bar for everything in that period.
5. To change how hosts are read, tick one or more servers in the list (or **All servers**) and press
   **Config** (see below); with nothing ticked, Config uses the host picked in the Host list. Saved
   values are used from the next Refresh.

A failed refresh shows **Retry**. Results stay in the worker's memory until they are taken by the
panel, and are dropped two minutes after the refresh ends or when the plugin stops.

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

## Offline

Off by default: ccusage runs with its default settings and fetches its model prices from LiteLLM's
price list on the internet (ccusage does this, not the plugin). Tick **Offline** next to Refresh to add
`--offline`, so ccusage uses the prices it already has and fetches nothing. It applies from the next
Refresh, cannot change while a refresh or update runs, and is kept in the plugin's own storage with
the chart switches. If that storage cannot be read, Offline is off, Show is Cost and Group by is
Machine.

## Config

Per host, kept in the plugin's own storage on the Orca host (`storage:own`), each under its own host
key. Empty fields mean the default the plugin detects.

With several servers ticked, the Config form shows what they share. A field whose value differs
shows **differs** (or a box with a dash for an agent ticked on some servers only) and keeps each
server's own value unless you change it. **Save** checks every server's values first and stores
them for all of them or for none. A server that was not reached at the last Refresh can still have
its Config edited: only Install and Update skip it.

| Field | Default | Used as |
|---|---|---|
| ccusage command or path | `ccusage` on the host's PATH | the program to run |
| Project folder for the terminal | any workspace on that host, main checkout first | the Orca workspace the terminal starts in |
| Agents to include | all | an unticked agent's data variable (for example `ANTIGRAVITY_DATA_DIR`) is pointed at a path that does not exist, so ccusage skips it; the panel shows it as "left out in Config" |

These are the only variables the plugin sets for ccusage, plus `CCUSAGE_MODE=local` on this machine
(below). Agent data folders and the time zone are ccusage's and the host's own defaults; if a host
needs others, set them in the host's environment or point the ccusage field at your own wrapper.
Version 1.0.0 also stored agent data paths and a TZ per host: those stored values are now ignored
and dropped the next time that host's Config is saved, and the rest of an old Config still works.

**Values cannot become shell commands.** Every value is checked against an allow-list pattern before
it is stored and again before each use, and refused otherwise:

- ccusage: a bare command name (`[A-Za-z0-9_][A-Za-z0-9_.+-]*`) or an absolute path of
  `[A-Za-z0-9_./+-]`.
- Project folder: an absolute path of letters, digits, space and `_ . / + @ , -`. It must also be
  one of the workspace paths Orca lists for that host.
- Agents: only the names ccusage knows.

`..`, quotes, `$`, backticks, `;`, `|`, `&`, `<`, `>`, `\`, newlines and a leading `-` are all
refused. Values are then written into the host script inside single quotes (`'` itself can never pass
the check). The script reaches the terminal base64-encoded, so the terminal only ever sees
`echo <base64> | base64 --decode | bash`.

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

- Writable: `npm install -g 'ccusage@20.0.49'`, as npm does by default.
- Not writable (for example the prefix is `/usr`, which fails with `EACCES mkdir
  /usr/lib/node_modules/ccusage`): `npm install -g --prefix "$HOME/.local" 'ccusage@20.0.49'`.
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

**npm contacts the npm registry from that host to download the package.** The version is one
constant in `lib/config.js`.

## Permissions

`orca plugin validate` lists:

- **trusted-worker**: the plugin's worker runs as a separate Node.js process on the Orca host with
  your user account's access to that machine. It needs this to run `orca` and ccusage.
- **storage:own**: stores the per-host Config and the Offline, Show and Group by switches in the
  plugin's own storage folder.

## What runs on each host

On **this machine** (Refresh):

```sh
ccusage daily --json --sections daily,session --by-agent            # Offline off (default)
ccusage daily --json --sections daily,session --by-agent --offline  # Offline ticked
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

Refresh (Offline adds ` --offline` after `--by-agent`):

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
  { err=$( { "$cc" daily --json --sections daily,session --by-agent | gzip -c | base64 | tr -d '\n' | fold -w 2000 | pace >&3; } 2>&1 ); code=$?; } 3>&1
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
    out=$(npm install -g --prefix "$HOME/.local" 'ccusage@20.0.49' 2>&1 </dev/null); code=$?
  else
    out=$(npm install -g 'ccusage@20.0.49' 2>&1 </dev/null); code=$?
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
except the Config and the three switches, and what npm installs on a host after you confirm an Install or Update.

The plugin itself makes no network request and sends nothing anywhere. ccusage, run the default way,
fetches LiteLLM's public model price list over the internet on each Refresh; tick **Offline** to stop
that. Install and Update make npm download ccusage from the npm registry on each host they run on.

## Limits

- At most 20,000 sessions per host are kept (the newest).
- A host gets 3 minutes per Refresh, counted from its first orca call and covering every step
  (listing its workspaces, opening the terminal, ccusage, a retry after a locked database). After
  that its terminal is closed and the row says "did not answer in time (180 s)". Each orca call gets
  at most 20 s. The hosts run side by side, so a whole Refresh ends within about 3 minutes and 20 s
  (the host list, then the slowest host), however many hosts there are; **Cancel** ends it sooner.
- Install and Update get 10 minutes per server, since npm can be slow. Servers run side by side, so a batch ends within about 10 minutes (plus 3 for the load of an Install). **Cancel** stops the servers still working; closing the terminal of a running npm install ends it, which can leave that install half done.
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

The plugin sets no timer: nothing runs between refreshes.

## Uninstall

```sh
orca plugin uninstall kimnt93.ccusage-watch --environment local
```

This removes the plugin. The Config and switches it stored hold no secrets. Anything **Install** or
**Update ccusage** installed stays: remove it on that host with `npm uninstall -g ccusage`, or, if
the result said it was installed to `~/.local`, with `npm uninstall -g --prefix ~/.local ccusage`. A
`~/.local/bin/ccusage` wrapper that version 1.0.0's **Set up wrapper** wrote also stays: delete that
file if you no longer want it.

## Development

```sh
npm test                    # unit, worker (fake orca, fake ccusage, fake npm, fake host) and page tests
node scripts/build.js       # inlines ui/ into plugin/panel.html and plugin/board.html
node scripts/shots.js       # demo images into images/ (--batch --out <dir>: the several-servers states)
orca plugin validate .
```

Tests never touch a real host: Install and Update are tested against a fake orca that runs the host
scripts with bash in a temporary home, with a fake npm and a fake ccusage. The fake npm can have a
writable or a read-only prefix (a real read-only folder, so the script's own check is what decides),
fail, or fail with a secret in its error; servers can differ from each other (their own tools, home,
prefix and mode) to test a batch.

## License

MIT
