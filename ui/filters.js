// The three ways to choose what the charts and totals show: which hosts (a dropdown of checkboxes
// with a search box and chips), which range (presets and a custom from-to), and which legend series.
// All three are view filters. They run nothing and never change what Install, Update or Config
// touch: that is the ticked servers in the list below.
import { h } from './dom.js';
import { PRESETS, checkRange, rangeText } from './group.js';

const ICON_CHEVRON = 'M6 9l6 6 6-6';
const ICON_X = 'M18 6L6 18 M6 6l12 12';
const icon = (path, cls) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
};

// ---- hosts ----

// ctx: { state, render, save, nameOf, tone }. state.filter is null (every host) or a list of keys.
export function hostFilter(ctx) {
  const { state } = ctx;
  const keys = state.known.map((host) => host.key);
  const chosen = state.filter === null ? keys : state.filter.filter((key) => keys.includes(key));
  const set = (next) => {
    const all = next.length === keys.length && keys.every((key) => next.includes(key));
    state.filter = all ? null : keys.filter((key) => next.includes(key));
    ctx.save({ hosts: state.filter });
    ctx.render();
  };
  const toggle = (key, on) => set(on ? [...chosen, key] : chosen.filter((k) => k !== key));
  const chip = (key) => h('span', { class: 'chip' },
    h('span', { class: `swatch ${ctx.tone(ctx.nameOf(key))}`, 'aria-hidden': 'true' }),
    h('span', { text: ctx.nameOf(key) }),
    h('button', {
      type: 'button', class: 'chip-x', 'aria-label': `Remove ${ctx.nameOf(key)} from the filter`,
      onClick: (e) => { e.stopPropagation(); toggle(key, false); },
    }, icon(ICON_X, 'ico')));
  const trigger = h('div', {
    class: 'hf-trigger', role: 'combobox', tabindex: '0', 'aria-haspopup': 'listbox', 'aria-expanded': state.menu.hosts ? 'true' : 'false',
    'aria-label': 'Hosts shown in the charts and totals',
    onClick: () => { state.menu = { ...state.menu, hosts: !state.menu.hosts, range: false, split: false, search: '' }; ctx.render(); },
    onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } },
  },
  !keys.length ? h('span', { class: 'muted', text: 'Refresh to list the hosts' })
    : state.filter === null ? h('span', { class: 'chip all' }, h('span', { text: `All hosts (${keys.length})` }))
      : chosen.length ? chosen.map(chip) : h('span', { class: 'muted', text: 'No host selected' }),
  icon(ICON_CHEVRON, 'ico chev'));
  const field = h('div', { class: 'field hostfilter' }, h('span', { class: 'label', text: 'Hosts' }), trigger);
  if (state.menu.hosts && keys.length) field.append(hostMenu(ctx, keys, chosen, toggle, set));
  return field;
}

function hostMenu(ctx, keys, chosen, toggle, set) {
  const { state } = ctx;
  const needle = state.menu.search.trim().toLowerCase();
  const shown = keys.filter((key) => ctx.nameOf(key).toLowerCase().includes(needle));
  const all = h('input', { type: 'checkbox', checked: chosen.length === keys.length, 'aria-label': 'All hosts' });
  all.indeterminate = chosen.length > 0 && chosen.length < keys.length;
  all.addEventListener('change', () => set(all.checked ? keys : []));
  const search = h('input', {
    type: 'search', class: 'hf-search', placeholder: 'Search hosts', value: state.menu.search, 'aria-label': 'Search hosts',
    onInput: (e) => {
      state.menu = { ...state.menu, search: e.target.value };
      ctx.render();
      const again = ctx.root.querySelector('.hf-search');
      again?.focus();
      again?.setSelectionRange(again.value.length, again.value.length);
    },
  });
  setTimeout(() => { if (!needle) search.focus(); }, 0);
  return h('div', { class: 'hf-menu card', role: 'listbox', 'aria-multiselectable': 'true', onClick: (e) => e.stopPropagation() },
    search,
    h('label', { class: 'check hf-all' }, all, h('span', { text: `All hosts (${keys.length})` })),
    h('ul', { class: 'hf-list' }, ...(shown.length ? shown : []).map((key) => {
      const box = h('input', { type: 'checkbox', checked: chosen.includes(key), 'aria-label': ctx.nameOf(key) });
      box.addEventListener('change', () => toggle(key, box.checked));
      return h('li', { role: 'option', 'aria-selected': chosen.includes(key) ? 'true' : 'false' },
        h('label', { class: 'check' }, box, h('span', { class: `swatch ${ctx.tone(ctx.nameOf(key))}`, 'aria-hidden': 'true' }), h('span', { text: ctx.nameOf(key) })));
    }), shown.length ? null : h('li', { class: 'muted small', text: 'No host matches.' })),
    h('p', { class: 'hint hf-note', text: 'This only filters the charts and totals. Install, Update and Config touch the servers you tick in the list below.' }));
}

// ---- range ----

// ctx: { state, render, save, today }. state.ranges[view] is a preset or { from, to }.
export function rangePicker(ctx) {
  const { state } = ctx;
  const view = state.view;
  const range = state.ranges[view];
  const custom = typeof range === 'object';
  const label = custom ? 'Custom' : PRESETS.find(([id]) => id === range)[1];
  const pick = (next) => {
    state.ranges = { ...state.ranges, [view]: next };
    state.menu = { ...state.menu, range: false };
    state.limit = 100;
    ctx.save({ ranges: { [view]: next } });
    ctx.render();
  };
  const trigger = h('button', {
    type: 'button', class: 'btn select', 'aria-haspopup': 'dialog', 'aria-expanded': state.menu.range ? 'true' : 'false',
    onClick: () => {
      const seed = custom ? range : { from: '', to: ctx.today };
      state.menu = { ...state.menu, range: !state.menu.range, hosts: false, split: false, draft: { ...seed, error: '' } };
      ctx.render();
    },
  }, h('span', { text: label }), h('span', { class: 'muted small', text: rangeText(range, ctx.today) }), icon(ICON_CHEVRON, 'ico chev'));
  const field = h('div', { class: 'field rangepick' }, h('span', { class: 'label', text: 'Range' }), trigger);
  if (state.menu.range) {
    const draft = state.menu.draft;
    const date = (name, text) => h('label', { class: 'field' }, h('span', { class: 'label', text }),
      h('input', {
        type: 'date', value: draft[name], 'aria-label': `${text} date`,
        onChange: (e) => { state.menu.draft = { ...state.menu.draft, [name]: e.target.value, error: '' }; },
      }));
    field.append(h('div', { class: 'rp-menu card', role: 'dialog', 'aria-label': 'Range', onClick: (e) => e.stopPropagation() },
      h('ul', { class: 'rp-presets' }, ...PRESETS.map(([id, text]) => h('li', {},
        h('button', { type: 'button', class: 'rp-item', 'aria-pressed': range === id ? 'true' : 'false', onClick: () => pick(id) },
          h('span', { text }), h('span', { class: 'muted small', text: rangeText(id, ctx.today) }))))),
      h('div', { class: 'rp-custom' },
        h('div', { class: 'label', text: 'Custom range' }),
        h('div', { class: 'row' }, date('from', 'From'), date('to', 'To'),
          h('button', {
            type: 'button', class: 'btn primary',
            onClick: () => {
              const { from, to } = state.menu.draft;
              const checked = checkRange(from, to);
              if (checked.ok) pick(checked.range);
              else { state.menu.draft = { ...state.menu.draft, error: checked.error }; ctx.render(); }
            },
          }, h('span', { text: 'Apply' }))),
        draft.error ? h('p', { class: 'error small', role: 'alert', text: draft.error }) : null,
        h('p', { class: 'hint', text: `Days in your local time zone (today is ${ctx.today}). ${view === 'sessions' ? 'Sessions keeps its own range.' : `${view[0].toUpperCase()}${view.slice(1)} keeps its own range.`}` }))));
  }
  return field;
}

// ---- legend ----

// ctx: { state, render, save, colour }; stack comes from stackBy. A click isolates one series (a
// second click on it brings all back); ctrl, shift or the checkbox add or remove one; "only" isolates;
// All and None. The choice is stored per Group by, in the plugin's storage. A switched-off series
// keeps its colour.
export function legend(ctx, stack) {
  const { state } = ctx;
  if (stack.series.length < 2) return null;
  const on = stack.selected;
  const isOn = (name) => !on || on.has(name);
  const store = (names) => {
    const next = names && names.length === stack.series.length ? null : names;
    state.legend = { ...state.legend, [state.by]: next };
    ctx.save({ legend: { [state.by]: next } });
    ctx.render();
  };
  const current = () => stack.series.filter(isOn);
  const toggle = (name) => store(isOn(name) ? current().filter((n) => n !== name) : stack.series.filter((n) => n === name || isOn(n)));
  const only = (name) => store(on && on.size === 1 && on.has(name) ? null : [name]);
  const items = stack.series.map((name) => {
    const box = h('input', { type: 'checkbox', checked: isOn(name), 'aria-label': `Show ${name}` });
    box.addEventListener('change', () => toggle(name));
    const text = name === stack.series.find((s) => s === 'Other') ? `Other (${stack.folded.length})` : name;
    return h('span', { class: 'item', 'data-on': isOn(name) ? '1' : '0', title: stack.folded.length && name === 'Other' ? stack.folded.join(', ') : name },
      box,
      h('button', {
        type: 'button', class: 'name',
        title: 'Click: only this one, again: all. Ctrl or Shift + click: add or remove.',
        onClick: (e) => (e.ctrlKey || e.shiftKey || e.metaKey ? toggle(name) : only(name)),
      }, h('span', { class: `swatch ${ctx.colour(name, stack.series)}`, 'aria-hidden': 'true' }), h('span', { class: 'text', text })),
      h('button', { type: 'button', class: 'only', 'aria-label': `Only ${name}`, text: 'only', onClick: () => only(name) }));
  });
  return h('div', { class: 'legend', role: 'group', 'aria-label': 'Series shown' },
    h('div', { class: 'legend-tools' },
      h('span', { class: 'muted small', text: `${current().length} of ${stack.series.length} shown` }),
      h('button', { type: 'button', class: 'link', text: 'All', onClick: () => store(null) }),
      h('button', { type: 'button', class: 'link', text: 'None', onClick: () => store([]) })),
    h('div', { class: 'legend-items' }, ...items));
}
