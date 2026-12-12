// Reads back what a host script printed in an Orca terminal. A script prints CW_BEGIN, then any of
//   payload lines (base64), CW_ERR <line>, CW_LOG <line>, CW_VERSION <text>, CW_MODE <since|full>, CW_FIX <kind> <prefix>,
//   CW_NO_CCUSAGE, CW_NO_NPM, CW_NO_NODE, CW_EXIT_<code>
// then CW_END, with CW_EXIT_<code> always last before it. Some shells (seen with fish) never show
// the last line, so a block also ends at its exit line. The typed command is base64, so it can
// never look like a marker. Base64 survives line wrapping and stray spaces; shell welcome text
// stays outside the markers.
import { gunzipSync } from 'node:zlib';

const BASE64 = /^[A-Za-z0-9+/=]*$/;
const PREFIXED = /^\s*CW_(ERR|LOG|VERSION|FIX|MODE)\b ?(.*)$/;
const FLAG = /^\s*CW_(NO_CCUSAGE|NO_NPM|NO_NODE)\s*$/;
const EXIT = /^\s*CW_EXIT_(\d+)\s*$/;
const isMark = (line, mark) => line.trim() === mark;

export class ExtractError extends Error {
  constructor(code, message, detail = '') {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

// Returns null while neither the end marker nor the exit line has arrived, else what the block holds.
export function readBlock(lines) {
  let end = lines.findLastIndex((line) => isMark(line, 'CW_END'));
  if (end < 0) {
    const exit = lines.findLastIndex((line) => EXIT.test(line));
    if (exit < 0) return null;
    end = exit + 1;
  }
  const begin = lines.findLastIndex((line, i) => i < end && isMark(line, 'CW_BEGIN'));
  if (begin < 0) throw new ExtractError('bad_output', 'the start of the output was lost');
  const block = { flags: [], exit: null, payload: '', err: [], log: [], version: '', fix: '', mode: '' };
  for (const line of lines.slice(begin + 1, end)) {
    const prefixed = line.match(PREFIXED);
    const flag = line.match(FLAG);
    const exit = line.match(EXIT);
    if (prefixed) {
      const [, kind, text] = prefixed;
      if (kind === 'ERR') block.err.push(text);
      else if (kind === 'LOG') block.log.push(text);
      else if (kind === 'FIX') block.fix = text.trim();
      else if (kind === 'MODE') block.mode = text.trim() === 'since' ? 'since' : 'full';
      else block.version = text.trim();
    } else if (flag) {
      block.flags.push(flag[1]);
    } else if (exit) {
      block.exit = Number(exit[1]);
    } else if (block.exit === null) {
      block.payload += line.replace(/\s+/g, '');
    }
  }
  return block;
}

// The load script's block: ccusage's JSON and what it wrote to stderr. A missing ccusage carries,
// as its detail, the tools an install would need that the host lacks: '', 'npm', 'node' or both.
export function readLoad(block) {
  if (block.flags.includes('NO_CCUSAGE')) {
    const lacks = [['NO_NPM', 'npm'], ['NO_NODE', 'node']].filter(([flag]) => block.flags.includes(flag));
    throw new ExtractError('missing', 'ccusage not installed', lacks.map(([, tool]) => tool).join(' and '));
  }
  const stderr = block.err.join('\n');
  if (block.exit === null) throw new ExtractError('bad_output', 'no exit status in the output');
  if (block.exit !== 0 || !block.payload) {
    throw new ExtractError('failed', `ccusage exited with status ${block.exit}`, stderr);
  }
  if (!BASE64.test(block.payload)) throw new ExtractError('bad_output', 'unexpected text inside the output');
  let json;
  try {
    json = gunzipSync(Buffer.from(block.payload, 'base64'), { maxOutputLength: 256 * 1024 * 1024 });
  } catch {
    throw new ExtractError('bad_output', 'the output was cut or damaged');
  }
  try {
    return { raw: JSON.parse(json.toString('utf8')), stderr, ...(block.mode ? { mode: block.mode } : {}) };
  } catch {
    throw new ExtractError('bad_output', 'ccusage output was not JSON');
  }
}

export const extract = (lines) => {
  const block = readBlock(lines);
  return block && readLoad(block);
};
