import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import hljs from 'highlight.js';
import { createRenderer } from '../lib/render.js';
import { pageMargins } from '../lib/styles.js';
import { CLI, run, contrast, pageCount, pdfFonts, workspace, probeInChrome, STYLE_NAMES, screenCss } from './helpers.js';

test('classic style renders with its own stylesheet', () => {
  const dir = workspace();
  const r = run('-s', 'classic', '--html', join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(dir, 'sample.html'), 'utf8');
  assert.match(html, /Iowan Old Style/);
  assert.doesNotMatch(html, /color-scheme: light/);
  assert.ok(existsSync(join(dir, 'sample.pdf')));
});

for (const [style, marker] of [
  ['academic', /counter\(h2\) "\." counter\(h3\)/],
  ['modern', /Avenir Next/],
  ['report', /content: var\(--document-title\)/],
  ['resume', /h1 \+ p/],
  ['worksheet', /md2pdf Andika/],
  ['gothic', /md2pdf Grenze Gotisch/],
  ['sandwake', /md2pdf Michroma/],
  ['elvish', /md2pdf Cormorant Unicase/],
  ['cyberpunk', /md2pdf Chakra Petch/],
  ['newspaper', /md2pdf Bodoni Moda/],
  ['fiendish', /md2pdf Cinzel/],
  ['wanted', /md2pdf Holtwood One SC/],
  ['letter', /md2pdf Italianno/],
  ['spellbook', /md2pdf Alegreya/],
  ['cipher', /md2pdf Courier Prime/],
  ['case-files', /md2pdf Saira Stencil One/],
]) {
  test(`${style} style renders with its own stylesheet`, () => {
    const dir = workspace();
    const r = run('-s', style, '--html', join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(dir, 'sample.html'), 'utf8'), marker);
    assert.ok(pageCount(join(dir, 'sample.pdf')) >= 1);
  });
}

for (const style of STYLE_NAMES) {
  test(`the CLI prints ${style} with its print rules`, () => {
    const dir = workspace();
    const r = run('-s', style, '--html', join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.match(readFileSync(join(dir, 'sample.html'), 'utf8'), new RegExp(`@page \\{\\s*margin: ${pageMargins[style]};`));
    // The sample's formulas print in KaTeX's own fonts, not ones the style substitutes.
    const fonts = pdfFonts(join(dir, 'sample.pdf'));
    for (const font of ['KaTeX_Main-Regular', 'KaTeX_Math-Italic']) assert.ok(fonts.includes(font), `${font} in ${fonts}`);
  });

  test(`${style} style colors highlighted code`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
    try {
      const code = createRenderer({ hljs }).render('```js\nconst s = "x"; // note\n```');
      writeFileSync(join(dir, 'hl.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body><article class="markdown-body">${code}</article>
<script>
  const color = (sel) => getComputedStyle(document.querySelector(sel)).color;
  window.probeOut = {
    code: color('pre code'), keyword: color('.hljs-keyword'), string: color('.hljs-string'), comment: color('.hljs-comment'),
    background: ['pre code', 'pre', '.markdown-body', 'body'].map((sel) => getComputedStyle(document.querySelector(sel)).backgroundColor),
  };
</script></body></html>`);
      const c = probeInChrome(join(dir, 'hl.html'), dir);
      for (const token of ['keyword', 'string', 'comment']) assert.notEqual(c[token], c.code, `${token} has the plain code color`);
      // The nearest background that isn't transparent; the page is white without one.
      const background = c.background.find((bg) => !/^rgba\(.*, 0\)$/.test(bg)) ?? 'rgb(255, 255, 255)';
      assert.ok(contrast(c.comment, background) >= 4.5, `comment ${c.comment} on ${background}: ${contrast(c.comment, background).toFixed(2)}:1`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
