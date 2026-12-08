import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, CONFIG, run, workspace, probeInChrome, screenCss, allFeaturesHtml, SIGNATURE_JS } from './helpers.js';
import { options } from '../lib/styles.js';

// Each style's themed paper: [style, the facts on its paper=themed choice].
const PAPERS = Object.entries(options).filter(([, offered]) => offered.paper).map(([style, offered]) => [style, offered.paper.choices.themed]);
const read = (file) => readFileSync(join(ROOT, 'styles', file), 'utf8');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('the styles with a themed paper are the ones built so far', () => {
  assert.deepEqual(PAPERS.map(([style]) => style), ['sandwake', 'elvish', 'cyberpunk', 'spellbook', 'cipher', 'case-files']);
  assert.deepEqual(PAPERS.filter(([, facts]) => facts.dark).map(([style]) => style), ['cyberpunk']);
});

for (const [style, facts] of PAPERS) {
  test(`${style}'s paper colour is the one its stylesheets write`, () => {
    assert.match(facts.color, /^#[0-9a-f]{6}$/);
    assert.equal(typeof facts.dark, 'boolean');
    assert.deepEqual([facts.css, facts.printCss], [`paper/${style}.css`, `paper/print/${style}.css`]);
    // The document's background, the page to its edges, and the root behind the document.
    assert.deepEqual([...code(read(facts.css)).matchAll(/--md2pdf-background:\s*([^;]+);/g)].map((m) => m[1]), [facts.color]);
    const print = code(read(facts.printCss));
    assert.deepEqual([...print.matchAll(/@page\s*\{\s*background:\s*([^;]+);/g)].map((m) => m[1]), [facts.color]);
    assert.deepEqual([...print.matchAll(/html,\s*body\s*\{\s*background:\s*([^;]+);/g)].map((m) => m[1]), [facts.color]);
  });
}

// The rules of `styleCss` that write a colour and have no rule of the same selector in `paperCss`. A dark paper
// has to answer every one, since a colour chosen for white paper can't be trusted on it.
function unanswered(styleCss, paperCss) {
  const rules = (css) => [...code(css).replace(/@font-face\s*\{[^}]*\}/g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .map((m) => [m[1].replace(/\s+/g, ' ').trim(), m[2]]);
  const answered = new Set(rules(paperCss).map(([selector]) => selector));
  return rules(styleCss).filter(([selector, body]) => /(?:#|%23)[0-9a-f]{3,8}\b/i.test(body) && !answered.has(selector)).map(([selector]) => selector);
}

for (const [style, facts] of PAPERS.filter(([, f]) => f.dark)) {
  test(`${style}'s dark paper answers every rule that writes a colour`, () => {
    assert.deepEqual(unanswered(read(`${style}.css`), read(facts.css)), []);
    assert.deepEqual(unanswered(read(`print/${style}.css`), read(facts.printCss)), []);
    // The check can fail: a colour added to the style, and a rule dropped from the paper.
    assert.deepEqual(unanswered(`${read(`${style}.css`)}\n.markdown-body kbd { color: #123456; }`, read(facts.css)), ['.markdown-body kbd']);
    const dropped = read(facts.css).replace(/\.markdown-body h2 \{[^}]*\}/, '');
    assert.notEqual(dropped, read(facts.css));
    assert.deepEqual(unanswered(read(`${style}.css`), dropped), ['.markdown-body h2']);
  });
}

// What a paper's on-screen stylesheet does to a document of every element the styles target, beyond recolouring
// it: each property that changes in more than its colours, and each text colour of the white document that
// becomes two different colours, which is how a rule the paper outranks by coming later shows (#187's review:
// a footnote number that gained a list number's box, a quote callout that took a note's teal). `apart` matches
// the elements whose text is recoloured on purpose unlike the rest.
function beyondColour(style, paperCss, apart = null) {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const page = (css, attr) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head>
<body><article class="markdown-body"${attr}>${allFeaturesHtml()}</article></body></html>`;
    const frames = [page(screenCss(style), ''), page(`${screenCss(style)}\n${paperCss}`, ' data-md2pdf-option-paper="themed"')];
    writeFileSync(join(dir, 'docs.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"></head>
<body>
<script>${SIGNATURE_JS}
  const frames = ${JSON.stringify(frames).replaceAll('<', '\\u003c')};
  for (const html of frames) document.body.appendChild(document.createElement('iframe')).srcdoc = html;
  window.probeOut = () => {
    const [white, themed] = [...document.querySelectorAll('iframe')].map((frame) => [...frame.contentDocument.querySelectorAll('.markdown-body, .markdown-body *')]);
    const plain = (line) => line.replace(/url\\("data:[^"]*"\\)/g, 'IMAGE').replace(/(?:rgba?|color)\\([^()]*\\)/g, 'COLOUR');
    const name = (el) => el.tagName.toLowerCase() + (el.getAttribute('class') ? '.' + el.getAttribute('class').split(' ').join('.') : '');
    const shape = [];
    const became = new Map();
    white.forEach((el, i) => {
      const was = signature(el, []).split('\\n');
      const now = signature(themed[i], []).split('\\n');
      was.forEach((line, at) => {
        if (line !== now[at] && plain(line) !== plain(now[at])) shape.push(name(el) + ' ' + line + ' -> ' + now[at]);
        if (!/^(?:::before|::after)? color: /.test(line) || ${JSON.stringify(apart)} && el.closest(${JSON.stringify(apart)})) return;
        const [from, to] = [line, now[at]].map((l) => l.slice(l.indexOf(': ') + 2));
        if (!became.has(from)) became.set(from, new Map());
        if (!became.get(from).has(to)) became.get(from).set(to, name(el));
      });
    });
    const split = [...became].filter(([, to]) => to.size > 1).map(([from, to]) => from + ' became ' + [...to].map(([colour, el]) => colour + ' (' + el + ')').join(' and '));
    return { shape: shape.slice(0, 12), split };
  };
</script>
</body></html>`);
    return probeInChrome(join(dir, 'docs.html'), dir, { afterLoad: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Cyberpunk keeps its lime marker and its yellow warning bar, so the text on them stays dark.
const APART = { cyberpunk: 'mark, .markdown-alert-warning .markdown-alert-title' };

for (const [style, facts] of PAPERS) {
  test(`${style}'s paper only recolours the document, each colour the same way everywhere`, () => {
    assert.deepEqual(beyondColour(style, read(facts.css), APART[style]), { shape: [], split: [] });
  });
}

test('the check on a paper tells a changed shape and a colour that splits', () => {
  const paper = read('paper/sandwake.css');
  const { shape } = beyondColour('sandwake', `${paper}\n.markdown-body h2 { border: 3px solid #123456; }`);
  assert.ok(shape.some((line) => /^h2 .*border-block-end-width: 0px -> .*3px/.test(line)), shape.join('\n'));
  const { split } = beyondColour('sandwake', `${paper}\n.markdown-body h2 { color: #123456; }`);
  assert.equal(split.length, 1, split.join('\n'));
  assert.match(split[0], /became rgb\(18, 52, 86\) \(h2\) and |and rgb\(18, 52, 86\) \(h2\)/);
});

test('--option paper=themed loads the paper after the style, and white loads nothing', () => {
  const dir = workspace();
  rmSync(CONFIG, { force: true });
  const html = (...args) => {
    const r = run('-s', 'sandwake', '--html', ...args, join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(join(dir, 'sample.html'), 'utf8');
  };
  const themed = html('--option', 'paper=themed');
  const at = (text) => {
    const i = themed.indexOf(text);
    assert.notEqual(i, -1, `${text} is missing`);
    return i;
  };
  // The style's white, the paper's sand, the print file's white root, the paper's sand root and page.
  const order = [at('--md2pdf-background: #fff;'), at('--md2pdf-background: #f4ead8;'), at('margin: 0;\n  background: #fff;'), at('@page {\n  background: #f4ead8;')];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(themed, /<article class="markdown-body" data-md2pdf-option-paper="themed">/);
  const plain = html();
  assert.equal(html('--option', 'paper=white'), plain);
  assert.doesNotMatch(plain, /#f4ead8/);
  const r = run('-s', 'classic', '--option', 'paper=themed', join(dir, 'sample.md'));
  assert.equal(r.status, 2);
  assert.equal(r.stderr, 'md2pdf: style "classic" has no options. Styles with that option: sandwake, elvish, cyberpunk, spellbook, cipher, case-files\n');
});
