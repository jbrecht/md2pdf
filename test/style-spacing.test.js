import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, copyFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, FIXTURES, run, pageCount, workspace, SPACING_DOC, probeInChrome, computedSpacing, STYLE_NAMES, screenCss } from './helpers.js';

for (const style of STYLE_NAMES) {
  test(`${style} style mutes embed placeholders`, () => {
    const css = readFileSync(join(ROOT, 'styles', `${style}.css`), 'utf8');
    assert.match(css, /\.markdown-body \.markdown-embed \{[^}]*color: [^;]+;/);
  });

  test(`${style} style takes its line heights and vertical gaps from --leading and --space`, () => {
    assert.match(readFileSync(join(ROOT, 'styles', `${style}.css`), 'utf8'), /:where\(\.markdown-body\) \{[^}]*--md2pdf-leading: 1;\s*--md2pdf-space: 1;/);
    const dir = workspace();
    try {
      // Different factors, so a gap scaled by --leading or a line height scaled by --space shows up.
      const LEADING = 2;
      const SPACE = 3;
      writeFileSync(join(dir, 'spacing.md'), SPACING_DOC);
      writeFileSync(join(dir, 'none.css'), '');
      writeFileSync(join(dir, 'scaled.css'), `.markdown-body { --md2pdf-leading: ${LEADING}; --md2pdf-space: ${SPACE}; }`);
      const [base, scaled] = ['none', 'scaled'].map((variant) => {
        const md = join(dir, `${variant}.md`);
        copyFileSync(join(dir, 'spacing.md'), md);
        const r = run('-s', style, '--css', join(dir, `${variant}.css`), '--html', md);
        assert.equal(r.status, 0, r.stderr);
        return computedSpacing(join(dir, `${variant}.html`), dir);
      });
      assert.equal(base.length, scaled.length);
      const failures = [];
      base.forEach((b, i) => {
        const s = scaled[i];
        // The task-list checkbox's bottom margin aligns it with its text; it isn't a gap.
        if (!b.what.startsWith('input')) {
          for (const side of ['top', 'bottom']) {
            if (b[side] !== 0 && Math.abs(s[side] - SPACE * b[side]) > 0.5) failures.push(`${b.what} margin-${side} ${b[side]} → ${s[side]}`);
          }
        }
        // --leading scales a line height's excess over the font size.
        const excess = b.lineHeight - b.fontSize;
        if (excess > 0.5 && Math.abs(s.lineHeight - s.fontSize - LEADING * excess) > 0.5) {
          failures.push(`${b.what} line-height ${b.lineHeight} → ${s.lineHeight} (font ${b.fontSize})`);
        }
      });
      assert.deepEqual(failures, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`${style} style gives each callout family its own look`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
    copyFileSync(join(FIXTURES, 'callouts.md'), join(dir, 'callouts.md'));
    const r = run('-s', style, '--html', join(dir, 'callouts.md'));
    assert.equal(r.status, 0, r.stderr);
    const html = readFileSync(join(dir, 'callouts.html'), 'utf8');
    // Each family's color: GitHub's border-left-color, or the --md2pdf-callout variable our styles define.
    const colorOf = (family) =>
      html.match(new RegExp(`\\.markdown-alert(?:\\.markdown-alert)?-${family} \\{\\s*(?:--md2pdf-callout|border-left-color): ([^;]+);`))?.[1] ??
      (family === 'note' ? html.match(/\.markdown-alert \{\s*--md2pdf-callout: ([^;]+);/)?.[1] : undefined);
    const colors = ['note', 'tip', 'important', 'warning', 'caution', 'quote'].map(colorOf);
    assert.ok(colors.every(Boolean), `missing a family color: ${colors}`);
    assert.equal(new Set(colors).size, 6, `families share a color: ${colors}`);
    if (style !== 'github') assert.match(html, /\.markdown-alert-title \{[^}]*color: var\(--md2pdf-callout\);/);
    assert.ok(pageCount(join(dir, 'callouts.pdf')) >= 1);
  });
}

// A key sits in its line with vertical-align: middle, so it can add a fraction of a pixel; its 1px border
// must not push that to a visible step between lines. 10.5pt comes closest.
test('a github <kbd> key makes its line less than a pixel taller, at any text size (#112)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const sizes = ['6pt', '7pt', '8pt', '10.5pt', '11pt', '15pt', '20pt'];
    const articles = sizes.map((size) => `<article class="markdown-body" style="--md2pdf-font-size: ${size}">
<p>A line of plain text.</p><p>Press <kbd>Tab</kbd> or <kbd>Shift</kbd> here.</p></article>`).join('\n');
    writeFileSync(join(dir, 'keys.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><style>${screenCss('github')}</style></head>
<body>
${articles}
<script>
  window.probeOut = [...document.querySelectorAll('article')].map((a) => [...a.querySelectorAll('p')].map((p) => p.getBoundingClientRect().height));
</script>
</body></html>`);
    const heights = probeInChrome(join(dir, 'keys.html'), dir);
    const taller = sizes.flatMap((size, i) => heights[i][1] >= heights[i][0] + 1 ? [`${size}: ${heights[i][0]} → ${heights[i][1]}`] : []);
    assert.deepEqual(taller, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
