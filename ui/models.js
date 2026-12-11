// The model resolver: a display grouping only. ccusage prices every model name by itself and the
// page shows exactly its cost; this only changes the label and adds the costs of the names that
// get the same label. Nothing is repriced, nothing is dropped, so totals are the same before and
// after (the tests compare them to the cent).
//
// Two folds, both conservative and both proved on real ccusage output:
//   router prefix:  cx/gpt-6-astra, ocz/gpt-6-astra and gpt-6-astra are one model. Everything before
//                   the last slash goes when what is left is a model name this page knows: one that
//                   also appears without a prefix, or one of a known family. An unknown tail keeps
//                   its prefix. A tag such as "[pi] " in front stays: it names the harness.
//   effort suffix:  gemini-3.8-flash-high, -medium and -low are one model, gemini-3.8-flash. Only the
//                   suffixes in EFFORT, and only after a versioned name. -lite, -pro, -mini, -free
//                   are other models or other prices and are never folded.

// Effort levels of one model. -thinking, -max, -xhigh and -minimal are not here: the real data on
// the owner's machines holds -high and -low only, so they are added when data shows they are efforts.
export const EFFORT = Object.freeze(['high', 'medium', 'low']);
export const FAMILY = /^(?:gpt|o\d|claude|gemini|deepseek|glm|kimi|qwen|grok|llama|mistral|minimax|codestral|command)[\w.:-]*$/i;
export const UNKNOWN = 'unknown';

const TAG = /^(\[[^\]\s]{1,24}\] )?(.*)$/;
const EFFORT_SUFFIX = new RegExp(`^(.*\\d.*)-(?:${EFFORT.join('|')})$`);

export const splitName = (name) => {
  const [, tag = '', body] = TAG.exec(name);
  return { tag, body };
};

// names: every model name on the page. Returns resolve(name) -> label.
export function createResolver(names) {
  const bare = new Set([...names].map((name) => splitName(name).body).filter((body) => !body.includes('/')));
  const known = (tail) => bare.has(tail) || FAMILY.test(tail);
  return function resolve(name) {
    if (name === UNKNOWN) return name;
    const { tag, body } = splitName(name);
    let label = body;
    const slash = body.lastIndexOf('/');
    if (slash > 0 && slash < body.length - 1 && known(body.slice(slash + 1))) label = body.slice(slash + 1);
    const effort = EFFORT_SUFFIX.exec(label);
    if (effort) label = effort[1];
    return `${tag}${label}`;
  };
}

const sum = (a, b) => a.map((value, i) => value + b[i]);

// One report with its model names replaced by their labels. A label made from more than itself
// keeps the original names with their own tokens and cost, per day, as variants[label][original] =
// [tokens, cost], for the tooltip.
export function mergeReport(report, resolve) {
  const days = report.days.map((day) => {
    const models = {};
    for (const [name, values] of Object.entries(day.models ?? {})) {
      const label = resolve(name);
      models[label] = models[label] ? sum(models[label], values) : [...values];
    }
    const byModel = {};
    const originals = {};
    for (const [name, values] of Object.entries(day.byModel ?? {})) {
      const label = resolve(name);
      byModel[label] = byModel[label] ? sum(byModel[label], values) : [...values];
      (originals[label] ??= {})[name] = [values[0] + values[1] + values[2] + values[3], values[5]];
    }
    const variants = Object.fromEntries(Object.entries(originals)
      .filter(([label, from]) => Object.keys(from).length > 1 || !(label in from)));
    return { ...day, models, byModel, variants };
  });
  const sessions = report.sessions.map((s) => ({ ...s, models: [...new Set(s.models.map(resolve))] }));
  return { ...report, days, sessions, unpriced: [...new Set((report.unpriced ?? []).map(resolve))].sort() };
}

// Every model name in some reports.
export const namesOf = (reports) => new Set(reports.flatMap((report) => [
  ...report.days.flatMap((day) => [...Object.keys(day.models ?? {}), ...Object.keys(day.byModel ?? {})]),
  ...report.sessions.flatMap((s) => s.models),
]));
