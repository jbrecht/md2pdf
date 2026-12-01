import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { require, ROOT, probeInChrome, STYLE_NAMES, screenCss, allFeaturesHtml, SIGNATURE_JS } from './helpers.js';

for (const style of STYLE_NAMES) {
  test(`${style} style's documented variables can be overridden for one document`, () => {
    // The variables are the ones declared in the style's first rule, which documents them.
    const own = readFileSync(join(ROOT, 'styles', `${style}.css`), 'utf8');
    const vars = [...own.match(/\n:where\(\.markdown-body\) \{([^}]*)\}/)[1].matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]);
    // Every style uses the same names: all of these, plus a rule color and surface color if it has them.
    const required = ['font-size', 'leading', 'space', 'background', 'text', 'muted', 'accent', 'font', 'heading-font', 'code-font'];
    const optional = ['rule', 'surface'];
    assert.deepEqual(required.filter((name) => !vars.includes(`--md2pdf-${name}`)), [], 'missing');
    assert.deepEqual(vars.filter((v) => ![...required, ...optional].includes(v.replace(/^--md2pdf-/, ''))), [], 'not a shared name');
    const value = (v) =>
      v === '--md2pdf-font-size' ? '20pt' : /-(leading|space)$/.test(v) ? '3' : /font$/.test(v) ? 'fantasy' : 'rgb(255, 0, 255)';
    const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
    try {
      const content = allFeaturesHtml();
      // A plain document, one per variable with only that variable overridden, and another plain one.
      const articles = [null, ...vars, null]
        .map((v) => `<article class="markdown-body"${v ? ` style="${v}: ${value(v)}"` : ''}>${content}</article>`)
        .join('\n');
      writeFileSync(join(dir, 'docs.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body>
${articles}
<script>${SIGNATURE_JS}
  const docs = [...document.querySelectorAll('article')].map((a) => [a, ...a.querySelectorAll('*')].map((el) => signature(el, [])));
  const size = (a, sel) => parseFloat(getComputedStyle(sel ? a.querySelector(sel) : a).fontSize);
  window.probeOut = {
    changed: docs.map((doc) => doc.filter((sig, i) => sig !== docs[0][i]).length),
    // Heading, code, footnote and key sizes as a multiple of the text size.
    ratios: [...document.querySelectorAll('article')].map((a) => ['h1', 'pre code', '.footnotes', 'kbd'].map((sel) => size(a, sel) / size(a))),
  };
</script>
</body></html>`);
      const { changed, ratios } = probeInChrome(join(dir, 'docs.html'), dir);
      const unchanged = vars.filter((v, i) => changed[i + 1] === 0);
      assert.deepEqual(unchanged, [], 'overriding these changed nothing');
      assert.equal(changed.at(-1), 0, 'an override on one document changed another');
      const scaled = ratios[vars.indexOf('--md2pdf-font-size') + 1];
      ratios[0].forEach((r, i) => assert.ok(Math.abs(scaled[i] - r) < 0.01, `size ratio ${r} became ${scaled[i]} with --font-size`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('the github style defines every variable its stylesheets use (#101)', () => {
  const files = [require.resolve('github-markdown-css/github-markdown-light.css'), join(ROOT, 'styles', 'github.css'), join(ROOT, 'styles', 'print', 'github.css')];
  const css = files.map((f) => readFileSync(f, 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const defined = new Set([...css.matchAll(/[{;\s](--[\w-]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]));
  // An undefined variable makes its whole declaration invalid. These are left undefined, as md2pdf has
  // always printed them: .pl-ii is never emitted.
  const known = ['--fgColor-danger', '--bgColor-danger-muted'];
  assert.deepEqual([...used].filter((v) => !defined.has(v) && !known.includes(v)), []);
  assert.deepEqual(known.filter((v) => defined.has(v)), [], 'now defined: take it off the list');
});
