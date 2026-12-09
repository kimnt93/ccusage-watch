# ccusage-watch

An Orca plugin that shows [ccusage](https://github.com/ryoppippi/ccusage) token use and its cost
estimate for every host Orca knows: this machine, SSH targets and paired servers. It reads nothing
until you press **Refresh**.

![ccusage-watch: totals and weekly bars stacked by host, with a tooltip (demo data)](images/cover.png)

All images in this README are drawn from invented demo data.

## What it does

- Lists the hosts from `orca host list` and, on **Refresh**, runs ccusage on each of them: on this
  machine directly, on any other host in a short-lived Orca terminal that is always closed again.
- Shows totals (input, output, cache write and cache read tokens, cost, sessions, top model), a
  per-host table, token and cost bars stacked by host with a legend and a hover tooltip (the period,
  each host's tokens and cost, the total), and a table per day, week (from Monday) or calendar month.
- **Sessions** opens on all hosts and all time, and sorts by any column.
- Says which agents a number includes, which were skipped and why (a locked database, or left out
  in Config), which models have no price, and when each host was last refreshed.
- A host that is not connected, has no ccusage, has no project to start a terminal in, or does not
  answer in time shows a plain message, never zeros.
- Cost is ccusage's own estimate, labelled as such. It is not a bill.
- Per-host **Config**, plus two buttons that change a host only after you confirm: **Update ccusage**
  and **Set up wrapper** (below).
- Follows Orca's light and dark theme. Built for a wide panel or editor tab (760 px and up).

| | |
|---|---|
| ![Every host by day, with a bar tooltip](images/overview.png) | ![Sessions across every host](images/sessions.png) |
| ![Monthly view, light theme](images/light.png) | ![Per-host Config](images/config.png) |

![Set up shows the exact wrapper text before anything is written](images/confirm.png)

## Install

The repository is private; you need read access to it.

```sh
orca plugin install kimnt93/ccusage-watch --environment local
```

Orca prints the permissions and a fingerprint. Read them, then run the same command again with
`--approve <fingerprint>`. Open the **ccusage-watch** panel (bar chart icon), or create a
`.ccusagewatch` file (**New file → ccusage-watch board**) to open it as an editor tab.

## How to use

1. Press **Refresh**. Every host loads in parallel; the button shows a spinner and is disabled until
   all are done. Pressing it again, or from another panel, joins the running refresh.
2. Pick a host (or **All hosts**), a range (7, 30, 90, 365 days or all time) and a view (Daily,
   Weekly, Monthly, Sessions). These only change the view; they run nothing.
3. Hover a bar for that period's per-host numbers.
4. To change how a host is read, pick it and press **Config** (see below). Saved values are used
   from the next Refresh.

A failed refresh shows **Retry**. Results stay in the worker's memory until they are taken by the
panel, and are dropped two minutes after the refresh ends or when the plugin stops.

## Config

Per host, kept in the plugin's own storage on the Orca host (`storage:own`). Empty fields mean the
default the plugin detects.

| Field | Default | Used as |
|---|---|---|
| ccusage command or path | `ccusage` on the host's PATH | the program to run |
| Project folder for the terminal | any workspace on that host, main checkout first | the Orca workspace the terminal starts in |
| Agent data paths (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_AGENT_DIR`, `ANTIGRAVITY_DATA_DIR` and the other ccusage agent variables) | ccusage's own default | environment for ccusage |
| TZ | the host's | environment for ccusage, so days fall in the right zone |
| Agents to include | all | an unticked agent's data variable is pointed at a path that does not exist, so ccusage skips it; the panel shows it as "left out in Config" |

**Values cannot become shell commands.** Every value is checked against an allow-list pattern before
it is stored and again before each use, and refused otherwise:

- ccusage: a bare command name (`[A-Za-z0-9_][A-Za-z0-9_.+-]*`) or an absolute path of
  `[A-Za-z0-9_./+-]`.
- Project folder: an absolute path of letters, digits, space and `_ . / + @ , -`. It must also be
  one of the workspace paths Orca lists for that host.
- Agent data paths: only the known variable names; values are absolute or `$HOME/` paths of
  letters, digits, space and `_ . / + @ -`, separated by commas.
- TZ: an IANA zone name such as `Asia/Ho_Chi_Minh`.
- Agents: only the names ccusage knows.

`..`, quotes, `$` (other than a leading `$HOME/`), backticks, `;`, `|`, `&`, `<`, `>`, `\`,
newlines and a leading `-` are all refused. Values are then written into the host script inside
single quotes (`'` itself can never pass the check); a leading `$HOME/` is kept outside the quotes
as `"$HOME"/'rest'`. The script reaches the terminal base64-encoded, so the terminal only ever sees
`echo <base64> | base64 -d | bash`.

## Update ccusage and Set up wrapper

Both work on the selected host only, run only after you confirm a dialog that shows exactly what
will run or be written, are disabled while any refresh or other change runs, and never run on their
own. The worker refuses them without a fresh, single-use confirmation from that dialog.

- **Update ccusage** asks *Install ccusage 20.0.49 on &lt;host&gt;?* and then runs
  `npm install -g 'ccusage@20.0.49'` and `ccusage --version` on that host, and shows the result.
  **npm contacts the npm registry from that host to download the package.** That is the plugin's
  only network use, and it happens only on this confirmed click. The version is one constant in
  `lib/config.js`.
- **Set up wrapper** writes `~/.local/bin/ccusage` on that host: a short bash script that sets the
  Config's agent data paths and TZ as defaults (an already-set variable wins), then runs the global
  npm ccusage (`$(npm prefix -g)/bin/ccusage`). It writes to a temporary file and moves it into
  place, then runs the wrapper with `--version`. If a file is already there that ccusage-watch did
  not write (no `# Written by ccusage-watch.` line, including a symlink to your own wrapper), it is
  left untouched and the panel says so.

## Permissions

`orca plugin validate` lists:

- **trusted-worker**: the plugin's worker runs as a separate Node.js process on the Orca host with
  your user account's access to that machine. It needs this to run `orca` and ccusage.
- **storage:own**: stores the per-host Config in the plugin's own storage folder.

## What runs on each host

On **this machine** (Refresh):

```sh
ccusage daily --json --offline --sections daily,session --by-agent
```

started directly (no shell), with `CCUSAGE_MODE=local`, `npm_config_offline=true` and `NO_COLOR=1`
added to the environment, plus the Config values. If one agent's database is locked, the plugin waits
3 s, tries once more, then runs again with only that agent left out and shows it as skipped.

**Orca commands** the worker runs (the CLI found as `orca-ide` on PATH or in `/opt/Orca`):

```sh
orca host list --json
orca worktree ps --limit 300 --environment <env> --json
orca terminal create --environment <env> --worktree id:<worktree> --title ccusage-watch --command "echo <base64> | base64 -d | bash" --json
orca terminal read --terminal <handle> --cursor <n> --limit 4000 --environment <env> --json
orca terminal close --terminal <handle> --environment <env> --json
orca terminal list --worktree id:<worktree> --environment <env> --json   # only if a create failed, to close a stray ccusage-watch terminal
```

**On any other host** the terminal runs one of these scripts (shown with an empty Config; Config adds
`export NAME='value'` lines and sets `cc`).

Refresh:

```sh
set -o pipefail
echo CW_BEGIN
cc='ccusage'
if ! command -v "$cc" >/dev/null 2>&1; then echo CW_NO_CCUSAGE; else
  { err=$( { "$cc" daily --json --offline --sections daily,session --by-agent | gzip -c | base64 >&3; } 2>&1 ); code=$?; } 3>&1
  if [ -n "$err" ]; then printf '%s\n' "$err" | head -c 2000 | sed 's/^/CW_ERR /'; fi
  echo "CW_EXIT_$code"
fi
echo CW_END
```

Update ccusage (after confirmation):

```sh
echo CW_BEGIN
cc='ccusage'
if ! command -v npm >/dev/null 2>&1; then echo CW_NO_NPM; else
  out=$(npm install -g 'ccusage@20.0.49' 2>&1); code=$?
  printf '%s\n' "$out" | tail -n 15 | sed 's/^/CW_LOG /'
  echo "CW_EXIT_$code"
  echo "CW_VERSION $("$cc" --version 2>&1 | head -n 1)"
fi
echo CW_END
```

Set up wrapper (after confirmation; the base64 is the wrapper text shown in the dialog):

```sh
echo CW_BEGIN
dest="$HOME/.local/bin/ccusage"
if [ -e "$dest" ] && ! grep -qF '# Written by ccusage-watch.' "$dest"; then echo CW_EXISTS; else
  mkdir -p "$HOME/.local/bin" && printf '%s' '<base64 of the wrapper>' | base64 -d > "$dest.ccusage-watch.tmp" && chmod 755 "$dest.ccusage-watch.tmp" && mv "$dest.ccusage-watch.tmp" "$dest"; code=$?
  rm -f "$dest.ccusage-watch.tmp"
  echo "CW_EXIT_$code"
  echo "CW_VERSION $("$dest" --version 2>&1 | head -n 1)"
fi
echo CW_END
```

Update and Set up on this machine also go through an Orca terminal, with the same scripts.

## Data read

Only what ccusage itself reads (the agents' local session logs and databases), and only its JSON
output: per day the four token counts, cost, models and agents; per session its id, project folder,
agents, models, tokens, cost and last activity. Everything ccusage prints is treated as untrusted
text and is never rendered as HTML. Nothing is written to disk except the Config, and nothing is sent
anywhere. The plugin itself makes no network request; ccusage runs with `--offline`.

## Limits

- At most 20,000 sessions per host are kept (the newest).
- A host gets 10 minutes per Refresh, Update or Set up; after that the terminal is closed and the
  host shows "did not answer in time".
- Charts show the latest 31 periods of the chosen range; the tables show all of them.
- Remote output passes through terminal text, so a host needs `bash`, `base64` and `gzip`.
- Older ccusage versions fail a whole run on a locked Antigravity database; the plugin retries
  without that agent. ccusage 20.0.49 and later skip it themselves with a warning, which the panel
  shows.
- Five host colours, then they repeat. Orca does not pass its chart colours to plugin panels, so the
  palette is a fixed one, picked per theme.

## CPU and memory

Measured on Linux with the worker run in a stand-in for Orca's worker host (Orca's own panel host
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

This removes the plugin. The Config it stored holds no secrets. Anything **Update ccusage** installed stays:
remove it with `npm uninstall -g ccusage` on that host. A wrapper from **Set up wrapper** stays at
`~/.local/bin/ccusage`: delete that file if you no longer want it.

## Development

```sh
npm test                    # unit, worker (fake orca, fake ccusage, fake npm, fake host) and page tests
node scripts/build.js       # inlines ui/ into plugin/panel.html and plugin/board.html
node scripts/shots.js       # demo images into images/
orca plugin validate .
```

Tests never touch a real host: Update and Set up are tested against a fake orca that runs the host
scripts with bash in a temporary home, with a fake npm and a fake ccusage.

## License

MIT
