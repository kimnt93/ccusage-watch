// Inlines ui/ into the two plugin pages. Orca's browser-style clients load a plugin frame as one
// document, so a page cannot pull in separate scripts or styles. Run after changing ui/.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(`ui/${name}`, root), 'utf8');
const IMPORT = /^import \{([^}]*)\} from '\.\/([a-z]+)\.js';\n/gm;
const EXPORT = /^export (?=(?:async )?(?:function|const) ([A-Za-z0-9_]+))/gm;

// Each module becomes a function scope returning its exports, in dependency order.
export function bundle(entry) {
  const done = new Set();
  const out = [];
  function add(name) {
    if (done.has(name)) return;
    done.add(name);
    const source = read(`${name}.js`);
    const body = source.replace(IMPORT, (_, names, from) => {
      add(from);
      return `const {${names.replace(/ as /g, ': ')}} = $${from};\n`;
    });
    const exported = [...body.matchAll(EXPORT)].map((m) => m[1]);
    const stripped = body.replace(EXPORT, '');
    if (/^(?:import|export)\b/m.test(stripped)) throw new Error(`cannot bundle ${name}.js`);
    out.push(`const $${name} = (() => {\n${stripped}return { ${exported.join(', ')} };\n})();\n`);
  }
  add(entry);
  return out.join('');
}

export function page() {
  const script = bundle('frame');
  const style = read('styles.css');
  if (/<\/(script|style)/i.test(script + style)) throw new Error('closing tag inside inlined code');
  return read('index.html')
    .replace('  <link rel="stylesheet" href="/styles.css">\n', () => `<style>\n${style}</style>\n`)
    .replace('  <script type="module" src="/frame.js"></script>\n', () => `<script type="module">\n${script}</script>\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const html = page();
  for (const name of ['panel.html', 'board.html']) writeFileSync(new URL(`plugin/${name}`, root), html);
  console.log(`built plugin/panel.html and plugin/board.html (${html.length} bytes)`);
}
