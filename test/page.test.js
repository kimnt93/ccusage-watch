// The page in a headless Chrome, with the demo stand-in for Orca's bridge (scripts/shots.js): the
// Hosts filter, the legend, the range picker, Check for updates, the one-time consent, Update all,
// the Config rows, Add harness and the Merged or Raw names. Fake data only; nothing is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { page } from '../scripts/build.js';
import { demoState } from '../scripts/demo.js';
import { stubScript } from '../scripts/shots.js';
import { createService } from '../lib/service.js';
import { findChrome, scratch } from './helpers.js';

const run = promisify(execFile);
const THEME = { theme: 'light' };

// The worker's own config.preview over a local socket, for the page's Config rows to ask.
async function previewServer(t) {
  const service = createService();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      const answer = await service.configPreview(JSON.parse(body));
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); service.close(); });
  return `http://127.0.0.1:${server.address().port}/`;
}

// Runs steps in the page, then the probe (a function body run in the page that marks results into
// document.body.dataset), and returns what was marked. `before` runs ahead of the page's own code.
async function drive(t, shot, probe, wait = 2500, before = '') {
  const chrome = findChrome();
  if (!chrome) return null;
  const data = demoState();
  const dir = scratch(t);
  const file = join(dir, 'page.html');
  const tail = `<script>
${before}
const mark = (k, v) => { document.body.dataset[k] = String(v); };
const all = (s) => [...document.querySelectorAll(s)];
const q = (s) => document.querySelector(s);
const button = (text) => all('button').find((b) => b.textContent.trim().startsWith(text));
addEventListener('error', (e) => mark('pageError', e.message + ' @' + e.lineno));
const calls = (name) => window.calls.filter(([n]) => n === name).map(([, i]) => i);
addEventListener('load', () => setTimeout(async () => { try { await (async () => { ${probe} })(); } catch (e) { mark('error', e.message + ' @' + String(e.stack).split('\\n').slice(1, 3).join(' ')); } mark('done', 1); }, ${wait}));
</script>`;
  const previewUrl = shot.config ? await previewServer(t) : undefined;
  writeFileSync(file, page().replace('<head>', `<head>\n${stubScript(data, { ...THEME, ...shot, previewUrl })}${tail}`));
  const { stdout: dom } = await run(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=12000', '--dump-dom', `file://${file}`],
    { encoding: 'utf8', timeout: 90_000, maxBuffer: 64 * 1024 * 1024 });
  const get = (k) => dom.match(new RegExp(`data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}="([^"]*)"`))?.[1]?.replaceAll('&quot;', '"').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>');
  assert.equal(get('done'), '1', `the probe ran to its end (${get('error') ?? 'no error'})`);
  assert.equal(get('pageError'), undefined, 'the page threw nothing');
  assert.equal(get('error'), undefined);
  return get;
}

const REFRESH = [{ btn: 'Refresh', wait: 400 }];
const skipNoChrome = (t) => { if (!findChrome()) t.skip('no headless Chrome'); return !findChrome(); };

test('the Hosts filter: checkboxes, search, All and chips narrow the charts and totals, and never what Update touches', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, steps: [...REFRESH, { tick: 'pc-2' }, { click: '.hf-trigger' }] }, `
    const tokens = () => q('.stat .value').textContent;
    mark('allTokens', tokens());
    mark('trigger', q('.hf-trigger').textContent);
    mark('menu', all('.hf-list li').map((li) => li.textContent).join('|'));
    q('.hf-search').value = '4';
    q('.hf-search').dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 100));
    mark('searched', all('.hf-list li').map((li) => li.textContent).join('|'));
    mark('focus', document.activeElement === q('.hf-search'));
    q('.hf-search').value = '';
    q('.hf-search').dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 100));
    q('.hf-list input[aria-label="pc-3"]').click();
    q('.hf-list input[aria-label="pc-6"]').click();
    await new Promise((r) => setTimeout(r, 100));
    mark('chips', all('.hf-trigger .chip').map((c) => c.textContent).join('|'));
    mark('someTokens', tokens());
    mark('legend', all('.legend .item .text').map((c) => c.textContent).join('|'));
    mark('allBoxIndeterminate', q('.hf-all input').indeterminate);
    mark('picked', all('.servers .host').filter((li) => li.querySelector('input').checked).map((li) => li.querySelector('.name').textContent).join('|'));
    mark('saved', JSON.stringify(calls('settings.set').filter((c) => 'hosts' in c).at(-1)));
    q('.chip-x').click();
    await new Promise((r) => setTimeout(r, 100));
    mark('afterX', all('.hf-trigger .chip').map((c) => c.textContent).join('|'));
    q('.hf-all input').click();
    await new Promise((r) => setTimeout(r, 100));
    mark('all', q('.hf-trigger').textContent + '/' + tokens());
    q('.hf-all input').click();
    await new Promise((r) => setTimeout(r, 100));
    mark('none', q('.hf-trigger').textContent + '/' + q('.empty-state')?.textContent);
    q('.hf-all input').click();
    await new Promise((r) => setTimeout(r, 100));
    mark('allAgain', q('.hf-trigger').textContent + '/' + tokens());
    mark('refreshes', calls('refresh').length);
    document.body.click();
    await new Promise((r) => setTimeout(r, 50));
    mark('closed', !q('.hf-menu'));
    mark('stillPicked', all('.servers .host').filter((li) => li.querySelector('input').checked).length);
  `, 3000);
  assert.match(get('trigger'), /All hosts \(6\)/);
  assert.equal(get('menu'), 'pc-1|pc-2|pc-3|pc-4|pc-5|pc-6');
  assert.equal(get('searched'), 'pc-4');
  assert.equal(get('focus'), 'true', 'typing in the search keeps the focus');
  assert.equal(get('chips'), 'pc-1|pc-2|pc-4|pc-5', 'a chip per chosen host');
  assert.notEqual(get('someTokens'), get('allTokens'), 'the totals follow the filter');
  assert.equal(get('legend'), 'pc-1|pc-2', 'only hosts with data are series');
  assert.equal(get('allBoxIndeterminate'), 'true');
  assert.equal(get('picked'), 'pc-2', 'the Update selection did not move');
  assert.deepEqual(JSON.parse(get('saved')), { hosts: ['local:local', 'environment:demo-pc-2', 'environment:demo-pc-4', 'environment:demo-pc-5'] });
  assert.equal(get('afterX'), 'pc-2|pc-4|pc-5', 'the chip x removes one host');
  assert.match(get('none'), /^No host selected\/No host is selected in the Hosts filter/);
  assert.match(get('all'), /^All hosts \(6\)\//, 'All from a partial choice picks every host');
  assert.equal(get('allAgain').split('/')[1], get('all').split('/')[1]);
  assert.equal(get('refreshes'), '1', 'the filter never reloads anything');
  assert.equal(get('closed'), 'true', 'a click outside closes the menu');
  assert.equal(get('stillPicked'), '1');
});

test('the legend: click isolates, ctrl or the checkbox add, only, All and None; totals and tooltip follow; kept per Group by', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, settings: { by: 'model' }, steps: REFRESH }, `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const cost = () => q('.stat:nth-child(2) .value').textContent;
    const on = () => all('.legend .item').filter((i) => i.dataset.on === '1').map((i) => i.querySelector('.text').textContent).sort();
    const label = (n) => all('.legend .name').find((b) => b.textContent.trim().startsWith(n));
    const colours = () => all('.legend .item .swatch').map((s) => s.className).join('|');
    mark('allCost', cost());
    mark('start', on().length + '/' + all('.legend .item').length);
    mark('colours', colours());
    label('claude-sonnet').click();
    await wait(100);
    mark('isolated', on().join('|'));
    mark('isoCost', cost());
    mark('sameColours', colours() === q('body').dataset.colours);
    label('glm').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    label('[pi] qwen').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await wait(100);
    mark('three', on().join('|'));
    q('.legend input[aria-label="Show glm-4.6"]').click();
    await wait(100);
    mark('twoLeft', on().join('|'));
    q('.bars .col').dispatchEvent(new MouseEvent('mouseenter'));
    mark('tooltipNames', all('.tooltip .tt-name').map((n) => n.textContent.trim()).join('|'));
    mark('saved', JSON.stringify(calls('settings.set').filter((c) => 'legend' in c).at(-1)));
    all('.legend .only').find((b) => b.getAttribute('aria-label') === 'Only glm-4.6').click();
    await wait(100);
    mark('only', on().join('|'));
    all('.legend .only').find((b) => b.getAttribute('aria-label') === 'Only glm-4.6').click();
    await wait(100);
    mark('onlyAgain', on().length);
    all('.legend-tools .link').find((b) => b.textContent === 'None').click();
    await wait(100);
    mark('none', on().length + '/' + q('.stat .value').textContent);
    all('.legend-tools .link').find((b) => b.textContent === 'All').click();
    await wait(100);
    mark('allAgain', on().length + '/' + cost());
    label('claude-sonnet').click();
    await wait(100);
    button('Harness').click();
    await wait(100);
    mark('harness', all('.legend .item').filter((i) => i.dataset.on === '1').length + '/' + all('.legend .item').length);
    button('Model').click();
    await wait(100);
    mark('modelKept', on().join('|'));
  `, 3000);
  assert.equal(get('start').split('/')[0], get('start').split('/')[1], 'every series is on at first');
  assert.equal(get('isolated'), 'claude-sonnet-4-5');
  assert.notEqual(get('isoCost'), get('allCost'));
  assert.equal(get('three'), ['claude-sonnet-4-5', 'glm-4.6', '[pi] qwen3-coder'].sort().join('|'), 'ctrl and shift add');
  assert.equal(get('twoLeft'), ['claude-sonnet-4-5', '[pi] qwen3-coder'].sort().join('|'), 'the checkbox removes one');
  assert.deepEqual(get('tooltipNames').split('|').sort(), ['claude-sonnet-4-5', '[pi] qwen3-coder'].sort(), 'the tooltip lists only what is chosen');
  assert.deepEqual(JSON.parse(get('saved')).legend.model.sort(), ['claude-sonnet-4-5', '[pi] qwen3-coder'].sort());
  assert.equal(get('only'), 'glm-4.6');
  assert.equal(get('onlyAgain'), get('start').split('/')[1], 'only on the only one brings all back');
  assert.match(get('none'), /^0\/0$|^0\/0\.?0*$/);
  assert.equal(get('allAgain').split('/')[1], get('allCost'));
  assert.equal(get('harness').split('/')[0], get('harness').split('/')[1], 'each Group by has its own choice');
  assert.equal(get('modelKept'), 'claude-sonnet-4-5', 'and keeps it');
});

test('ranges: a default per view, presets, and a custom from-to that is checked before it is used', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, steps: REFRESH }, `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const range = () => q('.rangepick .btn span').textContent;
    const tab = (n) => all('.tabs button').find((b) => b.textContent === n);
    const out = [];
    for (const n of ['Daily', 'Weekly', 'Monthly', 'Sessions']) { tab(n).click(); await wait(80); out.push(n + '=' + range()); }
    mark('defaults', out.join('|'));
    tab('Daily').click();
    await wait(80);
    const tokens = () => q('.stat .value').textContent;
    const before = tokens();
    q('.rangepick .btn').click();
    await wait(80);
    mark('presets', all('.rp-item span:first-child').map((s) => s.textContent).join('|'));
    all('.rp-item').find((b) => b.textContent.startsWith('Last 7 days')).click();
    await wait(100);
    mark('seven', range() + '/' + (tokens() !== before));
    mark('saved7', JSON.stringify(calls('settings.set').filter((c) => 'ranges' in c).at(-1)));
    q('.rangepick .btn').click();
    await wait(80);
    const set = (label, value) => { const el = q('input[aria-label="' + label + ' date"]'); el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };
    set('From', '2026-11-30'); set('To', '2026-11-01');
    button('Apply').click();
    await wait(80);
    mark('badOrder', q('.rp-custom [role=alert]')?.textContent ?? 'none');
    mark('menuStaysOpen', Boolean(q('.rp-menu')));
    const sets = calls('settings.set').filter((c) => 'ranges' in c).length;
    set('From', '2026-11-01'); set('To', '2026-11-30');
    button('Apply').click();
    await wait(100);
    mark('custom', range() + '/' + !q('.rp-menu'));
    mark('savedCustom', JSON.stringify(calls('settings.set').filter((c) => 'ranges' in c).at(-1)));
    mark('refusedSaved', sets);
    tab('Weekly').click();
    await wait(80);
    mark('weeklyKept', range());
    tab('Daily').click();
    await wait(80);
    mark('dailyKept', range());
  `, 3500);
  assert.equal(get('defaults'), 'Daily=Last 30 days|Weekly=Last 120 days|Monthly=All time|Sessions=All time');
  assert.equal(get('presets'), 'Last 7 days|Last 30 days|Last 90 days|Last 120 days|Last year|All time');
  assert.equal(get('seven'), 'Last 7 days/true');
  assert.deepEqual(JSON.parse(get('saved7')), { ranges: { daily: '7d' } });
  assert.equal(get('badOrder'), 'The from date must be on or before the to date.');
  assert.equal(get('menuStaysOpen'), 'true');
  assert.equal(get('refusedSaved'), '1', 'a bad range is never saved');
  assert.equal(get('custom'), 'Custom/true');
  assert.deepEqual(JSON.parse(get('savedCustom')), { ranges: { daily: { from: '2026-11-01', to: '2026-11-30' } } });
  assert.equal(get('weeklyKept'), 'Last 120 days', 'each view keeps its own range');
  assert.equal(get('dailyKept'), 'Custom');
});

test('Check for updates lists every host; Update all outdated confirms once with every host and runs once', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { steps: [...REFRESH, { btn: 'Updates', wait: 200 }] }, `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    mark('beforeCheck', all('.versions tbody tr').map((r) => r.cells[1].textContent + ':' + r.cells[4].textContent).join('|'));
    mark('noNpm', calls('check').length);
    button('Check for updates').click();
    await wait(60);
    mark('busy', all('button').filter((b) => b.disabled).length > 3);
    mark('checkingLabel', button('Checking')?.textContent ?? 'none');
    await wait(1500);
    mark('table', all('.versions tbody tr').map((r) => [...r.cells].slice(1, 5).map((c) => c.textContent.trim()).join(' ')).join('|'));
    mark('latest', q('.chip.latest')?.textContent);
    mark('allOutdated', button('Update all outdated')?.textContent);
    mark('rowButtons', all('.versions tbody tr').map((r) => r.querySelector('.act button')?.textContent ?? '-').join(','));
    button('Update all outdated').click();
    await wait(200);
    mark('asked', JSON.stringify(calls('preview').at(-1)));
    mark('dialog', q('.dialog .dtitle')?.textContent);
    mark('dhosts', all('.dialog .dhost .name').map((n) => n.textContent).join('|'));
    mark('dcmd', q('.dialog pre')?.textContent.includes("'ccusage@20.1.3'"));
    mark('early', calls('run').length);
    button('Confirm').click();
    await wait(300);
    mark('runs', JSON.stringify(calls('run')));
    mark('lines', all('.batch .result').map((li) => li.querySelector('.name').textContent + '=' + li.querySelector('.badge').textContent).join('|'));
    mark('disabled', ['Refresh', 'Check for updates', 'Update all outdated', 'Update selected'].map((n) => button(n)?.disabled).join(','));
    mark('cancel', button('Cancel') ? 'yes' : 'no');
  `, 3500);
  assert.equal(get('noNpm'), '0', 'opening the panel asks npm for nothing');
  assert.match(get('beforeCheck'), /pc-1:not checked/);
  assert.match(get('busy'), /true/);
  assert.equal(get('checkingLabel'), 'Checking…');
  assert.equal(get('table'), 'pc-1 20.1.3 20.1.3 up to date|pc-2 20.0.49 20.1.3 outdated|pc-3 20.0.30 20.1.3 outdated|pc-4 — 20.1.3 not installed|pc-5 — 20.1.3 unreachablepc-5 did not answer in time (60 s)|pc-6 20.0.49 20.1.3 outdated');
  assert.match(get('latest'), /20\.1\.3/);
  assert.equal(get('allOutdated'), 'Update all outdated (3)');
  assert.equal(get('rowButtons'), '-,Update,Update,Install,-,Update');
  assert.equal(get('asked'), '{"kind":"update","hosts":["environment:demo-pc-2","environment:demo-pc-3","environment:demo-pc-6"]}');
  assert.match(get('dialog'), /^Update ccusage 20\.1\.3 on 3 hosts\?$/);
  assert.equal(get('dhosts'), 'pc-2|pc-3|pc-6');
  assert.equal(get('dcmd'), 'true', 'the exact command with the pinned version');
  assert.equal(get('early'), '0', 'nothing runs before Confirm');
  assert.equal(get('runs'), '[{"token":"demo"}]', 'one confirmation for the batch');
  assert.equal(get('lines'), 'pc-2=done|pc-3=running|pc-6=failed', 'a line per host');
  assert.equal(get('disabled'), 'true,true,true,true', 'every button is off while it runs');
  assert.equal(get('cancel'), 'yes');
});

test('Keep ccusage latest asks once with the hosts and the exact command, each ticked; Not now saves nothing', async (t) => {
  if (skipNoChrome(t)) return;
  const asked = await drive(t, { checked: true, consentNeeded: true, steps: [{ btn: 'Refresh', wait: 300 }] }, `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    mark('dialog', q('.dialog .dtitle')?.textContent);
    mark('ticks', all('.dialog .dtick input').map((i) => i.getAttribute('aria-label') + ':' + i.checked).join('|'));
    mark('command', q('.dialog pre')?.textContent.split('\\n').filter((l) => l.startsWith('npm')).join(' / '));
    mark('refreshedEarly', calls('refresh').length);
    all('.dialog .dtick input')[1].click();
    button('Save and Refresh').click();
    await wait(400);
    mark('saved', JSON.stringify(calls('consent.save')));
    mark('refreshed', calls('refresh').length);
    mark('closed', !q('.dialog'));
  `, 2500);
  assert.match(asked('dialog'), /^Keep ccusage latest: update these hosts without asking each time\?/);
  assert.equal(asked('ticks'), 'Allow pc-1:true|Allow pc-2:true|Allow pc-3:true|Allow pc-6:true', 'ticked by default, every host listed');
  assert.equal(asked('command'), "npm install -g 'ccusage@20.1.3' / npm install -g --prefix \"$HOME/.local\" 'ccusage@20.1.3'");
  assert.equal(asked('refreshedEarly'), '0', 'nothing loads before the answer');
  assert.deepEqual(JSON.parse(asked('saved')), [{ token: 'c1', allowed: ['local:local', 'environment:demo-pc-3', 'environment:demo-pc-6'] }]);
  assert.equal(asked('refreshed'), '1');
  assert.equal(asked('closed'), 'true');

  const notNow = await drive(t, { checked: true, consentNeeded: true, steps: [{ btn: 'Refresh', wait: 300 }, { btn: 'Not now', wait: 300 }] }, `
    mark('saves', calls('consent.save').length);
    mark('refreshed', calls('refresh').length);
    mark('again', calls('consent.get').length);
  `, 2000);
  assert.equal(notNow('saves'), '0', 'nothing is stored, so it asks again next time');
  assert.equal(notNow('refreshed'), '1');

  const off = await drive(t, { checked: true, consentNeeded: false, steps: [{ btn: 'Refresh', wait: 300 }] }, `
    mark('dialog', Boolean(q('.dialog')));
    mark('refreshed', calls('refresh').length);
  `, 1500);
  assert.equal(off('dialog'), 'false', 'no dialog when there is nothing to ask');
  assert.equal(off('refreshed'), '1');
});

test('the result of an outdated host carries the note; an up-to-date host does not', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, steps: REFRESH }, `
    mark('notes', all('[data-outdated]').map((n) => n.dataset.outdated).join('|'));
    mark('text', q('[data-outdated]')?.textContent);
    mark('badges', all('.host').map((li) => li.querySelector('.name').textContent + ':' + Boolean(li.querySelector('.badge.warn'))).join('|'));
    mark('unknownNote', document.body.textContent.includes('placeholder names'));
  `, 1500);
  assert.equal(get('notes'), 'pc-2|pc-3|pc-6');
  assert.match(get('text'), /outdated ccusage: models may show as placeholder/);
  assert.match(get('badges'), /pc-1:false\|pc-2:true/);
  assert.equal(get('unknownNote'), 'true');
  const filtered = await drive(t, { checked: true, steps: [...REFRESH, { click: '.hf-trigger' }, { hostbox: 'pc-2' }, { hostbox: 'pc-3' }, { hostbox: 'pc-6' }] }, `
    mark('notes', all('[data-outdated]').length);
  `, 1500);
  assert.equal(filtered('notes'), '0', 'a host that is filtered out adds no note');
});

test('Config: every setting shows its default, Use default and Reset all work, and the preview follows the rows', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, config: true, steps: [...REFRESH, { tick: 'pc-1' }, { btn: 'Config', wait: 500 }] }, `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const rows = () => all('.crow');
    const row = (title) => rows().find((r) => r.querySelector('.ctitle').firstChild.textContent === title);
    const preview = () => all('.cpreview .pline').map((l) => l.textContent).join('\\n');
    mark('applies', all('.applies .chip').map((c) => c.textContent).join('|'));
    mark('allHaveDefault', rows().every((r) => r.querySelector('.cdef').textContent.startsWith('Default: ')));
    mark('rowCount', rows().length);
    mark('tzChanged', row('Timezone').dataset.atDefault + '/' + row('Timezone').querySelector('input').value);
    mark('sinceDefault', row('Only load since').dataset.atDefault + '/' + row('Only load since').querySelector('button').disabled);
    mark('piDefault', row('pi').querySelector('.cdef').textContent);
    mark('previewBefore', preview());
    row('Timezone').querySelector('button').click();
    await wait(150);
    mark('tzReset', row('Timezone').dataset.atDefault + '/' + (row('Timezone').querySelector('input').value === ''));
    mark('previewAfterDefault', preview());
    const since = row('Only load since').querySelector('input');
    since.value = '2026-02-30';
    since.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(200);
    mark('badDate', all('.crow [role=alert]').find((e) => !e.hidden)?.textContent ?? 'none');
    mark('saveBlocked', button('Save').disabled);
    since.value = '2026-01-15';
    since.dispatchEvent(new Event('input', { bubbles: true }));
    since.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    mark('goodDate', all('.crow [role=alert]').find((e) => !e.hidden)?.textContent ?? 'none');
    button('Reset all').click();
    await wait(250);
    mark('resetRows', rows().filter((r) => r.dataset.atDefault === '0').length);
    mark('resetPreview', preview());
    button('Save').click();
    await wait(200);
    mark('saved', JSON.stringify(calls('config.save').at(-1)?.items.map((i) => i.config)));
  `, 3500);
  assert.equal(get('applies'), 'pc-1');
  assert.equal(get('allHaveDefault'), 'true');
  assert.equal(get('tzChanged'), '0/Europe/Berlin');
  assert.equal(get('sinceDefault'), '1/true', 'a setting at its default has nothing to reset');
  assert.match(get('piDefault'), /Default: ~\/\.pi\/agent\/sessions/);
  assert.match(get('previewBefore'), /--timezone 'Europe\/Berlin' --order 'desc'/);
  assert.match(get('previewBefore'), /export CODEX_HOME='\/data\/demo\/codex'/);
  assert.equal(get('tzReset'), '1/true');
  assert.doesNotMatch(get('previewAfterDefault'), /--timezone/, 'back to the default means no flag');
  assert.match(get('badDate'), /real date/);
  assert.equal(get('saveBlocked'), 'true', 'an invalid value cannot be saved');
  assert.equal(get('goodDate'), 'none');
  assert.equal(get('resetRows'), '0', 'Reset all puts every row at its default');
  assert.equal(get('resetPreview'), 'ccusage daily --json --sections daily,session --by-agent');
  const saved = JSON.parse(get('saved'))[0];
  assert.deepEqual([saved.options, saved.dirs, saved.skip], [{}, {}, []], 'all defaults store nothing');
});

test('harness rows: each has a switch, a folder and Use default; Add harness only offers what the host\'s ccusage supports', async (t) => {
  if (skipNoChrome(t)) return;
  const probe = `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const row = (title) => all('.crow').find((r) => r.querySelector('.ctitle').firstChild.textContent === title);
    mark('rows', all('.crow').slice(11).map((r) => r.querySelector('.ctitle').firstChild.textContent).join('|'));
    mark('adder', q('[data-adder]')?.dataset.adder + ':' + q('[data-adder]')?.textContent);
    mark('options', all('[aria-label="Harness to add"] option').map((o) => o.textContent + (o.disabled ? '!' : '')).join('|'));
    const claude = row('Claude Code');
    claude.querySelector('input[type=checkbox]').click();
    await wait(150);
    mark('claudeOff', row('Claude Code').querySelector('.switch').textContent + '/' + row('Claude Code').dataset.atDefault);
    mark('preview', all('.cpreview .pline').map((l) => l.textContent).join('|'));
    row('Claude Code').querySelector('button').click();
    await wait(150);
    mark('claudeBack', row('Claude Code').querySelector('.switch').textContent + '/' + row('Claude Code').dataset.atDefault);
    mark('ompOn', row('Oh My Pi').querySelector('.switch').textContent + '/' + all('.cpreview .pline').map((l) => l.textContent).join('|'));
    row('Oh My Pi').querySelector('input[type=checkbox]').click();
    await wait(150);
    mark('ompOff', row('Oh My Pi').querySelector('.switch').textContent + '/' + all('.cpreview .pline').map((l) => l.textContent).join('|'));
    if (q('[aria-label="Harness to add"]')) {
      const pick = q('[aria-label="Harness to add"]');
      pick.value = 'droid';
      button('Add harness').click();
      await wait(150);
      mark('added', row('Droid') ? row('Droid').querySelector('.csub').textContent : 'none');
    }
  `;
  const current = await drive(t, { checked: true, config: true, steps: [...REFRESH, { tick: 'pc-1' }, { btn: 'Config', wait: 500 }] }, probe, 3500);
  assert.match(current('rows'), /^Claude Code\|Codex\|opencode\|Antigravity\|pi\|Oh My Pi$/);
  assert.match(current('adder'), /^ready:/);
  assert.match(current('options'), /DeepSeek Harness \(DSH_HOME\)/, 'the newest harness is offered where ccusage 20.1.3 reads it');
  assert.equal(current('claudeOff'), 'off/0');
  assert.match(current('preview'), /export CLAUDE_CONFIG_DIR='\/nonexistent\/ccusage-watch-skip'/, 'the old skip mechanism works through the same row');
  assert.equal(current('claudeBack'), 'on/1');
  assert.match(current('ompOn'), /^on\/.*export PI_AGENT_DIR='~\/\.pi\/agent,~\/\.omp\/agent'/, 'Oh My Pi joins pi\'s list');
  assert.doesNotMatch(current('ompOff'), /PI_AGENT_DIR/, 'off means nothing is passed');
  assert.equal(current('added'), 'DROID_SESSIONS_DIR');

  const older = await drive(t, { checked: true, config: true, steps: [...REFRESH, { tick: 'pc-2' }, { btn: 'Config', wait: 500 }] }, probe, 3500);
  assert.match(older('adder'), /^ready:/);
  assert.match(older('options'), /DeepSeek Harness: needs ccusage 20\.1\.3!/, 'one this ccusage does not read is listed as unavailable, not offered');
  assert.doesNotMatch(older('options'), /DeepSeek Harness \(DSH_HOME\)/);

  const oldest = await drive(t, { checked: true, config: true, steps: [...REFRESH, { tick: 'pc-3' }, { btn: 'Config', wait: 500 }] }, probe, 3500);
  assert.match(oldest('adder'), /^unsupported:Add harness: not supported by this ccusage \(20\.0\.30\)/);
  assert.equal(oldest('options'), '', 'no dead form');
  assert.equal(oldest('added'), undefined, 'nothing to add');
});

test('Merged and Raw model names: Merged folds cx/ and effort names and lists them in the tooltip; Raw shows ccusage\'s names', async (t) => {
  if (skipNoChrome(t)) return;
  const probe = `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    mark('pressed', all('.seg-field').find((f) => f.textContent.startsWith('Model names')).querySelector('[aria-pressed=true]').textContent);
    mark('series', all('.legend .item .text').map((s) => s.textContent).join('|'));
    const col = all('.bars .col').find((c) => c.querySelector('rect:not(.hit)'));
    col.dispatchEvent(new MouseEvent('mouseenter'));
    mark('variants', all('.tooltip tr.variant').map((r) => r.dataset.variant).join('|'));
    mark('tipNames', all('.tooltip tbody tr:not(.variant) .tt-name').map((n) => n.textContent.trim()).join('|'));
    mark('table', all('table:not(.versions):not(.tt) td .models').slice(0, 3).map((n) => n.textContent).join(' ## '));
    mark('top', q('.stat:nth-child(4) .value').textContent);
  `;
  const merged = await drive(t, { checked: true, settings: { by: 'model' }, steps: REFRESH }, probe, 1500);
  assert.equal(merged('pressed'), 'Merged');
  assert.doesNotMatch(merged('series'), /cx\/|openrouter\/|-high|-low/);
  assert.match(merged('series'), /gpt-5-codex/);
  assert.match(merged('variants'), /cx\/gpt-5-codex/, 'the tooltip lists the names folded into a label');
  assert.doesNotMatch(merged('table'), /cx\/|-high|-low/, 'the tables use the merged labels too');
  const raw = await drive(t, { checked: true, settings: { by: 'model', modelNames: 'raw' }, steps: REFRESH }, probe, 1500);
  assert.equal(raw('pressed'), 'Raw');
  assert.match(raw('series'), /cx\/gpt-5-codex|gemini-2\.5-flash-high|openrouter\//);
  assert.equal(raw('variants'), '', 'Raw has nothing folded');
  const switched = await drive(t, { checked: true, settings: { by: 'model' }, steps: [...REFRESH, { btn: 'Raw', wait: 200 }] }, `
    mark('sent', JSON.stringify(calls('settings.set').at(-1)));
    mark('series', all('.legend .item .text').map((s) => s.textContent).join('|'));
  `, 1500);
  assert.equal(switched('sent'), '{"modelNames":"raw"}');
  assert.match(switched('series'), /cx\/gpt-5-codex|-high|openrouter\//);
});

test('the cache on the page: Refresh asks incrementally, Reload all history asks first and then runs a full load, Clear cache clears', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, cache: 'incremental', steps: REFRESH }, `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    mark('first', JSON.stringify(calls('refresh')));
    mark('header', q('.title .muted').textContent);
    mark('rows', all('.servers .host').map((li) => li.textContent.replace(/\\s+/g, ' ')).join('|'));
    q('.split .caret').click();
    await wait(80);
    mark('menu', all('.menu-item .menu-title').map((n) => n.textContent).join('|'));
    mark('menuText', q('.split-menu').textContent);
    all('.menu-item')[0].click();
    await wait(80);
    mark('dialog', q('.dialog h2')?.textContent);
    mark('dialogText', q('.dialog')?.textContent);
    mark('refreshesBeforeConfirm', calls('refresh').length);
    button('Cancel').click();
    await wait(80);
    mark('dialogGone', !q('.dialog'));
    mark('refreshesAfterCancel', calls('refresh').length);
    q('.split .caret').click();
    await wait(80);
    all('.menu-item')[0].click();
    await wait(80);
    q('[data-reload]').click();
    await wait(200);
    mark('refreshes', JSON.stringify(calls('refresh')));
    q('.split .caret').click();
    await wait(80);
    all('.menu-item')[1].click();
    await wait(200);
    mark('cleared', JSON.stringify(calls('cache.clear')));
    mark('note', [...document.querySelectorAll('.note')].map((n) => n.textContent).find((x) => x.startsWith('Cache cleared')));
  `, 3500);
  assert.deepEqual(JSON.parse(get('first')), [{ host: 'all', mode: 'incremental' }]);
  assert.match(get('header'), /4 days refreshed/);
  assert.match(get('rows'), /pc-1last synced .* cached through 2026-12-11 · ccusage 20\.1\.3Refreshed 4 days since /);
  assert.equal(get('menu'), 'Reload all history…|Clear cache');
  assert.match(get('menuText'), /Slow on a long history/);
  assert.equal(get('dialog'), 'Reload all history?');
  assert.match(get('dialogText'), /can be slow/);
  assert.match(get('dialogText'), /older day that was added later is not seen until you do/, 'the page says an older imported day needs Reload all history');
  assert.match(get('dialogText'), /price update/);
  assert.equal(get('refreshesBeforeConfirm'), '1', 'nothing ran before the confirmation');
  assert.equal(get('dialogGone'), 'true');
  assert.equal(get('refreshesAfterCancel'), '1', 'Cancel in the dialog runs nothing');
  assert.deepEqual(JSON.parse(get('refreshes')), [{ host: 'all', mode: 'incremental' }, { host: 'all', mode: 'full' }]);
  assert.deepEqual(JSON.parse(get('cleared')), [{ host: 'all' }]);
  assert.match(get('note'), /next Refresh calls ccusage for the whole history/);
});

test('the cache on the page: first load, an automatic rebuild and a host that failed are each said on its row, and the old numbers stay', async (t) => {
  if (skipNoChrome(t)) return;
  const first = await drive(t, { checked: true, cache: 'first', steps: REFRESH }, `
    mark('rows', all('.servers .host').map((li) => li.textContent.replace(/\\s+/g, ' ')).join('|'));
    mark('header', q('.title .muted').textContent);
  `);
  assert.match(first('rows'), /pc-1.*First load: ccusage was asked for everything/);
  assert.match(first('header'), /full load/);
  const rebuilt = await drive(t, { checked: true, cache: 'rebuilt', steps: REFRESH }, `
    mark('rows', all('.servers .host').map((li) => li.textContent.replace(/\\s+/g, ' ')).join('|'));
  `);
  assert.match(rebuilt('rows'), /Cache rebuilt: ccusage was updated/);
  assert.match(rebuilt('rows'), /Cache rebuilt: its Config or Offline changed/);
  assert.match(rebuilt('rows'), /Cache rebuilt: the cache could not be read/);
  const failed = await drive(t, { checked: true, cache: 'failed', steps: REFRESH }, `
    const row = all('.servers .host').find((li) => li.querySelector('.name').textContent === 'pc-3');
    mark('row', row.textContent.replace(/\\s+/g, ' '));
    mark('data', all('table').some((table) => table.textContent.includes('pc-3')));
    mark('dot', row.querySelector('.dot').className);
    mark('rowState', row.dataset.state);
  `);
  assert.match(failed('row'), /still running on pc-3 after 30 min, the longest a load may take, so it was stopped.*Showing the cache from 2026-12-10 14:30; it was not changed/);
  assert.equal(failed('data'), 'true', 'the failed host still has its old numbers on the page');
  assert.match(failed('dot'), /dot s\d/, 'and its colour');
  assert.equal(failed('rowState'), 'error', 'but its row still says it failed');
  const refused = await drive(t, { checked: true, cache: 'refused', steps: REFRESH }, `
    mark('rows', all('.servers .host').map((li) => li.textContent.replace(/\\s+/g, ' ')).join('|'));
  `);
  assert.match(refused('rows'), /The new days were not used \(day 2020-01-01 is before the requested start 2026-12-07\).*Reload all history/);
});

test('the cache on the page: Refresh and its menu are off while loading, and the Config area lists the cache and clears it', async (t) => {
  if (skipNoChrome(t)) return;
  const loading = await drive(t, { checked: true, cache: 'loading', steps: REFRESH }, `
    mark('refresh', button('Refreshing')?.disabled);
    mark('caret', q('.split .caret').disabled);
    mark('cancel', Boolean(button('Cancel')));
    mark('rows', all('.servers .host').map((li) => li.textContent.replace(/\\s+/g, ' ')).join('|'));
  `);
  assert.equal(loading('refresh'), 'true');
  assert.equal(loading('caret'), 'true');
  assert.equal(loading('cancel'), 'true');
  assert.match(loading('rows'), /pc-2.*loading… \d+ s of 30 min/);
  const config = await drive(t, { checked: true, cache: 'incremental', steps: [...REFRESH, { btn: 'Config', wait: 300 }] }, `
    const card = q('.cachearea');
    mark('rows', all('.cachearea .host').map((li) => li.textContent.replace(/\\s+/g, ' ')).join('|'));
    mark('text', card.textContent);
    mark('buttons', all('.cachearea button').map((b) => b.textContent).join('|'));
    button('Clear cache')?.click();
    await new Promise((r) => setTimeout(r, 150));
    mark('cleared', JSON.stringify(calls('cache.clear')));
    all('.cachearea .btn.small')[1]?.click();
    await new Promise((r) => setTimeout(r, 150));
    mark('one', JSON.stringify(calls('cache.clear')));
  `, 3500);
  assert.match(config('rows'), /pc-1\d+ kB · 316 days, 64 sessions \(2 marked ≥\) · from 2025-11-07 through 2026-12-11/);
  assert.match(config('text'), /no prompt or chat text/);
  assert.match(config('text'), /minus 3 days/);
  assert.match(config('buttons'), /^Clear cache\|Clear\|Clear/);
  assert.deepEqual(JSON.parse(config('cleared')), [{ host: 'all' }]);
  assert.deepEqual(JSON.parse(config('one')).at(-1), { host: 'environment:demo-pc-2' });
});

test('the Sessions view marks a session whose figures are only a lower bound, and says why', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, cache: 'incremental', approx: true, steps: [...REFRESH, { tab: 'Sessions', wait: 300 }] }, `
    const cells = all('td[data-approx]');
    mark('cells', cells.length);
    mark('first', cells[0].textContent);
    mark('title', cells[0].title.slice(0, 40));
    mark('note', q('[data-approx-note]')?.textContent);
  `, 3500);
  assert.equal(get('cells'), '2');
  assert.match(get('first'), /^≥ /);
  assert.match(get('title'), /^At least: this session ran across/);
  assert.match(get('note'), /≥ marks 2 sessions that began before the days the last Refresh read.*lower bound until you press Reload all history/);
});

// Stands between the page and the demo bridge: `answer(name)` may give another answer for a call.
const bridge = (answer) => `
  const demo = window.orca.plugin.request;
  const asked = {};
  window.orca.plugin.request = async (name, input) => {
    asked[name] = (asked[name] ?? 0) + 1;
    const own = await (${answer})(name, asked[name], () => demo(name, input));
    return own === undefined ? demo(name, input) : own;
  };`;
const ROWS = "all('.servers .host').map((li) => li.textContent.replace(/\\s+/g, ' ')).join('|')";

test('a panel opened while a load runs shows that load, with its time and limit, and starts no second one', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, cache: 'loading' }, `
    mark('rows', ${ROWS});
    mark('refresh', button('Refreshing')?.disabled);
    mark('cancel', Boolean(button('Cancel')));
    mark('started', calls('refresh').length);
  `, 2500, bridge(`async (name, n, demo) => {
    if (name === 'settings.get') return { ...await demo(), running: true };
    if (name !== 'status') return undefined;
    const status = await demo();
    const hosts = status.hosts.map((host) => host.state === 'running' ? { ...host, startedAt: Date.now() - 750000 } : host);
    return { ...status, timeoutMs: 1800000, hosts };
  }`));
  assert.match(get('rows'), /pc-2.*loading… 12 min 30 s of 30 min/);
  assert.equal(get('refresh'), 'true');
  assert.equal(get('cancel'), 'true');
  assert.equal(get('started'), '0');
});

test('a few unanswered questions during a long load do not end it on the page; a worker that stays silent does', async (t) => {
  if (skipNoChrome(t)) return;
  const probe = `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    mark('during', Boolean(button('Refreshing')) && !q('#app').textContent.includes('worker did not answer'));
    await wait(4000);
    mark('after', Boolean(button('Refreshing')));
    mark('rows', ${ROWS});
    mark('text', q('.servers')?.textContent);
  `;
  const some = await drive(t, { checked: true, cache: 'loading', steps: REFRESH }, probe, 2500,
    bridge("async (name, n) => { if (name === 'status' && n <= 3) throw new Error('no answer'); }"));
  assert.equal(some('during'), 'true');
  assert.equal(some('after'), 'true');
  assert.match(some('rows'), /pc-3.*loading…/);
  const none = await drive(t, { checked: true, cache: 'loading', steps: REFRESH }, probe, 2500,
    bridge("async (name) => { if (name === 'status') throw new Error('no answer'); }"));
  assert.equal(none('after'), 'false');
  assert.match(none('text'), /the plugin worker did not answer/);
});

test('a load that is gone because the plugin was restarted is not shown as loading for ever', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, cache: 'loading', steps: REFRESH }, `
    mark('text', q('.servers')?.textContent);
    mark('refresh', button('Refreshing') ? 'loading' : 'free');
    mark('cancel', Boolean(button('Cancel')));
    mark('rows', ${ROWS});
  `, 2500, bridge("async (name) => (name === 'status' ? { job: null, running: false } : undefined)"));
  assert.match(get('text'), /the plugin was restarted and this load ended with it; press Refresh to load again/);
  assert.equal(get('refresh'), 'free');
  assert.equal(get('cancel'), 'false');
  assert.doesNotMatch(get('rows'), /loading…/);
});

test('Reload all history names the limit of a load, also after a Check for updates with a shorter one', async (t) => {
  if (skipNoChrome(t)) return;
  const get = await drive(t, { checked: true, cache: 'incremental', steps: REFRESH }, `
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    button('Updates').click();
    await wait(80);
    button('Check for updates').click();
    await wait(1800);
    q('.split .caret').click();
    await wait(80);
    all('.menu-item')[0].click();
    await wait(80);
    mark('dialog', q('.dialog')?.textContent);
  `);
  assert.match(get('dialog'), /its own limit of 30 min/);
});
