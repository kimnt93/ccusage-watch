// Pulls ccusage's answer out of a terminal's text. The remote command prints
//   CW_BEGIN, then gzip+base64 of the JSON (or CW_NO_CCUSAGE), then "CW_ERR <line>" for each line
//   ccusage wrote to stderr, then CW_EXIT_<code>, then CW_END.
// The command line the shell echoes spells the markers with "" inside them, so the echo never
// matches. Base64 survives line wrapping and stray spaces; shell welcome text stays outside.
import { gunzipSync } from 'node:zlib';

export const MARK = Object.freeze({
  begin: 'CW_BEGIN',
  end: 'CW_END',
  missing: 'CW_NO_CCUSAGE',
  err: /^\s*CW_ERR\b ?/,
  exit: /CW_EXIT_(\d+)/,
});

const BASE64 = /^[A-Za-z0-9+/=]*$/;

export class ExtractError extends Error {
  constructor(code, message, detail = '') {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const isMark = (line, mark) => line.trim().endsWith(mark) && !line.includes('""');

// Returns null while the end marker has not arrived yet, else { raw, stderr }.
export function extract(lines) {
  const end = lines.findLastIndex((line) => isMark(line, MARK.end));
  if (end < 0) return null;
  const begin = lines.findLastIndex((line, i) => i < end && isMark(line, MARK.begin));
  if (begin < 0) throw new ExtractError('bad_output', 'the start of the output was lost');
  const body = lines.slice(begin + 1, end);
  if (body.some((line) => isMark(line, MARK.missing))) {
    throw new ExtractError('missing', 'ccusage not installed');
  }
  const exitAt = body.findIndex((line) => MARK.exit.test(line));
  if (exitAt < 0) throw new ExtractError('bad_output', 'no exit status in the output');
  const code = Number(body[exitAt].match(MARK.exit)[1]);
  const isErr = (line) => MARK.err.test(line);
  const detail = body.slice(0, exitAt).filter(isErr)
    .map((line) => line.replace(MARK.err, '')).join('\n');
  const text = body.slice(0, exitAt).filter((line) => !isErr(line)).join('').replace(/\s+/g, '');
  if (code !== 0 || !text) {
    throw new ExtractError('failed', `ccusage exited with status ${code}`, detail);
  }
  if (!BASE64.test(text)) throw new ExtractError('bad_output', 'unexpected text inside the output');
  let json;
  try {
    json = gunzipSync(Buffer.from(text, 'base64'), { maxOutputLength: 256 * 1024 * 1024 });
  } catch {
    throw new ExtractError('bad_output', 'the output was cut or damaged');
  }
  try {
    return { raw: JSON.parse(json.toString('utf8')), stderr: detail };
  } catch {
    throw new ExtractError('bad_output', 'ccusage output was not JSON');
  }
}
