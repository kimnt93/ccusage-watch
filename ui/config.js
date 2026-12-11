// The Config area. It draws itself from the table the worker sends (the options and harnesses of
// lib/options.js, which come from ccusage's own config-schema.json and --help), so a setting added
// there appears here. Every setting shows its default and a "Use default" button; a setting at its
// default adds nothing to the command: no flag, no variable. The command the plugin will run is
// shown below, made by the same code that builds the real one, with the plugin's own fixed words
// marked. Several servers can be changed at once; a field that differs between them and was not
// touched keeps each server's own value.
import { h } from './dom.js';

const key = (kind, id) => `${kind}:${id}`;

export function versionAtLeast(version, wanted) {
  const a = String(version).split('.').map(Number);
  const b = String(wanted).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

// What one server's stored Config holds for a field.
function stored(config, kind, id) {
  if (kind === 'ccusage') return config.ccusage;
  if (kind === 'folder') return config.folder;
  if (kind === 'opt') return config.options?.[id] ?? '';
  if (kind === 'dir') return config.dirs?.[id] ?? '';
  return config.skip.includes(id) ? 'skip' : '';
}

export function newDraft() {
  return { touched: new Map(), added: new Set(), note: '', previews: [], seq: 0 };
}

// The field's value over the ticked servers: { value, mixed }.
function read(state, kind, id) {
  const draft = state.draft;
  if (draft.touched.has(key(kind, id))) return { value: draft.touched.get(key(kind, id)), mixed: false, touched: true };
  const values = state.config.infos.map((info) => stored(info.config, kind, id));
  const same = values.every((v) => v === values[0]);
  return { value: same ? values[0] : '', mixed: !same, touched: false };
}

// One server's Config as it would be saved: its own stored one with the touched fields applied.
export function build(state, info) {
  const config = structuredClone(info.config);
  for (const [name, value] of state.draft.touched) {
    const [kind, id] = [name.slice(0, name.indexOf(':')), name.slice(name.indexOf(':') + 1)];
    if (kind === 'ccusage' || kind === 'folder') config[kind] = value;
    else if (kind === 'opt' || kind === 'dir') {
      const into = kind === 'opt' ? (config.options ??= {}) : (config.dirs ??= {});
      if (value === '' || value === false) delete into[id];
      else into[id] = value;
    } else {
      config.skip = config.skip.filter((a) => a !== id);
      if (value === 'skip') config.skip.push(id);
    }
  }
  return config;
}

export async function refreshPreview(ctx) {
  const { state } = ctx;
  const seq = ++state.draft.seq;
  try {
    const answers = await Promise.all(state.config.infos.map(async (info) => ({
      name: ctx.nameOf(info.host),
      ...(await ctx.ask('config.preview', { host: info.host, config: build(state, info) })),
    })));
    if (seq !== state.draft.seq || !answers.every((a) => a.preview)) return;
    state.draft.previews = answers;
  } catch {
    if (seq === state.draft.seq) state.draft.previews = [];
  }
  ctx.paintPreview();
}

const touch = (ctx, kind, id, value, full = true) => {
  ctx.state.draft.touched.set(key(kind, id), value);
  ctx.state.draft.note = '';
  refreshPreview(ctx);
  if (full) ctx.render();
};

// A row of the grid: what it is, its control, its default and the button that goes back to it.
function row({ label, sub, control, def, source, atDefault, onDefault, error, mixed, field }) {
  return h('div', { class: 'crow', 'data-at-default': atDefault ? '1' : '0' },
    h('div', { class: 'cname' }, h('span', { class: 'ctitle', text: label }), sub ? h('code', { class: 'csub', text: sub }) : null),
    h('div', { class: 'cctl' }, control,
      mixed ? h('span', { class: 'hint', text: 'differs between these servers; empty keeps each one\'s own' }) : null,
      h('span', { class: 'error small', role: 'alert', 'data-err': field ?? '', hidden: !error, text: error })),
    h('div', { class: 'cdef' }, h('span', { class: 'muted', text: `Default: ${def}` }),
      source ? h('span', { class: source.startsWith('unverified') ? 'badge warn' : 'badge', text: source.startsWith('unverified') ? 'unverified' : 'verified', title: source }) : null),
    h('button', { type: 'button', class: 'btn small', disabled: atDefault, onClick: onDefault, text: 'Use default',
      'aria-label': `Use default for ${label}` }));
}

export function configArea(ctx) {
  const { state } = ctx;
  if (!state.configOpen) return null;
  const keys = ctx.targets();
  if (!keys.length) {
    return h('section', { class: 'card config' }, h('h2', { text: 'Config' }),
      h('p', { class: 'muted', text: 'Tick one or more servers in the list below (or All servers) to see and change their Config. A setting applies only to the servers ticked.' }));
  }
  if (!state.config) return h('section', { class: 'card config' }, h('p', { class: 'muted', text: state.configNote || 'Reading Config…' }));
  const { infos, model } = state.config;
  const draft = state.draft;
  const errors = Object.assign({}, ...draft.previews.map((p) => p.errors ?? {}));
  const many = infos.length > 1;
  const errorOf = (name) => errors[name] ?? '';

  const optionRow = (o) => {
    const { value, mixed } = read(state, 'opt', o.id);
    const set = (v, full) => touch(ctx, 'opt', o.id, v, full);
    let control;
    if (o.type === 'bool') {
      control = h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: value === true, 'aria-label': o.label, onChange: (e) => set(e.target.checked) }),
        h('span', { text: value === true ? 'On' : 'Off' }));
    } else if (o.type === 'enum') {
      control = h('select', { 'aria-label': o.label, onChange: (e) => set(e.target.value) },
        h('option', { value: '', text: `Default (${o.default})`, selected: !value }),
        ...o.values.map((v) => h('option', { value: v, text: v, selected: v === value })));
    } else {
      control = h('input', {
        type: 'text', value: String(value ?? ''), placeholder: mixed ? 'differs' : o.default, spellcheck: 'false', 'aria-label': o.label,
        onInput: (e) => set(e.target.value, false), onChange: (e) => set(e.target.value),
      });
    }
    return row({
      label: o.label, sub: o.flag ?? `${o.env}${o.envValue ? `=${o.envValue}` : ''}`, control, def: o.default,
      atDefault: !mixed && (value === '' || value === false), mixed,
      onDefault: () => set(o.type === 'bool' ? false : ''), error: errorOf(`options.${o.id}`), field: `options.${o.id}`,
    });
  };

  // Which harness rows exist: the core ones, the ones added here, and any that already carry a setting.
  const used = (harness) => infos.some((info) => info.config.dirs?.[harness.id] || info.config.skip.includes(harness.id));
  const shown = model.harnesses.filter((x) => x.core || draft.added.has(x.id) || used(x));
  const harnessRow = (x) => {
    const dir = read(state, 'dir', x.id);
    const skip = read(state, 'skip', x.id);
    const enabled = x.via ? dir.value === x.on : skip.value !== 'skip';
    const toggle = h('label', { class: 'switch' }, h('input', {
      type: 'checkbox', checked: enabled, 'aria-label': `Read ${x.label}`,
      onChange: (e) => (x.via ? touch(ctx, 'dir', x.id, e.target.checked ? x.on : '') : touch(ctx, 'skip', x.id, e.target.checked ? '' : 'skip')),
    }), h('span', { text: enabled ? 'on' : 'off' }));
    toggle.firstChild.indeterminate = skip.mixed || (x.via && dir.mixed);
    const fixedNote = x.via ? h('span', { class: 'muted small', text: `reads ${x.on} through ${model.harnesses.find((p) => p.id === x.via).env}` }) : null;
    const input = x.via ? null : h('input', {
      type: 'text', value: dir.value, placeholder: dir.mixed ? 'differs' : x.default, spellcheck: 'false',
      'aria-label': `${x.label} data folder${x.single ? '' : ' (comma separated list allowed)'}`,
      onInput: (e) => touch(ctx, 'dir', x.id, e.target.value, false), onChange: (e) => touch(ctx, 'dir', x.id, e.target.value),
    });
    const suggest = x.suggest && dir.value !== x.suggest ? h('button', {
      type: 'button', class: 'link small', text: `use ${x.suggest}`, title: x.suggestNote,
      onClick: () => touch(ctx, 'dir', x.id, x.suggest),
    }) : null;
    const atDefault = !dir.mixed && !dir.value && (x.via ? !enabled : enabled) && !skip.mixed;
    return row({
      label: x.label, sub: x.env ?? (x.via ? `via ${model.harnesses.find((p) => p.id === x.via).env}` : ''),
      control: h('div', { class: 'ctl-line' }, x.env || x.via ? toggle : null, input, fixedNote, suggest),
      def: x.default, source: x.verified, atDefault, mixed: dir.mixed || skip.mixed,
      onDefault: () => { touch(ctx, 'dir', x.id, '', false); touch(ctx, 'skip', x.id, '', false); ctx.render(); },
      error: errorOf(`dirs.${x.id}`), field: `dirs.${x.id}`,
    });
  };

  // Add harness: only what the ticked servers' ccusage supports, or a plain message why not.
  const versions = keys.map((k) => ctx.versionOf(k));
  const unknown = versions.some((v) => !v);
  const lowest = unknown ? '' : versions.reduce((a, b) => (versionAtLeast(a, b) ? b : a));
  const rest = model.harnesses.filter((x) => !shown.includes(x));
  const supported = rest.filter((x) => lowest && versionAtLeast(lowest, x.since ?? model.baseVersion));
  const unsupported = rest.filter((x) => !supported.includes(x));
  let adder;
  if (unknown) {
    adder = h('p', { class: 'muted small', text: 'Add harness: the ccusage version of a ticked server is not known yet. Press Refresh or Check for updates first.' });
  } else if (!supported.length) {
    const old = !versionAtLeast(lowest, model.baseVersion);
    adder = h('p', { class: 'muted small', 'data-adder': 'unsupported', text: old
      ? `Add harness: not supported by this ccusage (${lowest}). The harness list here starts at ccusage ${model.baseVersion}. Update ccusage first (Updates, then Update).`
      : `Add harness: every harness this ccusage (${lowest}) can read is already listed above.` });
  } else {
    const pick = h('select', { 'aria-label': 'Harness to add' },
      ...supported.map((x) => h('option', { value: x.id, text: `${x.label} (${x.env})` })),
      ...unsupported.map((x) => h('option', { value: x.id, text: `${x.label}: needs ccusage ${x.since ?? model.baseVersion}`, disabled: true })));
    adder = h('div', { class: 'row', 'data-adder': 'ready' }, pick,
      h('button', { type: 'button', class: 'btn', text: 'Add harness', onClick: () => { draft.added.add(pick.value); ctx.render(); } }),
      h('span', { class: 'muted small', text: 'ccusage reads each harness from its own fixed variable, so only the harnesses it knows can be added; a free-form name or variable would do nothing.' }));
  }

  const lead = h('div', { class: 'row spread' },
    h('h2', { text: many ? `Config for ${infos.length} servers` : `Config for ${ctx.nameOf(keys[0])}` }),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn', onClick: () => ctx.resetAll(), text: 'Reset all', title: 'Every setting back to its default for the ticked servers (not saved until you press Save)' }),
      h('button', { type: 'button', class: 'btn', disabled: state.running, onClick: () => ctx.askToRun('update', ctx.asked(keys)),
        text: `Update ccusage to ${state.config.version}${many ? ` on ${infos.length} servers` : ''}` })));
  const applies = h('p', { class: 'applies' }, h('span', { class: 'label', text: 'Applies to ' }),
    ...keys.map((k) => h('span', { class: 'chip' }, h('span', { text: ctx.nameOf(k) }))),
    h('span', { class: 'muted small', text: 'the servers ticked in the list below' }));

  const text = (kind, label, hint, def) => {
    const v = read(state, kind, '');
    return row({
      label, control: h('input', {
        type: 'text', value: v.value, placeholder: v.mixed ? 'differs' : def, spellcheck: 'false', 'aria-label': label,
        onInput: (e) => touch(ctx, kind, '', e.target.value, false), onChange: (e) => touch(ctx, kind, '', e.target.value),
      }), def: hint, atDefault: !v.mixed && !v.value, mixed: v.mixed,
      onDefault: () => touch(ctx, kind, '', ''), error: errorOf(kind), field: kind,
    });
  };

  const preview = h('div', { class: 'cpreview' });
  const form = h('div', { class: 'cform' },
    h('h3', { text: 'Where ccusage runs' }),
    text('ccusage', 'ccusage command or path', 'the ccusage on the host\'s PATH', infos[0].detected.ccusage || 'ccusage'),
    text('folder', 'Project folder for the terminal', 'any workspace on that host', 'any workspace on this host'),
    h('h3', { text: 'Report options' }),
    ...model.options.map(optionRow),
    h('h3', { text: 'Collectors: one row per harness' }),
    ...shown.map(harnessRow),
    adder,
    h('details', { class: 'notpassed' }, h('summary', { text: 'Fixed by the plugin, and options the plugin does not pass' }),
      h('p', { class: 'hint', text: 'Fixed in every command:' }),
      h('ul', {}, ...model.fixed.map(([word, why]) => h('li', {}, h('code', { text: word }), h('span', { class: 'muted', text: ` ${why}` })))),
      h('p', { class: 'hint', text: 'Not passed:' }),
      h('ul', {}, ...model.notApplicable.map(([word, why]) => h('li', {}, h('code', { text: word }), h('span', { class: 'muted', text: ` ${why}` }))))),
    h('h3', { text: 'Command preview' }),
    preview,
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn primary', 'data-save': '1', disabled: state.running || Object.keys(errors).length > 0, onClick: ctx.saveConfig, text: many ? `Save for ${infos.length} servers` : 'Save' }),
      h('span', { class: 'muted small', text: 'Kept in this plugin\'s own storage on the Orca host, under each server\'s own key. Not secret; never sent anywhere. Used from the next Refresh, Install or Update.' })));
  ctx.state.draft.previewNode = preview;
  paint(ctx, preview);
  return h('section', { class: 'card config' }, lead, applies, state.configNote ? h('p', { class: 'note', text: state.configNote }) : null, form);
}

// The preview block: per server, the env lines and the command, the plugin's own words dimmed.
export function paint(ctx, node) {
  const { state } = ctx;
  const previews = state.draft.previews.length ? state.draft.previews
    : state.config.infos.map((info) => ({ name: ctx.nameOf(info.host), ok: true, preview: info.preview }));
  node.replaceChildren(...previews.map((p) => {
    const names = state.config.infos.length > 1 ? h('div', { class: 'label', text: p.name }) : null;
    const lines = [];
    for (const e of p.preview.env) lines.push(h('div', { class: 'pline' }, h('span', { class: 'penv', text: e.text })));
    lines.push(h('div', { class: 'pline' }, ...p.preview.words.flatMap((w, i) => [
      i ? ' ' : '', h('span', { class: w.fixed ? 'pfixed' : 'pset', text: w.text, title: w.fixed ? 'fixed by the plugin' : 'from Config' })])));
    return h('div', { class: 'pblock' }, names, h('pre', { class: 'code' }, ...lines),
      p.ok === false ? h('p', { class: 'error small', text: Object.values(p.errors ?? {})[0] ?? 'Not valid.' }) : null);
  }), h('p', { class: 'hint', text: 'Dimmed words are fixed by the plugin; the rest comes from Config. Environment lines are set only for the settings above that are not at their default.' }));
  // Errors are shown where they belong without re-drawing the rows, so typing keeps its focus.
  const errors = Object.assign({}, ...state.draft.previews.map((p) => p.errors ?? {}));
  const area = node.closest('.config');
  if (!area) return;
  for (const el of area.querySelectorAll('[data-err]')) {
    const text = errors[el.dataset.err] ?? '';
    el.textContent = text;
    el.hidden = !text;
  }
  const save = area.querySelector('[data-save]');
  if (save) save.disabled = state.running || Object.keys(errors).length > 0;
}

// Every setting of the ticked servers back to its default (stored only when Save is pressed).
export function resetAll(ctx) {
  const { state } = ctx;
  const touched = state.draft.touched;
  touched.set(key('ccusage', ''), '');
  touched.set(key('folder', ''), '');
  for (const o of state.config.model.options) touched.set(key('opt', o.id), o.type === 'bool' ? false : '');
  for (const x of state.config.model.harnesses) {
    touched.set(key('dir', x.id), '');
    touched.set(key('skip', x.id), '');
  }
  state.draft.added.clear();
  state.draft.note = '';
  refreshPreview(ctx);
  ctx.render();
}
