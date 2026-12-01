import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, copyFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pageMargins } from '../lib/styles.js';
import { CLI, FIXTURES, run, runHtml, printsLikeRunHtml, probeInChrome, STYLE_NAMES, printedColumn } from './helpers.js';

// Lays the fitted page out as it prints: at the printed column's width, with the style's print rules on,
// which fitTables never sees, since it runs while the page is still laid out for the screen. Reports each
// table that runs past the side of the page or past its own box, and whether its block runs across the
// columns: as fitted, and then with the fitting script's marks taken off. A box split between columns has
// one rectangle per piece.
const printedTablesProbe = (column) => `<script>
  window.probeOut = () => {
    const turnOn = (rules) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule && rule.media.mediaText === 'print') rule.media.mediaText = 'all';
        if (rule.cssRules) turnOn(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) turnOn(sheet.cssRules);
    document.documentElement.style.width = '${column}px';
    const page = document.documentElement.getBoundingClientRect();
    const out = { columns: getComputedStyle(document.querySelector('.markdown-body')).columnCount, tables: [] };
    for (const table of document.querySelectorAll('table')) {
      const parent = table.parentElement;
      const s = getComputedStyle(parent);
      const edges = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, p) => sum + parseFloat(s[p]), 0);
      const box = parseFloat(s.width) - (s.boxSizing === 'border-box' ? edges : 0);
      const pieces = [table, ...table.rows].flatMap((el) => [...el.getClientRects()]);
      out.tables.push({
        name: parent.tagName.toLowerCase() + ' > table: ' + table.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40),
        nested: !parent.matches('.markdown-body'),
        span: getComputedStyle(table.closest('.markdown-body > *')).columnSpan,
        width: Math.max(...pieces.map((r) => r.width)),
        pieces: pieces.length,
        pastPage: Math.max(...pieces.map((r) => Math.max(r.right - page.right, page.left - r.left))),
        pastBox: Math.max(...pieces.map((r) => r.width)) - box,
      });
    }
    // Without the fitting script's marks, as on a page that doesn't run it.
    for (const block of document.querySelectorAll('[data-md2pdf-in-column]')) block.removeAttribute('data-md2pdf-in-column');
    out.unmarked = [...document.querySelectorAll('.markdown-body > :not(table) table')].map((table) => getComputedStyle(table.closest('.markdown-body > *')).columnSpan);
    return out;
  };
</script></body>`;

test('Newspaper prints the wide and overflowing tables through Chrome, and runHtml writes the page a real print does', () => {
  for (const fixture of ['wide-tables', 'overflowing-tables']) printsLikeRunHtml(join(FIXTURES, `${fixture}.md`), '-s', 'newspaper', '-p', 'Letter');
});

test("in Newspaper, a list or quote whose table fits a printed column stays in its column, and a block whose table doesn't runs across both, at Letter and A4 (#166)", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    for (const size of ['Letter', 'A4']) {
      const column = printedColumn(size, pageMargins.newspaper);
      const printed = (fixture) => {
        const name = `${fixture}-${size}`;
        const r = runHtml('-o', join(dir, `${name}.pdf`), '-s', 'newspaper', '-p', size, join(FIXTURES, `${fixture}.md`));
        assert.equal(r.status, 0, r.stderr);
        writeFileSync(join(dir, `${name}.html`), readFileSync(join(dir, `${name}.html`), 'utf8').replace('</body>', printedTablesProbe(column)));
        const out = probeInChrome(join(dir, `${name}.html`), dir, { afterLoad: true });
        assert.equal(out.columns, '2', `${name}: the print rules are on`);
        for (const table of out.tables) {
          assert.ok(table.pastPage <= 1, `${name}: ${table.name} runs ${table.pastPage}px past the side of the page`);
          assert.ok(table.pastBox <= 1, `${name}: ${table.name} is ${table.pastBox}px wider than its box`);
        }
        return out;
      };
      const wide = printed('wide-tables');
      const inColumn = wide.tables.filter((t) => t.nested);
      assert.deepEqual(inColumn.map((t) => [t.name.split(' > ')[0], t.span]), [['li', 'none'], ['blockquote', 'none']], `${size}: wide-tables`);
      for (const table of inColumn) assert.ok(table.width < column / 2, `${size}: ${table.name} is ${table.width}px wide, more than a column`);
      // Its tables at the top level run across both, as before.
      assert.ok(wide.tables.some((t) => !t.nested && t.width > column - 2), `${size}: a top-level table runs across the page`);
      assert.deepEqual(wide.unmarked, ['all', 'all'], `${size}: wide-tables without the script's marks`);
      const overflowing = printed('overflowing-tables');
      assert.deepEqual(overflowing.tables.filter((t) => t.nested).map((t) => [t.name.split(' > ')[0], t.span]),
        [['li', 'all'], ['blockquote', 'all'], ['div', 'all'], ['details', 'all']], `${size}: overflowing-tables`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a table inside a list item, a quote, a callout or a collapsed section prints inside the page and its own box, in every style, at Letter and A4 (#157)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    copyFileSync(join(FIXTURES, 'overflowing-tables.md'), join(dir, 't.md'));
    for (const style of STYLE_NAMES) {
      for (const size of ['Letter', 'A4']) {
        const name = `${style}-${size}`;
        const r = runHtml('-o', join(dir, `${name}.pdf`), '-s', style, '-p', size, join(dir, 't.md'));
        assert.equal(r.status, 0, r.stderr);
        const html = readFileSync(join(dir, `${name}.html`), 'utf8');
        writeFileSync(join(dir, `${name}.html`), html.replace('</body>', printedTablesProbe(printedColumn(size, pageMargins[style]))));
        const out = probeInChrome(join(dir, `${name}.html`), dir, { afterLoad: true });
        // Newspaper is the style that prints in columns, narrower than the width its tables are fitted to.
        if (style === 'newspaper') assert.equal(out.columns, '2', `${name}: the print rules are on`);
        assert.deepEqual(out.tables.filter((t) => t.nested).map((t) => t.name.split(' > ')[0]), ['li', 'blockquote', 'div', 'details'], name);
        for (const table of out.tables) {
          assert.ok(table.pieces > 0, `${name}: ${table.name} is laid out`);
          assert.ok(table.pastPage <= 1, `${name}: ${table.name} runs ${table.pastPage}px past the side of the page`);
          assert.ok(table.pastBox <= 1, `${name}: ${table.name} is ${table.pastBox}px wider than its box`);
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI adds the table-fitting script only to a document with a table, after the formula one (#116)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    for (const [name, markdown, fits] of [
      ['markdown', '| a |\n|---|\n| b |\n', true],
      ['raw', '<table><tr><td>a</td></tr></table>\n', true],
      ['none', '# No table\n\nText.\n', false],
      ['code', '```html\n<table><tr><td>a</td></tr></table>\n```\n', false],
    ]) {
      writeFileSync(join(dir, `${name}.md`), markdown);
      const r = run('--html', join(dir, `${name}.md`));
      assert.equal(r.status, 0, r.stderr);
      (fits ? assert.match : assert.doesNotMatch)(readFileSync(join(dir, `${name}.html`), 'utf8'), /function fitTables/, name);
    }
    writeFileSync(join(dir, 'both.md'), '$$x$$\n\n| a |\n|---|\n| b |\n');
    assert.equal(run('--html', join(dir, 'both.md')).status, 0);
    assert.match(readFileSync(join(dir, 'both.html'), 'utf8'), /fitFormulas\(\); fitTables\(\);/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
