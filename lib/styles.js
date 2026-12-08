// Facts about each style that code needs without reading its CSS.

import { describe } from './describe.js';

// Each style's page margin at default spacing: the `margin` of the `@page` rule in styles/print/<name>.css.
export const pageMargins = {
  github: '0.75in 0.7in',
  classic: '1in 1.1in 0.9in',
  academic: '1in 1.15in',
  modern: '0.9in 1in',
  report: '1in 1in 0.9in',
  resume: '0.6in 0.7in',
  worksheet: '0.8in 0.9in',
  gothic: '1in 1.1in 0.9in',
  sandwake: '1in 0.9in 0.9in',
  elvish: '1.1in 1.25in 1in',
  cyberpunk: '1in 0.75in 0.9in',
  newspaper: '1in 0.75in 0.8in',
  fiendish: '1in 1.1in 0.95in',
  wanted: '0.9in 0.9in 0.85in',
  letter: '1in 1.1in 0.9in',
  spellbook: '1in 1.1in 0.95in',
  cipher: '0.95in 1in 0.9in',
  'case-files': '1in 1in 0.95in',
};

// The choices a style offers beyond the shared variables, for a host to show as controls that appear only
// for that style: options[style][option] = { label, default, choices: { choice: { label, css?, printCss? } } }.
// Option and choice names pass isOptionName. A choice changes the document in either or both of two ways:
// - a rule in the style's own CSS, `:where(.markdown-body[data-md2pdf-option-<option>="<choice>"]) { … }`;
// - stylesheets of its own, each a path under styles/ (optionFiles lists them for a document). The order is
//   the style's on-screen file, the choices' `css`, the style's print file, the choices' `printCss`.
// The default has neither: it is the style as it looks with no attribute, so a document that names no choice
// is unchanged. A choice may carry other facts a host needs, such as a paper's colour. `fonts` names the
// @font-face families a choice uses that the option's other choices don't, so a host can load only the chosen
// one's; a face no choice names is used whatever the choice. A style with no options has no entry.
export const options = {
  letter: {
    hand: {
      label: 'Handwriting',
      default: 'quill',
      choices: {
        quill: { label: 'Quill', fonts: ['md2pdf Italianno'] },
        copperplate: { label: 'Copperplate', fonts: ['md2pdf Pinyon Script'] },
        cursive: { label: 'Cursive', fonts: ['md2pdf La Belle Aurore'] },
        round: { label: 'Round hand', fonts: ['md2pdf Dawning of a New Day'] },
        scrawl: { label: 'Scrawl', fonts: ['md2pdf Zeyada'] },
        print: { label: 'Printed', fonts: ['md2pdf Reenie Beanie'] },
      },
    },
  },
  sandwake: { paper: paper('Sand', 'sandwake', '#f4ead8') },
  elvish: { paper: paper('Pale green', 'elvish', '#f1f3ec') },
  cyberpunk: { paper: paper('Dark', 'cyberpunk', '#0b0f17', true) },
  spellbook: {
    lettering: {
      label: 'Lettering',
      default: 'printed',
      choices: {
        printed: { label: 'Printed', fonts: ['md2pdf IM Fell English SC'] },
        scribe: { label: 'Scribe', fonts: ['md2pdf Kings'] },
        arcane: { label: 'Arcane', fonts: ['md2pdf Fantaisie Artistique'] },
      },
    },
    paper: paper('Parchment', 'spellbook', '#f4ecd9'),
  },
  cipher: {
    lettering: {
      label: 'Lettering',
      default: 'typed',
      choices: {
        typed: { label: 'Typed' },
        scrawled: { label: 'Scrawled' },
        'felt-tip': { label: 'Felt-tip headings' },
      },
    },
    paper: paper('Aged', 'cipher', '#f1e8cd'),
  },
  'case-files': {
    marking: {
      label: 'Marking',
      default: 'confidential',
      choices: {
        confidential: { label: 'Confidential' },
        secret: { label: 'Secret', printCss: 'marking/print/case-files-secret.css' },
        'top-secret': { label: 'Top Secret', printCss: 'marking/print/case-files-top-secret.css' },
        none: { label: 'None', printCss: 'marking/print/case-files-none.css' },
      },
    },
    paper: paper('Manila', 'case-files', '#f3e6c4'),
  },
};

// A style's paper option: white as designed, or the style's own paper. `color` is the themed paper's colour,
// which its two stylesheets write out, and `dark` says it is one to read on a screen, not to print on paper.
// The print stylesheet colours the page to its edges with `@page { background }`, which only Chrome paints.
function paper(label, style, color, dark = false) {
  return {
    label: 'Paper',
    default: 'white',
    choices: { white: { label: 'White' }, themed: { label, css: `paper/${style}.css`, printCss: `paper/print/${style}.css`, color, dark } },
  };
}

// Lowercase letters, digits and single hyphens: safe to write into an attribute name or value.
export const isOptionName = (name) => typeof name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);

// Checks `chosen`, { option: choice }, against what the style offers and returns it without the choices that
// are the default: what buildDocument's `options` takes. Throws a RangeError that names what the style does
// offer. `registry` is `options` unless a host has styles of its own.
export function resolveOptions(style, chosen = {}, registry = options) {
  const offered = typeof style === 'string' && Object.hasOwn(registry, style) ? registry[style] : {};
  const names = Object.keys(offered);
  const resolved = {};
  for (const [name, choice] of Object.entries(chosen ?? {})) {
    if (!Object.hasOwn(offered, name)) {
      // The styles that do have it, when it is some style's option, so a slip of the style is easy to see.
      const others = Object.keys(registry).filter((other) => Object.hasOwn(registry[other], name));
      const hint = others.length ? `. Styles with that option: ${others.join(', ')}` : '';
      if (names.length === 0) throw new RangeError(`style ${describe(style)} has no options${hint}`);
      throw new RangeError(`style ${describe(style)} has no option ${describe(name)}. Its options: ${names.join(', ')}${hint}`);
    }
    const { choices, default: standard } = offered[name];
    if (typeof choice !== 'string' || !Object.hasOwn(choices, choice)) {
      throw new RangeError(`style ${describe(style)} has no ${describe(choice)} for its ${name} option. Choices: ${Object.keys(choices).join(', ')}`);
    }
    if (choice !== standard) resolved[name] = choice;
  }
  return resolved;
}

// The stylesheets a document's choices add, as paths under styles/: `css` to load after the style's on-screen
// file and before its print file, `printCss` after its print file. `chosen` is checked as resolveOptions
// checks it, and this throws as it does.
export function optionFiles(style, chosen = {}, registry = options) {
  const files = { css: [], printCss: [] };
  for (const [name, choice] of Object.entries(resolveOptions(style, chosen, registry))) {
    const { css, printCss } = registry[style][name].choices[choice];
    if (css) files.css.push(css);
    if (printCss) files.printCss.push(printCss);
  }
  return files;
}
