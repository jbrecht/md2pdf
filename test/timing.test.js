import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';
import { createRenderer, headingText, titleOf } from '../lib/render.js';
import { CLI, FIXTURES, untrustedRenderer } from './helpers.js';

test('callouts, inline footnotes and nested formulas stay in proportion and fast (#51, #53)', async () => {
  const { default: katex } = await import('katex');
  const md = createRenderer({ hljs, html: false, idPrefix: 'doc-', math: { katex } });
  const count = (html, text) => html.split(text).length - 1;

  // An icon is about 1 KB, so only the first 200 callouts draw one; the rest keep an empty svg.
  const callouts = '>[!tip]\n\n'.repeat(20000);
  const c = md.render(callouts);
  assert.ok(c.length < callouts.length * 30, `${c.length / callouts.length}x`);
  assert.equal(count(c, '<path'), 200);
  assert.equal(count(c, '<svg class="octicon"'), 20000);
  // The count starts again with each render.
  assert.equal(count(md.render('>[!tip]\n\n'), '<path'), 1);

  // The first 1,000 inline footnotes are footnotes and the rest stay text.
  const n = md.render('^[a] '.repeat(3000));
  assert.equal(count(n, 'class="footnote-item"'), 1000);
  assert.equal(count(n, '^[a]'), 2000);
  assert.ok(md.render('^[]'.repeat(100000)).length < 100000 * 3 * 10);

  // 100 levels nest, 101 don't, in a displayed and an inline formula.
  const braces = (depth) => `${'{'.repeat(depth)}x${'}'.repeat(depth)}`;
  for (const [open, close] of [['$$', '$$'], ['$', '$']]) {
    assert.doesNotMatch(md.render(`${open}${braces(100)}${close}`), /katex-error/);
    assert.match(md.render(`${open}${braces(101)}${close}`), /nested over 100 levels deep/);
  }
  // Formulas nested past 100 levels are refused before KaTeX runs; ordinary nesting renders.
  const nested = (depth) => `$$${'\\frac{'.repeat(depth)}x${'}{y}'.repeat(depth)}$$\n\n`;
  const start = performance.now();
  const deep = md.render(nested(700).repeat(1000));
  const ms = performance.now() - start;
  assert.ok(ms < 1000, `${ms} ms`);
  assert.equal(count(deep, 'katex-error'), 1000);
  assert.match(deep, /nested over 100 levels deep/);
  assert.match(md.render(nested(50)), /class="katex-html"/);
  assert.doesNotMatch(md.render(nested(50)), /katex-error/);
  // A brace after a backslash isn't a level.
  assert.doesNotMatch(md.render(`$$${'\\{'.repeat(300)}x${'\\}'.repeat(300)}$$`), /nested over/);
});

// A fenced code block in `lang`.
const fence = (lang, code) => `\`\`\`${lang}\n${code}\n\`\`\`\n\n`;

test('highlightBudget limits the time each render spends highlighting', () => {
  const js = 'let a = 1; // one\nconst b = "two";\n'.repeat(600);
  const whole = createRenderer({ hljs }).render(fence('js', js));
  // Under a budget, a block over 4 KB is highlighted in pieces that join up to the same HTML.
  assert.ok(js.length > 4 * 4096);
  assert.equal(createRenderer({ hljs, highlightBudget: 1e9 }).render(fence('js', js)), whole);
  // A piece without a line break in it ends before 4096 characters rather than inside a surrogate pair,
  // which would leave a half in each of two string spans.
  const emoji = `x = "${'a'.repeat(4090)}\u{1F600}bbb";`;
  assert.doesNotMatch(createRenderer({ hljs, highlightBudget: 1e9 }).render(fence('js', emoji)),
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);

  // Out of budget, code is escaped without colour.
  assert.equal(createRenderer({ hljs, highlightBudget: 0 }).render(fence('js', 'a < "b"')),
    '<pre><code class="hljs language-js">a &lt; &quot;b&quot;</code></pre>\n');
  // html: false sets a budget: the end of a long, slow block is left without colour.
  const slow = createRenderer({ hljs, html: false }).render(fence('ini', `${'a'.repeat(65536)}\nend = 1`));
  assert.ok(slow.endsWith('\nend = 1</code></pre>\n'), 'the end of the block is highlighted');
  // Each render has the whole budget.
  const md = createRenderer({ hljs, highlightBudget: 50 });
  md.render(fence('ini', 'a'.repeat(65536)));
  assert.match(md.render(fence('js', 'let a')), /<span class="hljs-keyword">let<\/span>/);

  for (const bad of [-1, '100', NaN, null]) {
    assert.throws(() => createRenderer({ hljs, highlightBudget: bad }), TypeError, String(bad));
  }
});

test('adversarial Markdown renders in about the time markdown-it takes', async () => {
  const md = createRenderer({ hljs, html: false });
  const withMath = await untrustedRenderer();
  const base = new MarkdownIt();
  const elapsed = (f) => {
    const t = performance.now();
    f();
    return performance.now() - t;
  };
  // Each took seconds or more before #32, most growing with the square of the length.
  const cases = {
    'identical headings': ['# a\n'.repeat(15000), md],
    'unclosed wikilinks': ['[[a]'.repeat(50000), md],
    'callouts': ['> [!note]\n\n'.repeat(40000), md],
    'a long callout marker': [`> [!note]${' '.repeat(80000)}${String.fromCharCode(0x2028)}x`, md],
    'footnotes': [`${Array.from({ length: 20000 }, (_, i) => `x[^${i}]`).join('\n')}\n\n${Array.from({ length: 20000 }, (_, i) => `[^${i}]: n`).join('\n\n')}`, md],
    'unclosed footnote references': [`x[^1] ${'[^'.repeat(60000)}\n\n[^1]: x\n`, md],
    'a task list': ['- [ ] x\n'.repeat(25000), md],
    'inline $ openers': [' $x'.repeat(40000), withMath],
    '\\( openers': ['\\('.repeat(80000), withMath],
    'unclosed environments': ['\\begin{a}\n\n'.repeat(40000), withMath],
    'quoted formulas closed after the quotes': [`${'> \\[x\n\n'.repeat(2000)}\\]`, withMath],
    'quoted list formulas closed after the quotes': [`${'> - \\begin{a}\n\n'.repeat(2000)}\\end{a}`, withMath],
    // Highlighting, which took seconds before #47.
    'ini code': [fence('ini', 'a'.repeat(65536)), md],
    'many ini blocks': [fence('ini', 'a'.repeat(1024)).repeat(400), md],
    'livescript code': [fence('livescript', '$'.repeat(65536)), md],
    'C# code in short lines': [fence('csharp', `${'a '.repeat(60)}\n`.repeat(540)), md],
  };
  const slow = [];
  for (const [name, [src, renderer]] of Object.entries(cases)) {
    const limit = 4 * elapsed(() => base.render(src)) + 500;
    const took = elapsed(() => renderer.render(src));
    if (took >= limit) slow.push(`${name}: ${Math.round(took)} ms, limit ${Math.round(limit)} ms`);
  }
  for (const [name, title] of [
    ['spaces', `a${' '.repeat(50000)}b`],
    ['quotes and comments before a lone \\r', `"${'"#'.repeat(80000)}\rx`],
    ['comments before a line separator', `a${' #'.repeat(80000)}\u2028x`],
    ['block scalars', `${'>\n\n \ntitle: '.repeat(80000)}>`],
  ]) {
    const took = elapsed(() => titleOf(`---\ntitle: ${title}\n---\n`, 'stem'));
    if (took >= 500) slow.push(`titleOf, ${name}: ${Math.round(took)} ms`);
  }
  // Many tokens that may close an h1 but don't: titleOf looks for the h1 again only as its HTML doubles.
  for (const [name, src] of [
    ['an unclosed h1, then </h1 in attributes', `<h1>a\n\n${'<img alt="</h1>">\n\n'.repeat(20000)}`],
    ['</h1 in comments, then a heading', `${'<!-- </h1> -->\n\n'.repeat(20000)}# end`],
  ]) {
    const took = elapsed(() => titleOf(src, 'stem'));
    if (took >= 500) slow.push(`titleOf, ${name}: ${Math.round(took)} ms`);
  }
  // Raw HTML in the running header, before #100.
  for (const [name, html] of [['unclosed h1s', '<h1>a'.repeat(60000)], ['unclosed tags in an h1', `<h1>${'<a'.repeat(60000)}</h1>`]]) {
    const took = elapsed(() => headingText(html));
    if (took >= 500) slow.push(`headingText, ${name}: ${Math.round(took)} ms`);
  }
  assert.deepEqual(slow, []);
});

test('a Chrome that never exits is stopped after the timeout, with a message and nothing left behind (#159)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const bin = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  // A stand-in Chrome that says something, then never exits. Like a stalled headless Chrome, it
  // ignores SIGINT and SIGTERM.
  const started = join(bin, 'started');
  const chrome = join(bin, 'chrome');
  writeFileSync(chrome, `#!/bin/sh\ntrap '' INT TERM HUP\necho $$ > '${started}'\necho 'stalled' >&2\nexec sleep 60\n`, { mode: 0o755 });
  try {
    const began = Date.now();
    const r = spawnSync(process.execPath, [CLI, '-o', join(tmp, 'out.pdf'), join(FIXTURES, 'sample.md')], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tmp, CHROME_PATH: chrome, MD2PDF_CHROME_TIMEOUT: '1' },
      timeout: 30_000,
      killSignal: 'SIGKILL',
    });
    assert.equal(r.status, 1, `${r.error ?? ''}\n${r.stderr}`);
    assert.ok(Date.now() - began < 20_000, 'it gave up at the timeout, not when the stand-in exited');
    assert.equal(
      r.stderr,
      `md2pdf: ${join(FIXTURES, 'sample.md')}: Chrome didn't respond within 1 second, so md2pdf stopped it. It may be updating; try again in a moment.\n` +
        '  If the document is just slow to print, give Chrome longer: MD2PDF_CHROME_TIMEOUT=300 md2pdf notes.md\n' +
        '  If it keeps failing, set CHROME_PATH to a different Chrome-based browser.\n' +
        `  Chrome: ${chrome}\n` +
        "  Chrome's output:\n    stalled\n",
    );
    assert.equal(r.stdout, '');
    assert.deepEqual(readdirSync(tmp), []);
    assert.throws(() => process.kill(Number(readFileSync(started, 'utf8')), 0), { code: 'ESRCH' }, 'Chrome was stopped');
  } finally {
    try {
      process.kill(Number(readFileSync(started, 'utf8')), 'SIGKILL');
    } catch {
      // Already gone, or never started.
    }
    rmSync(bin, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});
