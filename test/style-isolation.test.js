import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { require, probeInChrome, STYLE_NAMES, screenCss, allFeaturesHtml, SIGNATURE_JS } from './helpers.js';

for (const style of STYLE_NAMES) {
  test(`${style} style changes nothing outside the document`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
    try {
      const css = screenCss(style);
      const vars = [...new Set(css.match(/--[\w-]+/g))];
      const content = allFeaturesHtml();
      // The host page's own content, before and after the document, uses every class the style targets.
      writeFileSync(join(dir, 'host.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><style>body { margin: 2em; font: 15px Georgia; color: #333; }</style></head>
<body>
<main class="host">${content}</main>
<article class="markdown-body">${content}</article>
<aside class="host">${content}</aside>
<script>${SIGNATURE_JS}
  const vars = ${JSON.stringify(vars)};
  // html and body hold the document, so their sizes change with it.
  const sizes = ['width', 'height', 'inline-size', 'block-size', 'perspective-origin', 'transform-origin'];
  const outside = () => [
    ['html', signature(document.documentElement, vars, sizes)],
    ['body', signature(document.body, vars, sizes)],
    ...[...document.querySelectorAll('.host, .host *')].map((el) =>
      [el.tagName.toLowerCase() + (el.getAttribute('class') ? '.' + el.getAttribute('class').split(' ').join('.') : ''), signature(el, vars)]),
  ];
  const before = outside();
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(css).replaceAll('<', '\\u003c')};
  document.head.append(style);
  const changed = outside().flatMap(([what, after], i) => {
    if (after === before[i][1]) return [];
    const was = new Set(before[i][1].split('\\n'));
    return [what + ' ' + after.split('\\n').filter((line) => !was.has(line)).join(';').slice(0, 300)];
  });
  // Rules that apply outside .markdown-body whatever the host page holds, such as @page.
  const global = [];
  (function walk(rules) {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        for (const sel of rule.selectorText.split(/,(?![^(]*\\))/)) {
          // :where(.markdown-body[data-md2pdf-option-…]) is a style's rule for one of its options.
          if (!/^\\s*(\\.markdown-body|:where\\(\\.markdown-body(\\[data-md2pdf-option-[\\w-]+="[\\w-]+"\\])?\\))(?![\\w-])/.test(sel)) global.push(sel.trim());
        }
      } else if (rule instanceof CSSGroupingRule && !(rule instanceof CSSPageRule)) walk(rule.cssRules);
      // A bundled font is declared for the whole page, under a family name of md2pdf's own.
      else if (!(rule instanceof CSSFontFaceRule && /^["']?md2pdf /.test(rule.style.getPropertyValue('font-family')))) global.push(rule.cssText.slice(0, 80));
    }
  })(style.sheet.cssRules);
  window.probeOut = { changed: changed.slice(0, 20), global };
</script>
</body></html>`);
      const { changed, global } = probeInChrome(join(dir, 'host.html'), dir);
      assert.deepEqual(global, [], `rules outside .markdown-body: ${global.join(' | ')}`);
      assert.deepEqual(changed, [], `changed outside .markdown-body:\n${changed.join('\n')}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`${style} style keeps its code blocks under a host page's highlight.js theme`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
    try {
      // A dark theme, loaded after the style, sets everything a theme can on .hljs and its tokens.
      const theme = readFileSync(require.resolve('highlight.js/styles/atom-one-dark.css'), 'utf8');
      writeFileSync(join(dir, 'host.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body>
<article class="markdown-body">${allFeaturesHtml()}</article>
<script>${SIGNATURE_JS}
  const code = () => [...document.querySelectorAll('.markdown-body pre, .markdown-body pre *')].map((el) => signature(el, []));
  const before = code();
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(theme).replaceAll('<', '\\u003c')};
  document.head.append(style);
  const after = code();
  window.probeOut = {
    elements: before.length,
    changed: after.flatMap((sig, i) => {
      const was = new Set(before[i].split('\\n'));
      const lines = sig.split('\\n').filter((line) => !was.has(line));
      return lines.length ? [document.querySelectorAll('.markdown-body pre, .markdown-body pre *')[i].className + ': ' + lines.join('; ').slice(0, 200)] : [];
    }).slice(0, 10),
  };
</script>
</body></html>`);
      const { elements, changed } = probeInChrome(join(dir, 'host.html'), dir);
      assert.ok(elements > 20, `only ${elements} code elements`);
      assert.deepEqual(changed, [], `the host theme changed:\n${changed.join('\n')}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
