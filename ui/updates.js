// The ccusage versions panel: Check for updates (one npm lookup on the machine running Orca, only
// when the button is pressed), the version of every host with its status, Update and Install on
// one host or on several after one confirmation, and the state of Keep ccusage latest.
import { ago, h } from './dom.js';

export const STATUS = {
  current: ['up to date', 'ok'],
  outdated: ['outdated', 'warn'],
  missing: ['not installed', 'warn'],
  unreachable: ['unreachable', 'bad'],
  '': ['not checked', ''],
};

// ctx: { state, now, nameOf, check, askToRun, setPicked, openConsent, setSetting }
export function updatesPanel(ctx) {
  const { state } = ctx;
  if (!state.updatesOpen) return null;
  const busy = state.running;
  const checking = busy && state.kind === 'check';
  const latest = state.latest;
  const rows = state.known.map((host) => ({ host, info: state.versions.get(host.key) ?? {}, live: state.checkLive.get(host.key) }));
  const outdated = rows.filter(({ info }) => info.status === 'outdated').map(({ host }) => host.key);
  const picked = rows.filter(({ host }) => state.picked.has(host.key)).map(({ host }) => host.key);
  const pickable = rows.filter(({ info }) => ['outdated', 'current', 'missing'].includes(info.status)).map(({ host }) => host.key);
  const allBox = h('input', {
    type: 'checkbox', 'aria-label': 'Select all servers', checked: pickable.length > 0 && pickable.every((key) => state.picked.has(key)),
    disabled: busy || !pickable.length,
    onChange: (e) => ctx.setPicked(e.target.checked ? pickable : []),
  });
  allBox.indeterminate = picked.length > 0 && !pickable.every((key) => state.picked.has(key));

  const checkButton = h('button', {
    type: 'button', class: 'btn primary', disabled: busy, onClick: ctx.check,
    title: 'Asks npm once for the latest ccusage version (npm view ccusage version, run on the machine that runs Orca), then reads each host\'s own version.',
    'aria-busy': checking ? 'true' : null,
  }, h('span', { text: checking ? 'Checking…' : 'Check for updates' }));

  const head = h('div', { class: 'row spread' },
    h('h2', { text: 'ccusage versions' }),
    h('div', { class: 'row' },
      latest ? h('span', { class: 'chip latest' }, h('span', { class: 'muted', text: 'latest on npm' }), h('b', { text: latest.version })) : null,
      h('span', { class: 'muted small', text: latest ? `checked ${ago(latest.at, ctx.now())}` : 'not checked yet' }),
      checkButton));
  const lead = h('p', { class: 'hint', text: latest
    ? 'The latest version comes from one npm lookup made when Check for updates is pressed. Nothing else asks npm, and there is no timer.'
    : 'Press Check for updates to ask npm for the latest version. Nothing else asks npm, and there is no timer.' });

  const actionFor = ({ host, info }) => {
    if (info.status === 'outdated') {
      return h('button', {
        type: 'button', class: 'btn small', disabled: busy, onClick: () => ctx.askToRun('update', [host.key]),
        title: `Update ccusage on ${host.name} after one confirmation`, text: 'Update',
      });
    }
    if (info.status === 'missing') {
      return h('button', {
        type: 'button', class: 'btn small', disabled: busy, onClick: () => ctx.askToRun('install', [host.key]),
        title: `Install ccusage on ${host.name} after one confirmation`, text: 'Install',
      });
    }
    return null;
  };

  const table = rows.length ? h('table', { class: 'versions' },
    h('thead', {}, h('tr', {}, h('th', {}, allBox), h('th', { text: 'Host' }), h('th', { text: 'Installed' }), h('th', { text: 'Latest' }),
      h('th', { text: 'Status' }), h('th', { text: '' }))),
    h('tbody', {}, ...rows.map((row) => {
      const { host, info, live } = row;
      const [text, tone] = STATUS[info.status ?? ''] ?? STATUS[''];
      const running = checking && live && (live.state === 'running' || live.state === 'waiting');
      const box = h('input', {
        type: 'checkbox', 'aria-label': `Select ${host.name}`, checked: state.picked.has(host.key),
        disabled: busy || !pickable.includes(host.key),
        onChange: (e) => {
          const next = new Set(state.picked);
          if (e.target.checked) next.add(host.key);
          else next.delete(host.key);
          ctx.setPicked([...next]);
        },
      });
      return h('tr', { 'data-host': host.name },
        h('td', {}, box),
        h('td', { class: 'name', text: host.name }),
        h('td', { class: 'mono', text: info.version || '—' }),
        h('td', { class: 'mono', text: latest?.version ?? '—' }),
        h('td', {}, h('span', { class: `status ${tone}`, text: running ? 'checking…' : text, title: info.message || null }),
          info.status === 'unreachable' && info.message ? h('div', { class: 'muted small', text: info.message }) : null),
        h('td', { class: 'act' }, actionFor(row)));
    }))) : h('p', { class: 'muted', text: 'Refresh once so the hosts are listed.' });

  const foot = h('div', { class: 'row' },
    h('button', {
      type: 'button', class: 'btn primary', disabled: busy || !outdated.length,
      title: outdated.length ? `Update ${outdated.map(ctx.nameOf).join(', ')} after one confirmation` : 'No host is outdated',
      onClick: () => ctx.askToRun('update', outdated),
    }, h('span', { text: `Update all outdated (${outdated.length})` })),
    h('button', {
      type: 'button', class: 'btn', disabled: busy || !picked.length,
      title: 'Update ccusage on the ticked servers',
      onClick: () => ctx.askToRun('update', picked),
    }, h('span', { text: `Update selected (${picked.length})` })),
    h('span', { class: 'muted small', text: 'A host that is already at the latest version is not changed.' }));

  const keep = state.keepLatest;
  const decided = state.consent?.decided?.length ?? 0;
  const allowed = state.consent?.allowed?.length ?? 0;
  const keepLine = h('div', { class: 'keep row' },
    h('span', { class: 'label', text: 'Keep ccusage latest' }),
    h('span', { class: keep ? 'status ok' : 'status', text: keep ? 'on' : 'off' }),
    h('span', { class: 'muted small', text: !keep ? 'Refresh never changes a host.'
      : decided ? `${allowed} of ${decided} asked host${decided === 1 ? '' : 's'} allowed. Installs the Checked version, at most once per host every ${state.everyHours} hours.`
        : 'Not asked yet: the first Refresh shows the hosts and the exact command first.' }),
    h('button', { type: 'button', class: 'btn small', disabled: busy || !keep || !latest, onClick: ctx.openConsent, text: 'Change…',
      title: latest ? 'Choose which hosts Keep ccusage latest may update' : 'Press Check for updates first' }));

  return h('section', { class: 'card updates' }, head, lead, table, foot, keepLine,
    state.checkNote ? h('p', { class: 'note error', role: 'alert', text: state.checkNote }) : null);
}

// The one-time consent. ctx: { state, saveConsent, closeConsent }; state.consent.ask is the worker's
// answer: { token, version, items: [{ key, name, allowed, command }], everyHours }.
export function consentDialog(ctx) {
  const ask = ctx.state.consentAsk;
  if (!ask) return null;
  // One command block when every host gets the same one, else one per host.
  const same = ask.items.every((item) => item.command === ask.items[0].command);
  const boxes = ask.items.map((item) => {
    const box = h('input', { type: 'checkbox', checked: ctx.state.consentTicks.has(item.key), 'aria-label': `Allow ${item.name}`,
      onChange: (e) => {
        if (e.target.checked) ctx.state.consentTicks.add(item.key);
        else ctx.state.consentTicks.delete(item.key);
      } });
    return h('div', { class: same ? 'dtick' : 'dhost' },
      h('label', { class: 'check' }, box, h('span', { class: 'name', text: item.name })),
      same ? null : h('pre', { class: 'code', text: item.command }));
  });
  if (same) {
    const ticks = boxes.splice(0, boxes.length);
    boxes.push(h('div', { class: 'label', text: 'Hosts (tick the ones it may update)' }), h('div', { class: 'row' }, ...ticks),
      h('div', { class: 'label', text: 'The command each ticked host runs, with the exact version' }),
      h('pre', { class: 'code', text: ask.items[0].command }));
  }
  return h('div', { class: 'scrim' },
    h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Keep ccusage latest' },
      h('h2', { class: 'dtitle', text: 'Keep ccusage latest: update these hosts without asking each time?' }),
      h('p', { class: 'muted', text: `Refresh then installs ccusage ${ask.version} (the version the last Check for updates returned, never an unpinned latest) on each ticked host that is behind, with the command below, at most once per host every ${ask.everyHours} hours. `
        + 'A failed update never stops the load; the result carries the "outdated" note. Untick a host to leave it alone. A host that appears later asks again. You can turn this off with the Keep ccusage latest switch.' }),
      ...boxes,
      h('div', { class: 'row end' },
        ask.forRefresh ? h('button', { type: 'button', class: 'btn', text: 'Not now, just Refresh', onClick: () => ctx.closeConsent(true) }) : null,
        h('button', { type: 'button', class: 'btn', text: 'Cancel', onClick: () => ctx.closeConsent(false) }),
        h('button', { type: 'button', class: 'btn primary', text: ask.forRefresh ? 'Save and Refresh' : 'Save', onClick: ctx.saveConsent }))));
}
