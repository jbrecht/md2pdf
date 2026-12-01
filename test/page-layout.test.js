import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import hljs from 'highlight.js';
import { createRenderer } from '../lib/render.js';
import { pageMargins } from '../lib/styles.js';
import { rewriteUrls } from '../lib/css.js';
import { ROOT, CLI, run, contrast, pageCount, probeInChrome, STYLE_NAMES, screenCss, DETAILS_DOC, DETAILS_SPACING } from './helpers.js';

test('worksheet style keeps the title and its bar on one page', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'title.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('worksheet')}</style></head>
<body><article class="markdown-body"><h1>Title</h1></article>
<script>
  const h1 = document.querySelector('h1');
  window.probeOut = { bar: getComputedStyle(h1, '::after').display, breakInside: getComputedStyle(h1).breakInside };
</script></body></html>`);
    const { bar, breakInside } = probeInChrome(join(dir, 'title.html'), dir);
    assert.equal(bar, 'block');
    assert.equal(breakInside, 'avoid');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A long web address in each kind of text block, and a table wider than the page.
const WIDE_DOC = `A paragraph with https://example.com/a/very/long/path/that/keeps/going/without/any/spaces/so/it/cannot/wrap?query=string&more=params after it.

- A list item with https://example.com/another/very/long/path/without/spaces/that/runs/past/the/right/margin/of/the/page

> A quote with https://example.com/yet/another/very/long/path/without/spaces/that/runs/past/the/margin/of/the/page

| Plan | Price | Seats | Storage | Support | Uptime | Region | Backups | Audit log | SSO |
| ---- | ----- | ----- | ------- | ------- | ------ | ------ | ------- | --------- | --- |
| Starter | $9 per month | 3 seats | 10 GB storage | Email support | 99.5 percent | United States | Daily backups | Not included | Not included |
`;

for (const style of STYLE_NAMES) {
  test(`${style} style keeps long web addresses and wide tables on the page`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
    try {
      writeFileSync(join(dir, 'wide.md'), WIDE_DOC);
      const r = run('-s', style, '--html', join(dir, 'wide.md'));
      assert.equal(r.status, 0, r.stderr);
      // Lay the document out at the width it has on Letter paper, between the style's side margins.
      const side = parseFloat(pageMargins[style].split(' ')[1] ?? pageMargins[style]);
      const width = (8.5 - 2 * side) * 96;
      writeFileSync(join(dir, 'wide-probe.html'), readFileSync(join(dir, 'wide.html'), 'utf8').replace('</body>', `<script>
  const article = document.querySelector('.markdown-body');
  article.style.width = '${width}px';
  const right = article.getBoundingClientRect().right + 0.5;
  // A cell is cut off when an element between it and the document clips what overflows it.
  const clipped = [...document.querySelectorAll('td, th')].filter((cell) => {
    for (let el = cell.parentElement; el !== article; el = el.parentElement) {
      if (getComputedStyle(el).overflowX !== 'visible' && cell.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5) return true;
    }
    return false;
  }).length;
  window.probeOut = { clipped, past: [...document.querySelectorAll('p a, li a, blockquote a')].filter((a) => a.getBoundingClientRect().right > right).length };
</script></body>`));
      const { clipped, past } = probeInChrome(join(dir, 'wide-probe.html'), dir);
      assert.equal(past, 0, 'web addresses running past the margin');
      assert.equal(clipped, 0, 'table cells cut off');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const style of STYLE_NAMES) {
  test(`${style} style draws task-list boxes that print clearly and can't be ticked`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
    try {
      const list = createRenderer({ hljs }).render('- [ ] Empty\n- [x] Ticked\n');
      writeFileSync(join(dir, 'tasks.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body><article class="markdown-body">${list}</article>
<script>
  const [empty, ticked] = [...document.querySelectorAll('.task-list-item input')].map((box) => ({ disabled: box.disabled, s: getComputedStyle(box) }));
  window.probeOut = {
    disabled: empty.disabled && ticked.disabled,
    appearance: [empty.s.appearance, ticked.s.appearance],
    page: getComputedStyle(document.querySelector('.markdown-body')).backgroundColor,
    emptyBorder: empty.s.borderTopColor, emptyBorderWidth: empty.s.borderTopWidth,
    tickedFill: ticked.s.backgroundColor,
  };
</script></body></html>`);
      const box = probeInChrome(join(dir, 'tasks.html'), dir);
      assert.ok(box.disabled, 'boxes can be ticked');
      // Chrome greys out a disabled box it draws itself, whatever accent-color says.
      assert.deepEqual(box.appearance, ['none', 'none']);
      assert.notEqual(box.emptyBorderWidth, '0px');
      // WCAG asks 3:1 of the parts of a control.
      assert.ok(contrast(box.emptyBorder, box.page) >= 3, `empty box border ${box.emptyBorder} on ${box.page}`);
      assert.ok(contrast(box.tickedFill, box.page) >= 3, `ticked box ${box.tickedFill} on ${box.page}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('every style trims the space below the last block of a printed document', () => {
  // Safari prints a blank last page when that space runs past the end of a page. Only Safari trims it:
  // Chrome's margin-trim also drops the space above a block that a page break moves.
  const rule = /\n@supports \(font: -apple-system-body\) \{\s*\.markdown-body \{\s*margin-trim: block-end;\s*\}\s*\}/;
  for (const style of STYLE_NAMES) assert.match(readFileSync(join(ROOT, 'styles', 'print', `${style}.css`), 'utf8'), rule, style);
});

test('every style prints a collapsed section open, its summary kept with its body (#102)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const body = createRenderer({ hljs }).render(DETAILS_DOC);
    for (const style of STYLE_NAMES) {
      const print = join(ROOT, 'styles', 'print', `${style}.css`);
      const css = screenCss(style) + '\n' + rewriteUrls(readFileSync(print, 'utf8'), (ref) => new URL(ref, pathToFileURL(print)).href);
      writeFileSync(join(dir, 'd.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head>
<body><article class="markdown-body">${body}</article>
<script>
  const sections = [...document.querySelectorAll('details')];
  const [proof, , answer] = sections;
  const bare = document.createRange();
  bare.selectNodeContents(answer.lastChild);
  const summary = getComputedStyle(proof.querySelector('summary'));
${DETAILS_SPACING}
  window.probeOut = {
    // Chrome lays out a closed section's content when asked for its size, so ask whether it is visible
    // and whether the section is taller than its summary.
    shown: [...document.querySelectorAll('details p')].every((p) => p.checkVisibility()) &&
      sections.every((d) => d.getBoundingClientRect().height > d.querySelector('summary').getBoundingClientRect().height + 5),
    marker: summary.listStyleType,
    breakAfter: summary.breakAfter,
    gap: document.querySelector('details + p').getBoundingClientRect().top - bare.getBoundingClientRect().bottom,
    paragraphSpace: parseFloat(getComputedStyle(document.querySelector('details + p')).marginBottom),
    // A box that ends with a section keeps no more space inside it than the same box without the section,
    // and a section followed by a paragraph, or by the next item after a nested list, keeps the space the
    // same block outside a section would.
    spacing: detailsSpacing(),
    boxItem: (() => {
      const section = document.querySelector('.markdown-alert ol > li > details');
      const li = section.parentElement;
      return { gap: li.nextElementSibling.getBoundingClientRect().top - lastLine(li), margin: parseFloat(getComputedStyle(section).marginBottom) };
    })(),
    itemGap: (() => {
      const reason = document.createRange();
      reason.selectNodeContents(document.querySelector('li details').lastChild);
      return document.querySelector('li + li').getBoundingClientRect().top - reason.getBoundingClientRect().bottom;
    })(),
    // The space after a section follows the reader's spacing setting. Measured last, as it changes the page.
    spaceScale: (() => {
      const space = () => parseFloat(getComputedStyle(answer).marginBottom);
      const one = space();
      document.querySelector('.markdown-body').style.setProperty('--md2pdf-space', '3');
      return space() / one;
    })(),
  };
</script></body></html>`);
      const { shown, marker, breakAfter, gap, paragraphSpace, spacing, boxItem, itemGap, spaceScale } = probeInChrome(join(dir, 'd.html'), dir);
      assert.ok(shown, `${style} hides a collapsed section`);
      assert.equal(marker, 'disclosure-open', style);
      assert.equal(breakAfter, 'avoid', style);
      // A paragraph's space, plus the little of its last line that lies below the text.
      assert.ok(gap >= paragraphSpace && gap <= paragraphSpace + 4, `${style}: ${gap}px between a section's bare text and the paragraph after it, where paragraphs have ${paragraphSpace}px`);
      assert.equal(spacing.count, 14, `${style}: boxes found`);
      for (const [, where, withSection, without] of spacing.pairs) {
        assert.ok(Math.abs(withSection - without) <= 1, `${style}: ${withSection}px ${where} with a section, ${without}px without`);
      }
      // A section that ends an item before another, in a list in a box, keeps its space.
      assert.ok(boxItem.margin > 0 && boxItem.gap >= boxItem.margin, `${style}: ${boxItem.gap}px after a section ending a callout list's first item, whose margin is ${boxItem.margin}px`);
      assert.ok(itemGap >= paragraphSpace && itemGap <= paragraphSpace + 4, `${style}: ${itemGap}px between a section's bare text and the next list item, where paragraphs have ${paragraphSpace}px`);
      assert.ok(Math.abs(spaceScale - 3) < 0.01, `${style}: the space after a section scales ${spaceScale}× with --md2pdf-space 3`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI prints all of a collapsed section in every style (#102)', () => {
  // Closed, the section is one line; open, its 80 paragraphs run onto a second page.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const paragraphs = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1} of the proof.`).join('\n\n');
    writeFileSync(join(dir, 'long.md'), `<details><summary>Proof</summary>\n\n${paragraphs}\n\n</details>\n`);
    for (const style of STYLE_NAMES) {
      const r = run('-s', style, '-o', join(dir, `${style}.pdf`), join(dir, 'long.md'));
      assert.equal(r.status, 0, r.stderr);
      assert.ok(pageCount(join(dir, `${style}.pdf`)) >= 2, `${style} prints one page`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI opens every section, so one without a summary prints the open arrow too (#102)', () => {
  // The browser draws a section without a <summary> its own label, whose arrow only opening the section turns.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    // Each document's only sections are written one way: in capitals with attributes, in a named group
    // (where opening one closes the rest), and self-closed.
    const docs = {
      written: '<DETAILS class="a">\n\nNo summary.\n\n</DETAILS>\n\n<Details data-x="1"><summary>Loud</summary>\n\nShouting.\n\n</Details>\n',
      grouped: '<details name="g">\n\nFirst.\n\n</details>\n\n<details name="g">\n\nSecond.\n\n</details>\n',
      closed: '<details/>\n\nSelf-closed.\n\n</details>\n',
    };
    for (const [name, markdown] of Object.entries(docs)) {
      writeFileSync(join(dir, `${name}.md`), markdown);
      assert.equal(run('--html', join(dir, `${name}.md`)).status, 0);
      writeFileSync(join(dir, `${name}.html`), readFileSync(join(dir, `${name}.html`), 'utf8').replace('</body>',
        `<script>window.probeOut = () => [...document.querySelectorAll('details')].map((d) => d.open);</script></body>`));
      const open = probeInChrome(join(dir, `${name}.html`), dir, { afterLoad: true });
      assert.ok(open.length > 0 && open.every(Boolean), `${name}: ${JSON.stringify(open)}`);
    }
    // A document without a section, even one that shows the tag as code, gets no script.
    writeFileSync(join(dir, 'none.md'), 'Write `<details>` to fold a section.\n');
    assert.equal(run('--html', join(dir, 'none.md')).status, 0);
    assert.doesNotMatch(readFileSync(join(dir, 'none.html'), 'utf8'), /querySelectorAll\('details'\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
