// How the CLI reads, remembers and lists a style's options (lib/styles.js). Each function takes the registry,
// so the tests can run them on a style that has options.

import { describe } from './describe.js';
import { options, resolveOptions } from './styles.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// The --option arguments, each "name=choice", as { name: choice }; a name given twice keeps its last choice.
// The object has no prototype, so a name such as __proto__ is kept as given and refused with the rest.
export function parsePairs(pairs) {
  const chosen = Object.create(null);
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at < 1 || at === pair.length - 1) throw new RangeError(`--option takes <name>=<choice>, not "${pair}"`);
    chosen[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return chosen;
}

// The choices the config remembers for a style, { option: choice }, and a warning for each it remembers that
// the style no longer offers.
export function storedOptions(config, style, registry = options) {
  const stored = isObject(config.options) && Object.hasOwn(config.options, style) && isObject(config.options[style]) ? config.options[style] : {};
  const chosen = {};
  const warnings = [];
  for (const [name, choice] of Object.entries(stored)) {
    try {
      Object.assign(chosen, resolveOptions(style, { [name]: choice }, registry));
    } catch {
      warnings.push(`config option ${describe(name)} (${describe(choice)}) for style "${style}" no longer exists; using the default`);
    }
  }
  return { chosen, warnings };
}

// The config with `chosen` remembered for the style, over what it remembered before. A default choice is
// forgotten, not stored, and so is a remembered choice the style no longer offers. Throws as resolveOptions does.
export function rememberOptions(config, style, chosen, registry = options) {
  const kept = { ...storedOptions(config, style, registry).chosen, ...chosen };
  const resolved = resolveOptions(style, kept, registry);
  const all = { ...(isObject(config.options) ? config.options : {}) };
  delete all[style];
  if (Object.keys(resolved).length) all[style] = resolved;
  const { options: _, ...rest } = config;
  return Object.keys(all).length ? { ...rest, options: all } : rest;
}

// The lines --list-styles prints under a style: one per option, its choices with the default first marked
// and the remembered choice, if any, named.
export function optionLines(style, config = {}, registry = options) {
  if (!Object.hasOwn(registry, style)) return [];
  const { chosen } = storedOptions(config, style, registry);
  return Object.entries(registry[style]).map(([name, { choices, default: standard }]) => {
    const list = Object.keys(choices).map((choice) => (choice === standard ? `${choice} (default)` : choice));
    return `      ${name}: ${list.join(', ')}${Object.hasOwn(chosen, name) ? `; set to ${chosen[name]}` : ''}`;
  });
}

// "hand: copperplate, seal: star" for a message, or '' when nothing is chosen.
export const describeChosen = (chosen) => Object.entries(chosen).map(([name, choice]) => `${name}: ${choice}`).join(', ');
