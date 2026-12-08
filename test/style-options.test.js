import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURES, ROOT, CONFIG, run, workspace, probeInChrome, STYLE_NAMES, SIGNATURE_JS } from './helpers.js';
import { buildDocument } from '../lib/render.js';
import { isOptionName, optionFiles, options, resolveOptions } from '../lib/styles.js';
import { describeChosen, optionLines, parsePairs, rememberOptions, storedOptions } from '../lib/cli-options.js';

// No shipped style had an option when they were added, so a fixture style stands in for one.
const SAMPLER_CSS = readFileSync(join(FIXTURES, 'options', 'sampler.css'), 'utf8');
const SAMPLER = {
  hand: { label: 'Handwriting', default: 'quill', choices: { quill: { label: 'Quill' }, copperplate: { label: 'Copperplate' }, scrawl: { label: 'Scrawl' } } },
  seal: { label: 'Seal', default: 'none', choices: { none: { label: 'None' }, star: { label: 'Star' } } },
  // A choice that loads stylesheets of its own, and carries facts a host needs.
  paper: { label: 'Paper', default: 'white', choices: { white: { label: 'White' }, aged: { label: 'Aged', css: 'sampler-paper.css', printCss: 'print/sampler-paper.css', color: '#f4ecd8', dark: false } } },
};
const REGISTRY = { sampler: SAMPLER };
const SAMPLER_DIR = join(FIXTURES, 'options');

// What's wrong between a style's CSS and the options it lists, as messages; none when they agree. Every
// choice but the default has a rule or stylesheets of its own, which exist under `dir`; the default has
// neither; no rule names anything unlisted; and each entry is well formed.
function mismatches(css, offered = {}, dir = join(ROOT, 'styles')) {
  const found = [];
  // The style's CSS and its choices' own stylesheets, which may test the attributes too.
  const own = Object.values(offered).flatMap((option) => Object.values(option.choices ?? {}).flatMap((facts) => [facts?.css, facts?.printCss]))
    .filter((file) => typeof file === 'string' && existsSync(join(dir, file)))
    .map((file) => readFileSync(join(dir, file), 'utf8'));
  css = [css, ...own].join('\n');
  const used = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\[\s*data-md2pdf-option-([\w-]+)\s*(?:[~|^$*]?=\s*["']?([^"'\]]*)["']?\s*)?\]/g)].map((m) => [m[1], m[2]]);
  for (const [name, choice] of used) {
    if (!Object.hasOwn(offered, name)) found.push(`the CSS uses unlisted option ${name}`);
    else if (choice === undefined) found.push(`the CSS tests ${name} without a choice`);
    else if (!Object.hasOwn(offered[name].choices, choice)) found.push(`the CSS uses unlisted choice ${name}=${choice}`);
    else if (choice === offered[name].default) found.push(`the CSS has a rule for the default ${name}=${choice}`);
  }
  for (const [name, option] of Object.entries(offered)) {
    if (!isOptionName(name)) found.push(`option name ${name}`);
    if (typeof option.label !== 'string' || !option.label) found.push(`${name} has no label`);
    if (!Object.hasOwn(option.choices, option.default)) found.push(`${name}'s default ${option.default} isn't a choice`);
    for (const [choice, facts] of Object.entries(option.choices)) {
      const pair = `${name}=${choice}`;
      if (!isOptionName(choice)) found.push(`choice name ${pair}`);
      if (typeof facts?.label !== 'string' || !facts.label) found.push(`${pair} has no label`);
      const files = [facts?.css, facts?.printCss].filter((file) => file !== undefined);
      for (const file of files) {
        // A path under the styles folder, written the one way a host can map to a URL.
        if (typeof file !== 'string' || !/^(?:[\w-]+\/)*[\w-]+\.css$/.test(file)) found.push(`${pair}'s file ${file} isn't a path to a .css file under styles/`);
        else if (!existsSync(join(dir, file))) found.push(`${pair}'s file ${file} doesn't exist`);
      }
      const ruled = used.some(([n, c]) => n === name && c === choice);
      if (choice === option.default && files.length) found.push(`the default ${pair} loads files`);
      if (choice !== option.default && !ruled && !files.length) found.push(`no rule or file for ${pair}`);
    }
  }
  return found;
}

// What's wrong between the fonts an option's choices name and the style's CSS, as messages; none when they
// agree. A choice's `fonts` are the @font-face families it uses that the option's other choices don't. A face
// is shared when a declaration that tests no option, of a property no choice of the option sets, uses it.
// The default's own faces are those the declarations the option's other choices override use; another
// choice's, those its rules use. When one choice of an option names fonts, every choice does, naming exactly
// its own faces, each declared by an @font-face rule. So each face is named by one choice, or by none, being then shared.
function fontMismatches(css, offered = {}) {
  const found = [];
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const unquote = (value) => value.trim().replace(/^(["'])(.*)\1$/, '$2');
  const faces = new Set([...css.matchAll(/@font-face\s*\{[^}]*?font-family\s*:\s*([^;}]+)/g)].map((m) => unquote(m[1])));
  // Each declaration outside the @font-face rules, with its rule's selector.
  const declarations = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => !m[1].trim().startsWith('@font-face'))
    .flatMap((m) => m[2].split(';').map((text) => text.match(/^\s*([\w-]+)\s*:([\s\S]*)$/)).filter(Boolean)
      .map((d) => ({ selector: m[1], property: d[1], value: d[2] })));
  const facesIn = (list) => [...faces].filter((face) => list.some((d) => d.value.includes(`"${face}"`) || d.value.includes(`'${face}'`)));
  const unconditional = declarations.filter((d) => !d.selector.includes('data-md2pdf-option-'));
  const named = new Map();
  for (const [name, option] of Object.entries(offered)) {
    const choices = Object.entries(option.choices);
    if (!choices.some(([, facts]) => facts?.fonts !== undefined)) continue;
    const testsOption = new RegExp(`\\[\\s*data-md2pdf-option-${name}\\s*=`);
    const overridden = new Set(declarations.filter((d) => testsOption.test(d.selector)).map((d) => d.property));
    const shared = facesIn(unconditional.filter((d) => !overridden.has(d.property)));
    for (const [choice, facts] of choices) {
      const pair = `${name}=${choice}`;
      const fonts = facts?.fonts;
      if (!Array.isArray(fonts) || !fonts.length || !fonts.every((font) => typeof font === 'string' && font)) {
        found.push(`${pair} names no fonts`);
        continue;
      }
      const attribute = new RegExp(`\\[\\s*data-md2pdf-option-${name}\\s*=\\s*["']?${choice}["']?\\s*\\]`);
      const own = facesIn(choice === option.default ? unconditional.filter((d) => overridden.has(d.property)) : declarations.filter((d) => attribute.test(d.selector)))
        .filter((face) => !shared.includes(face));
      for (const font of fonts) {
        if (!faces.has(font)) found.push(`${pair} names ${font}, which has no @font-face rule`);
        if (named.has(font)) found.push(`${font} is named by ${named.get(font)} and ${pair}`);
        else named.set(font, pair);
        if (!own.includes(font)) found.push(`${pair} names ${font}, which isn't a face of its own`);
      }
      for (const face of own) if (!fonts.includes(face)) found.push(`${pair} uses ${face} without naming it`);
    }
  }
  return found;
}

// Whether a stylesheet only words the page's margin boxes: @page rules alone, setting at least one margin box,
// such as the words at the head of each page, which no element of the document shows. An unclosed rule isn't.
function pageHeadOnly(css) {
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  for (let at = rest.search(/@page\b/); at !== -1; at = rest.search(/@page\b/)) {
    let depth = 0;
    let end = rest.indexOf('{', at);
    for (; end !== -1 && end < rest.length; end++) {
      if (rest[end] === '{') depth++;
      else if (rest[end] === '}' && --depth === 0) break;
    }
    if (end === -1 || end === rest.length) return false;
    rules.push(rest.slice(at, end + 1));
    rest = rest.slice(0, at) + rest.slice(end + 1);
  }
  return rest.trim() === '' && rules.some((rule) => /@(?:top|bottom|left|right)-[a-z-]+\s*\{/.test(rule));
}

// In Chrome: how many elements each choice changes, as { "name=choice": count }, with a plain document last.
// For a choice without files, that is its attribute against a plain document. For one with files, each file
// is counted on its own against the attribute alone, and the count is the least of them, so every file has
// to change something. A print file that only words the margin boxes changes nothing a document shows, so it
// isn't counted: its choice is counted as one without files, by its attribute.
// Each document is a page of its own, since a stylesheet applies to the whole page.
function changedByChoice(css, offered, dir = join(ROOT, 'styles')) {
  const pairs = Object.entries(offered).flatMap(([name, option]) => Object.keys(option.choices).map((choice) => [name, choice]));
  const work = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const content = '<h1>Title</h1><p>Text with <strong>bold</strong> and <a href="#x">a link</a>.</p><ul><li>Item</li></ul>';
    const page = (pair, file) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>${css}${file ? `\n${readFileSync(join(dir, file), 'utf8')}` : ''}</style></head>
<body><article class="markdown-body"${pair ? ` data-md2pdf-option-${pair[0]}="${pair[1]}"` : ''}>${content}</article></body></html>`;
    // Each frame, and the frame it is compared with.
    const frames = [{ html: page(null), against: 0 }];
    const counted = pairs.map((pair) => {
      const facts = offered[pair[0]].choices[pair[1]];
      const alone = frames.push({ html: page(pair), against: 0 }) - 1;
      const files = [facts.css, facts.printCss].filter(Boolean).filter((file) => !pageHeadOnly(readFileSync(join(dir, file), 'utf8')))
        .map((file) => frames.push({ html: page(pair, file), against: alone }) - 1);
      return files.length ? files : [alone];
    });
    const plain = frames.push({ html: page(null), against: 0 }) - 1;
    writeFileSync(join(work, 'docs.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"></head>
<body>
<script>${SIGNATURE_JS}
  const frames = ${JSON.stringify(frames).replaceAll('<', '\\u003c')};
  for (const frame of frames) document.body.appendChild(document.createElement('iframe')).srcdoc = frame.html;
  window.probeOut = () => {
    const docs = [...document.querySelectorAll('iframe')].map((frame) => [...frame.contentDocument.querySelectorAll('html, body, body *')].map((el) => signature(el, [])));
    return docs.map((doc, i) => doc.filter((sig, at) => sig !== docs[frames[i].against][at]).length);
  };
</script>
</body></html>`);
    const changed = probeInChrome(join(work, 'docs.html'), work, { afterLoad: true });
    assert.equal(changed.length, frames.length);
    return { ...Object.fromEntries(pairs.map(([name, choice], i) => [`${name}=${choice}`, Math.min(...counted[i].map((at) => changed[at]))])), plain: changed[plain] };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test("a print file that only words the page's margin boxes is told from one that does more", () => {
  assert.ok(pageHeadOnly('/* head */\n@page {\n  @top-center { content: "SECRET"; }\n}\n'));
  assert.ok(pageHeadOnly('@page { margin: 1in; }\n@page :first { @top-left { content: ""; } }'));
  assert.ok(!pageHeadOnly('@page { background: red; }'));
  assert.ok(!pageHeadOnly('@page { @top-center { content: "x"; } }\nhtml, body { background: #fff; }'));
  assert.ok(!pageHeadOnly('html { color: red; }'));
  assert.ok(!pageHeadOnly('@page { @top-center { content: "x"; }'));
});

test("a style's CSS and its listed options agree, and the check can tell when they don't", () => {
  const check = (css, offered) => mismatches(css, offered, SAMPLER_DIR);
  assert.deepEqual(check(SAMPLER_CSS, SAMPLER), []);
  const without = (text) => {
    assert.ok(SAMPLER_CSS.includes(text));
    return SAMPLER_CSS.replace(text, 'x');
  };
  assert.deepEqual(check(without('data-md2pdf-option-hand="scrawl"'), SAMPLER), ['no rule or file for hand=scrawl']);
  assert.deepEqual(check(`${SAMPLER_CSS}\n.markdown-body[data-md2pdf-option-ink="blue"] { color: red }`, SAMPLER), ['the CSS uses unlisted option ink']);
  assert.deepEqual(check(`${SAMPLER_CSS}\n.markdown-body[data-md2pdf-option-hand=italic] { color: red }`, SAMPLER), ['the CSS uses unlisted choice hand=italic']);
  assert.deepEqual(check(`${SAMPLER_CSS}\n.markdown-body[data-md2pdf-option-hand="quill"] { color: red }`, SAMPLER), ['the CSS has a rule for the default hand=quill']);
  assert.deepEqual(check(`${SAMPLER_CSS}\n.markdown-body[data-md2pdf-option-hand] { color: red }`, SAMPLER), ['the CSS tests hand without a choice']);
  assert.deepEqual(check(SAMPLER_CSS, undefined).slice(0, 1), ['the CSS uses unlisted option hand']);
  assert.deepEqual(check('', { Hand: { label: '', default: 'a', choices: { b: { label: 'B' }, c: 'C' } } }), [
    'option name Hand', 'Hand has no label', "Hand's default a isn't a choice", 'no rule or file for Hand=b', 'Hand=c has no label', 'no rule or file for Hand=c',
  ]);
  // A choice's own files: they exist, sit under the styles folder, and the default has none.
  const paper = (aged, white = { label: 'White' }) => ({ paper: { label: 'Paper', default: 'white', choices: { white, aged: { label: 'Aged', ...aged } } } });
  assert.deepEqual(check('', paper({ css: 'sampler-paper.css' })), []);
  assert.deepEqual(check('', paper({ css: 'missing.css' })), ["paper=aged's file missing.css doesn't exist"]);
  assert.deepEqual(check('', paper({ printCss: '../sampler.css' })), ["paper=aged's file ../sampler.css isn't a path to a .css file under styles/"]);
  assert.deepEqual(check('', paper({ css: '/etc/hosts' })), ["paper=aged's file /etc/hosts isn't a path to a .css file under styles/"]);
  assert.deepEqual(check('', paper({ css: 3 })), ["paper=aged's file 3 isn't a path to a .css file under styles/"]);
  assert.deepEqual(check('', paper({})), ['no rule or file for paper=aged']);
  assert.deepEqual(check('', paper({ css: 'sampler-paper.css' }, { label: 'White', css: 'sampler-paper.css' })), ['the default paper=white loads files']);
});

test('every choice but the default changes the document, and the default changes nothing', () => {
  const changed = changedByChoice(SAMPLER_CSS, SAMPLER, SAMPLER_DIR);
  for (const pair of ['hand=copperplate', 'hand=scrawl', 'seal=star', 'paper=aged']) assert.ok(changed[pair] > 0, `${pair} changed nothing`);
  assert.deepEqual([changed['hand=quill'], changed['seal=none'], changed['paper=white'], changed.plain], [0, 0, 0, 0]);
  // A rule that sets nothing the style uses is caught: the check can fail.
  const idle = SAMPLER_CSS.replace('--sampler-font: "Marker Felt", fantasy;', '--sampler-unused: 1;');
  assert.notEqual(idle, SAMPLER_CSS);
  // So is a file that changes nothing, whichever of the two it is, even beside one that does.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'idle.css'), ':where(.markdown-body) { --sampler-unused: 1; }');
    writeFileSync(join(dir, 'page-only.css'), '@page { background: red; }');
    writeFileSync(join(dir, 'works.css'), 'html, body { background: rgb(244, 236, 216); }');
    const aged = (files) => {
      const offered = structuredClone(SAMPLER);
      offered.paper.choices.aged = { label: 'Aged', ...files };
      return offered;
    };
    const stillIdle = changedByChoice(idle, aged({ css: 'idle.css', printCss: 'works.css' }), dir);
    assert.deepEqual([stillIdle['hand=scrawl'], stillIdle['paper=aged']], [0, 0]);
    assert.equal(changedByChoice(SAMPLER_CSS, aged({ css: 'works.css', printCss: 'page-only.css' }), dir)['paper=aged'], 0);
    assert.ok(changedByChoice(SAMPLER_CSS, aged({ printCss: 'works.css' }), dir)['paper=aged'] > 0);
    // A print file that only words the page head is judged by the attribute, so with no rule for it the choice changes nothing.
    writeFileSync(join(dir, 'head-only.css'), '@page { @top-center { content: "AGED"; } }');
    assert.equal(changedByChoice(SAMPLER_CSS, aged({ printCss: 'head-only.css' }), dir)['paper=aged'], 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fonts letter's hands name agree with its @font-face rules, and the check can tell when they don't", () => {
  const css = ['', 'print'].map((dir) => readFileSync(join(ROOT, 'styles', dir, 'letter.css'), 'utf8')).join('\n');
  assert.deepEqual(fontMismatches(css, options.letter), []);
  assert.deepEqual(options.letter.hand.choices.quill.fonts, ['md2pdf Italianno']);
  const hands = (edit, styleCss = css) => {
    const offered = structuredClone(options.letter);
    edit(offered.hand.choices);
    return fontMismatches(styleCss, offered);
  };
  assert.deepEqual(hands((c) => { c.quill.fonts = ['md2pdf Italiano']; }), [
    'hand=quill names md2pdf Italiano, which has no @font-face rule', "hand=quill names md2pdf Italiano, which isn't a face of its own",
    'hand=quill uses md2pdf Italianno without naming it',
  ]);
  assert.deepEqual(hands((c) => { delete c.scrawl.fonts; }), ['hand=scrawl names no fonts']);
  assert.deepEqual(hands((c) => { c.round.fonts = ['md2pdf Zeyada']; }), [
    "hand=round names md2pdf Zeyada, which isn't a face of its own", 'hand=round uses md2pdf Dawning of a New Day without naming it',
    'md2pdf Zeyada is named by hand=round and hand=scrawl',
  ]);
  assert.deepEqual(hands((c) => { [c.quill.fonts, c.copperplate.fonts] = [c.copperplate.fonts, c.quill.fonts]; }), [
    "hand=quill names md2pdf Pinyon Script, which isn't a face of its own", 'hand=quill uses md2pdf Italianno without naming it',
    "hand=copperplate names md2pdf Italianno, which isn't a face of its own",
    'hand=copperplate uses md2pdf Pinyon Script without naming it',
  ]);
  // The default hand's face, and the shared face, each mistaken for the other.
  assert.deepEqual(hands((c) => { c.quill.fonts = ['md2pdf Courier Prime']; }), [
    "hand=quill names md2pdf Courier Prime, which isn't a face of its own", 'hand=quill uses md2pdf Italianno without naming it',
  ]);
  // A hand that also draws in the default's face.
  assert.deepEqual(hands(() => {}, css.replace('--md2pdf-font: "md2pdf Pinyon Script"', '--md2pdf-heading-font: "md2pdf Italianno";\n  --md2pdf-font: "md2pdf Pinyon Script"')), [
    'hand=copperplate uses md2pdf Italianno without naming it',
  ]);
  // The shared face, named by a hand.
  assert.deepEqual(hands((c) => { c.print.fonts.push('md2pdf Courier Prime'); }), ["hand=print names md2pdf Courier Prime, which isn't a face of its own"]);
  // A face renamed in the CSS, and a hand that changes face without saying so.
  assert.deepEqual(hands(() => {}, css.replace('font-family: "md2pdf Zeyada"', 'font-family: "md2pdf Zeyada Script"')), [
    'hand=scrawl names md2pdf Zeyada, which has no @font-face rule', "hand=scrawl names md2pdf Zeyada, which isn't a face of its own",
  ]);
  assert.deepEqual(hands(() => {}, css.replace('--md2pdf-font: "md2pdf Zeyada"', '--md2pdf-font: "md2pdf Reenie Beanie"')), [
    "hand=scrawl names md2pdf Zeyada, which isn't a face of its own", 'hand=scrawl uses md2pdf Reenie Beanie without naming it',
  ]);
});

test('only styles md2pdf has list options', () => {
  assert.deepEqual(Object.keys(options).filter((style) => !STYLE_NAMES.includes(style)), []);
});

for (const style of STYLE_NAMES) {
  test(`${style} style's CSS and its listed options agree`, () => {
    const css = ['', 'print'].map((dir) => readFileSync(join(ROOT, 'styles', dir, `${style}.css`), 'utf8')).join('\n');
    assert.deepEqual(mismatches(css, options[style]), []);
    assert.deepEqual(fontMismatches(css, options[style]), []);
    if (!options[style]) return;
    const changed = changedByChoice(css, options[style]);
    for (const [name, option] of Object.entries(options[style])) {
      for (const choice of Object.keys(option.choices)) {
        if (choice === option.default) assert.equal(changed[`${name}=${choice}`], 0, `the default ${name}=${choice} changed the document`);
        else assert.ok(changed[`${name}=${choice}`] > 0, `${name}=${choice} changed nothing`);
      }
    }
    assert.equal(changed.plain, 0);
  });
}

test('resolveOptions takes what the style offers, drops the defaults and names what it refuses', () => {
  assert.deepEqual(resolveOptions('sampler', { hand: 'copperplate', seal: 'none' }, REGISTRY), { hand: 'copperplate' });
  assert.deepEqual(resolveOptions('sampler', {}, REGISTRY), {});
  assert.deepEqual(resolveOptions('sampler', undefined, REGISTRY), {});
  assert.deepEqual(resolveOptions('classic', {}, REGISTRY), {});
  const refuses = (style, chosen, message, registry = REGISTRY) => assert.throws(() => resolveOptions(style, chosen, registry), { name: 'RangeError', message });
  refuses('classic', { hand: 'quill' }, 'style "classic" has no options. Styles with that option: sampler');
  refuses('classic', { ink: 'blue' }, 'style "classic" has no options');
  refuses('sampler', { ink: 'blue' }, 'style "sampler" has no option "ink". Its options: hand, seal, paper');
  refuses('sampler', { hand: 'quill' }, 'style "sampler" has no option "hand". Its options: paper. Styles with that option: other', { sampler: { paper: SAMPLER.paper }, other: { hand: SAMPLER.hand } });
  refuses('sampler', { hand: 'italic' }, 'style "sampler" has no "italic" for its hand option. Choices: quill, copperplate, scrawl');
  // Names every object inherits aren't options or choices, and a value is escaped for a host that shows the message.
  refuses('sampler', { constructor: 'x' }, /has no option "constructor"/);
  refuses('sampler', { hand: 'toString' }, /has no "toString" for its hand option/);
  refuses('toString', { hand: 'quill' }, 'style "toString" has no options. Styles with that option: sampler');
  refuses('sampler', { toString: 'x' }, 'style "sampler" has no option "toString". Its options: hand, seal, paper');
  refuses('sampler', { hand: '<script>' }, /has no "\\u003cscript\\u003e" for its hand option/);
  refuses('sampler', { hand: 3 }, /has no a number for its hand option/);
  // md2pdf's own registry is the default.
  assert.throws(() => resolveOptions('classic', { hand: 'quill' }), /style "classic" has no options/);
});

test("optionFiles lists the stylesheets a document's choices add", () => {
  assert.deepEqual(optionFiles('sampler', { paper: 'aged', hand: 'scrawl' }, REGISTRY), { css: ['sampler-paper.css'], printCss: ['print/sampler-paper.css'] });
  assert.deepEqual(optionFiles('sampler', { paper: 'white' }, REGISTRY), { css: [], printCss: [] });
  assert.deepEqual(optionFiles('sampler', undefined, REGISTRY), { css: [], printCss: [] });
  assert.deepEqual(optionFiles('classic'), { css: [], printCss: [] });
  assert.throws(() => optionFiles('sampler', { paper: 'torn' }, REGISTRY), /has no "torn" for its paper option/);
  assert.throws(() => optionFiles('sampler', { constructor: 'x' }, REGISTRY), /has no option "constructor"/);
});

test("buildDocument writes a document's options on its article, and nothing when there are none", () => {
  const article = (options) => buildDocument({ bodyHtml: '<p>x</p>', title: 't', css: '', ...(options !== undefined && { options }) }).match(/<article[^>]*>/)[0];
  assert.equal(article(undefined), '<article class="markdown-body">');
  assert.equal(article({}), '<article class="markdown-body">');
  assert.equal(article({ hand: 'copperplate', seal: 'star' }), '<article class="markdown-body" data-md2pdf-option-hand="copperplate" data-md2pdf-option-seal="star">');
  for (const options of [{ hand: '"><script>alert(1)</script>' }, { 'x onload=alert(1)': 'a' }, { hand: 'Quill' }, { hand: '' }, { hand: 3 }, { hand: 'a--b' }, { '-hand': 'a' }]) {
    assert.throws(() => article(options), { name: 'TypeError', message: /^buildDocument: option .* isn't a style option/ }, JSON.stringify(options));
  }
  for (const options of [null, 'hand', ['hand'], 3]) {
    assert.throws(() => article(options), { name: 'TypeError', message: /^buildDocument: options must be an object/ }, JSON.stringify(options));
  }
  assert.throws(() => article({ hand: '<b>' }), { message: /choice "\\u003cb\\u003e"/ });
});

test('--option arguments are read as name=choice', () => {
  assert.deepEqual({ ...parsePairs([]) }, {});
  assert.deepEqual({ ...parsePairs(['hand=quill', 'seal=star', 'hand=scrawl']) }, { hand: 'scrawl', seal: 'star' });
  assert.deepEqual({ ...parsePairs(['hand=a=b']) }, { hand: 'a=b' });
  // A name every object inherits is kept, so it is refused and not dropped.
  assert.deepEqual(Object.keys(parsePairs(['__proto__=x'])), ['__proto__']);
  assert.throws(() => resolveOptions('sampler', { ...parsePairs(['__proto__=x']) }, REGISTRY), /has no option "__proto__"/);
  assert.throws(() => rememberOptions({}, 'sampler', parsePairs(['__proto__=x']), REGISTRY), /has no option "__proto__"/);
  for (const pair of ['hand', '=quill', 'hand=', '']) assert.throws(() => parsePairs([pair]), { name: 'RangeError', message: `--option takes <name>=<choice>, not "${pair}"` });
});

test("the config remembers each style's options apart, and forgets a default", () => {
  let config = rememberOptions({ style: 'sampler' }, 'sampler', { hand: 'copperplate' }, REGISTRY);
  assert.deepEqual(config, { style: 'sampler', options: { sampler: { hand: 'copperplate' } } });
  config = rememberOptions(config, 'sampler', { seal: 'star' }, REGISTRY);
  assert.deepEqual(config.options, { sampler: { hand: 'copperplate', seal: 'star' } });
  assert.deepEqual(storedOptions(config, 'sampler', REGISTRY), { chosen: { hand: 'copperplate', seal: 'star' }, warnings: [] });
  // Another style's choices aren't this one's, and setting a style without options keeps the others'.
  assert.deepEqual(storedOptions(config, 'classic', REGISTRY), { chosen: {}, warnings: [] });
  assert.deepEqual(rememberOptions({ ...config, style: 'classic' }, 'classic', {}, REGISTRY), { ...config, style: 'classic' });
  config = rememberOptions(config, 'sampler', { hand: 'quill' }, REGISTRY);
  assert.deepEqual(config.options, { sampler: { seal: 'star' } });
  assert.deepEqual(rememberOptions(config, 'sampler', { seal: 'none' }, REGISTRY), { style: 'sampler' });
  assert.throws(() => rememberOptions(config, 'sampler', { hand: 'italic' }, REGISTRY), /has no "italic" for its hand option/);
  assert.throws(() => rememberOptions(config, 'classic', { hand: 'quill' }, REGISTRY), /style "classic" has no options/);
});

test('a remembered choice the style no longer offers warns and is left out', () => {
  const config = { style: 'sampler', options: { sampler: { hand: 'italic', seal: 'star', ink: 'blue' }, classic: { hand: 'quill' }, toString: 3 } };
  assert.deepEqual(storedOptions(config, 'sampler', REGISTRY), {
    chosen: { seal: 'star' },
    warnings: [
      'config option "hand" ("italic") for style "sampler" no longer exists; using the default',
      'config option "ink" ("blue") for style "sampler" no longer exists; using the default',
    ],
  });
  assert.deepEqual(storedOptions(config, 'classic', REGISTRY).warnings, ['config option "hand" ("quill") for style "classic" no longer exists; using the default']);
  // A name from the config is escaped, so it can't write control characters to the terminal.
  assert.deepEqual(storedOptions({ options: { sampler: { 'a\x1b[31m': 'x' } } }, 'sampler', REGISTRY).warnings, ['config option "a\\u001b[31m" ("x") for style "sampler" no longer exists; using the default']);
  // Remembering a new choice drops the stale ones.
  assert.deepEqual(rememberOptions(config, 'sampler', { hand: 'scrawl' }, REGISTRY).options.sampler, { seal: 'star', hand: 'scrawl' });
  for (const broken of [{ options: 'x' }, { options: ['x'] }, { options: { sampler: 'x' } }, { options: null }, {}]) {
    assert.deepEqual(storedOptions(broken, 'sampler', REGISTRY), { chosen: {}, warnings: [] });
    assert.deepEqual(storedOptions(broken, 'toString', REGISTRY), { chosen: {}, warnings: [] });
  }
});

test("--list-styles' lines name each option's choices, the default and the remembered one", () => {
  assert.deepEqual(optionLines('sampler', {}, REGISTRY), ['      hand: quill (default), copperplate, scrawl', '      seal: none (default), star', '      paper: white (default), aged']);
  assert.deepEqual(optionLines('sampler', { options: { sampler: { hand: 'scrawl' } } }, REGISTRY)[0], '      hand: quill (default), copperplate, scrawl; set to scrawl');
  assert.deepEqual(optionLines('classic', {}, REGISTRY), []);
  assert.deepEqual(optionLines('toString', {}, REGISTRY), []);
  // None may read as a style's own line: the tests, print-test.js and print-all.sh take a marker, a space and a name as a style.
  for (const line of optionLines('sampler', {}, REGISTRY)) assert.doesNotMatch(line, /^. \S+$/);
  assert.equal(describeChosen({ hand: 'scrawl', seal: 'star' }), 'hand: scrawl, seal: star');
  assert.equal(describeChosen({}), '');
});

test('the CLI refuses an option the style does not offer, and a malformed one', () => {
  const dir = workspace();
  rmSync(CONFIG, { force: true });
  let r = run('-s', 'classic', '--option', 'hand=quill', join(dir, 'sample.md'));
  assert.equal(r.status, 2);
  assert.equal(r.stderr, 'md2pdf: style "classic" has no options. Styles with that option: letter\n');
  r = run('-s', 'letter', '--option', 'hand=italic', join(dir, 'sample.md'));
  assert.equal(r.status, 2);
  assert.equal(r.stderr, 'md2pdf: style "letter" has no "italic" for its hand option. Choices: quill, copperplate, cursive, round, scrawl, print\n');
  r = run('-s', 'letter', '--option', 'ink=blue', join(dir, 'sample.md'));
  assert.equal(r.status, 2);
  assert.equal(r.stderr, 'md2pdf: style "letter" has no option "ink". Its options: hand\n');
  r = run('-s', 'classic', '--option', '__proto__=x', join(dir, 'sample.md'));
  assert.equal(r.status, 2);
  assert.equal(r.stderr, 'md2pdf: style "classic" has no options\n');
  r = run('--option', 'hand', join(dir, 'sample.md'));
  assert.equal(r.status, 2);
  assert.equal(r.stderr, 'md2pdf: --option takes <name>=<choice>, not "hand"\n');
  r = run('--set-style', 'classic', '--option', 'hand=quill');
  assert.equal(r.status, 2);
  assert.equal(r.stderr, 'md2pdf: style "classic" has no options. Styles with that option: letter\n');
  assert.throws(() => readFileSync(CONFIG), { code: 'ENOENT' });
});

test('the CLI prints with a chosen option, remembers one for its style and lists it', () => {
  const dir = workspace();
  rmSync(CONFIG, { force: true });
  // The document's own element: a style's comments can show one too.
  const article = () => readFileSync(join(dir, 'sample.html'), 'utf8').split('<body>')[1].match(/<article[^>]*>/)[0];
  try {
    let r = run('--html', '-s', 'letter', '--option', 'hand=copperplate', join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(article(), '<article class="markdown-body" data-md2pdf-option-hand="copperplate">');
    // The default choice writes nothing, and neither does naming none.
    run('--html', '-s', 'letter', '--option', 'hand=quill', join(dir, 'sample.md'));
    assert.equal(article(), '<article class="markdown-body">');
    run('--html', '-s', 'letter', join(dir, 'sample.md'));
    assert.equal(article(), '<article class="markdown-body">');

    // Remembered with the style, used whenever that style is, and by no other.
    r = run('--set-style', 'letter', '--option', 'hand=scrawl');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'Default style is now "letter" (hand: scrawl).\n');
    assert.deepEqual(JSON.parse(readFileSync(CONFIG, 'utf8')), { style: 'letter', options: { letter: { hand: 'scrawl' } } });
    assert.match(run('--list-styles').stdout, /^\* letter\n {6}hand: quill \(default\), copperplate, cursive, round, scrawl, print; set to scrawl$/m);
    run('--html', join(dir, 'sample.md'));
    assert.equal(article(), '<article class="markdown-body" data-md2pdf-option-hand="scrawl">');
    r = run('--html', '-s', 'classic', join(dir, 'sample.md'));
    assert.equal(r.stderr, '');
    assert.equal(article(), '<article class="markdown-body">');
    // --option wins over the remembered choice for one conversion, the default included.
    run('--html', '--option', 'hand=print', join(dir, 'sample.md'));
    assert.equal(article(), '<article class="markdown-body" data-md2pdf-option-hand="print">');
    run('--html', '--option', 'hand=quill', join(dir, 'sample.md'));
    assert.equal(article(), '<article class="markdown-body">');
    // Switching styles keeps it for later; setting the default forgets it.
    run('--set-style', 'classic');
    assert.deepEqual(JSON.parse(readFileSync(CONFIG, 'utf8')), { style: 'classic', options: { letter: { hand: 'scrawl' } } });
    run('--set-style', 'letter', '--option', 'hand=quill');
    assert.deepEqual(JSON.parse(readFileSync(CONFIG, 'utf8')), { style: 'letter' });
  } finally {
    rmSync(CONFIG, { force: true });
  }
});

test('a config that remembers an option the style lacks still converts, with a warning', () => {
  const dir = workspace();
  writeFileSync(CONFIG, JSON.stringify({ style: 'classic', options: { classic: { hand: 'quill' } } }));
  try {
    const r = run('--html', join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /^md2pdf: config option "hand" \("quill"\) for style "classic" no longer exists; using the default$/m);
    assert.match(readFileSync(join(dir, 'sample.html'), 'utf8'), /<article class="markdown-body">/);
    // --set-style keeps the rest of the config and clears what the style can't use.
    assert.equal(run('--set-style', 'classic').status, 0);
    assert.deepEqual(JSON.parse(readFileSync(CONFIG, 'utf8')), { style: 'classic' });
  } finally {
    rmSync(CONFIG, { force: true });
  }
});
