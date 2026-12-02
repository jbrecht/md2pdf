import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pageMargins } from '../lib/styles.js';
import { ROOT, runHtml, pageCount, STYLE_NAMES, DETAILS_DOC, DETAILS_SPACING } from './helpers.js';

test('every style turns off ligatures when Safari prints', () => {
  const rule = /@media print \{\s*@supports \(font: -apple-system-body\) \{\s*\.markdown-body \{\s*font-feature-settings: "liga" 0, "clig" 0;/;
  for (const style of STYLE_NAMES) assert.match(readFileSync(join(ROOT, 'styles', `${style}.css`), 'utf8'), rule, style);
});

// Safari's print dialog writes a ligature into the PDF as filler characters ("The" copies as "!e") or as a
// presentation form ("ﬃ"). WebKit's print path, which Safari uses, shows the same without Safari.
// xcode-select first: without the command line tools, running swiftc opens an install dialog.
const swiftc = process.platform === 'darwin' && spawnSync('xcode-select', ['-p']).status === 0 && spawnSync('swiftc', ['--version']).status === 0;
// test/webkit-print.swift, compiled the first time a test below needs it and kept for the others.
let webkitPrintPath;
const webkitPrint = () => {
  if (!webkitPrintPath) {
    const path = join(mkdtempSync(join(tmpdir(), 'md2pdf-test-')), 'webkit-print');
    execFileSync('swiftc', ['-O', join(ROOT, 'test', 'webkit-print.swift'), '-o', path], { stdio: 'pipe' });
    webkitPrintPath = path;
  }
  return webkitPrintPath;
};
test('text copied from a Safari-printed PDF has no ligatures in any style', { skip: !swiftc && 'needs macOS and swiftc' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const words = 'The first flowers affixed office waffles Theft';
    writeFileSync(join(dir, 'doc.md'), `# ${words}

${words} opening.

## ${words}

### ${words}

#### ${words}

${words}. *${words}.* **${words}.** [${words}](https://example.com). \`${words}\`

> ${words}.

> [!NOTE] ${words}
> ${words}.

- ${words}

| ${words} | ${words} |
|---|---|
| ${words} | ${words} |

Footnote.[^1]

[^1]: ${words}.
`);
    // Each page must copy the same as a reference print with every ligature forced off.
    const pages = STYLE_NAMES.flatMap((style) => {
      mkdirSync(join(dir, style));
      const r = runHtml('-s', style, '-o', join(dir, style, 'doc.pdf'), join(dir, 'doc.md'));
      assert.equal(r.status, 0, r.stderr);
      const html = readFileSync(join(dir, style, 'doc.html'), 'utf8');
      const off = '<style>.markdown-body, .markdown-body * { font-feature-settings: "liga" 0, "clig" 0 !important; }</style></head>';
      writeFileSync(join(dir, style, 'reference.html'), html.replace('</head>', off));
      return [join(dir, style, 'doc.html'), join(dir, style, 'reference.html')];
    });
    execFileSync(webkitPrint(), pages, { stdio: 'pipe', timeout: 120_000 });
    // Line breaks can move when ligatures change a word's width, so compare without whitespace.
    const text = (style, name) => readFileSync(join(dir, style, `${name}.webkit.txt`), 'utf8').replace(/\s+/g, '');
    for (const style of STYLE_NAMES) {
      const [copied, expected] = [text(style, 'doc'), text(style, 'reference')];
      // Filler characters start at "!"; presentation forms are U+FB00 onwards.
      assert.doesNotMatch(expected, /[!-+ﬀ-ﭏ]/, `${style}: the reference copies its ligatures wrong`);
      assert.ok(expected.toLowerCase().includes(words.toLowerCase().replaceAll(' ', '')), `${style}: the reference copies the words`);
      const found = [...copied].findIndex((c, i) => c !== [...expected][i]);
      const at = found === -1 ? [...copied].length : found;
      assert.ok(copied === expected, `${style} copies "${[...copied].slice(Math.max(0, at - 20), at + 20).join('')}" where the source has "${[...expected].slice(Math.max(0, at - 20), at + 20).join('')}"`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no style prints a blank last page from Safari', { skip: !swiftc && 'needs macOS and swiftc' }, () => {
  // The last paragraph ends about four fifths of the way down the page, and the 400px margin below it
  // runs past the page whatever its exact height. Safari starts a page for that margin unless the style
  // trims it.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    // The last paragraph on its own, at the end of a collapsed section, and at the end of a section in a list's
    // last item, whose margins reach the page's end through the section's and the list's.
    const docs = {
      paragraph: ['The last paragraph.\n', '.markdown-body > p:last-child'],
      section: ['<details><summary>Last</summary>\n\nThe last paragraph.\n\n</details>\n', '.markdown-body > details:last-child > p:last-child'],
      list: ['- <details><summary>Last</summary>\n\n  The last paragraph.\n\n  </details>\n', '.markdown-body > ul > li:last-child > details:last-child > p:last-child'],
    };
    const pages = STYLE_NAMES.flatMap((style) => Object.entries(docs).flatMap(([name, [markdown, last]]) => {
      const sub = join(dir, style, name);
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(sub, 'doc.md'), `<div class="spacer"></div>\n\n${markdown}`);
      const r = runHtml('-s', style, '-o', join(sub, 'doc.pdf'), join(sub, 'doc.md'));
      assert.equal(r.status, 0, r.stderr);
      const [top, , bottom = top] = pageMargins[style].split(' ').map(parseFloat);
      const fill = `<style>
  .markdown-body > * { margin-top: 0 !important; }
  ${last} { line-height: 20px !important; margin-bottom: 400px !important; }
</style></head>`;
      const spacer = `<script>
  const spacer = document.querySelector('.spacer');
  const summary = document.querySelector('summary');
  spacer.style.height = ${0.8 * (11 - top - bottom) * 96} - spacer.getBoundingClientRect().top - 20 - (summary ? summary.getBoundingClientRect().height : 0) + 'px';
</script></body>`;
      const html = readFileSync(join(sub, 'doc.html'), 'utf8').replace('</head>', fill).replace('</body>', spacer);
      writeFileSync(join(sub, 'doc.html'), html);
      // The same page without the trim, which must reach a second page for the test to mean anything.
      // github-markdown-css's clearfix also keeps Safari from starting a page for the margin, so it goes too.
      const untrimmed = '<style>.markdown-body { margin-trim: none !important; } .markdown-body::after { content: none !important; }</style></head>';
      writeFileSync(join(sub, 'untrimmed.html'), html.replace('</head>', untrimmed));
      return [join(sub, 'doc.html'), join(sub, 'untrimmed.html')];
    }));
    execFileSync(webkitPrint(), pages, { stdio: 'pipe', timeout: 180_000 });
    for (const style of STYLE_NAMES) {
      for (const name of Object.keys(docs)) {
        assert.equal(pageCount(join(dir, style, name, 'untrimmed.webkit.pdf')), 2, `${style}, ${name}: without the trim, the margin doesn't reach a second page`);
        assert.equal(pageCount(join(dir, style, name, 'doc.webkit.pdf')), 1, `${style}, ${name}: prints a blank last page`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// How many px tighter Safari sets a list that ends with a section than the same list without one, where Chrome
// sets them the same; allowed because it's tighter, not looser (see #102). Every other pair matches.
const SAFARI_TIGHTER = {
  classic: { afterListCode: 1, afterDivListCode: 1, afterSectionListCode: 1 },
  academic: { afterListCode: 1, afterDivListCode: 1, afterSectionListCode: 1 },
  modern: { afterListCode: 1, afterDivListCode: 1, afterSectionListCode: 1 },
  worksheet: { listBox: 2, afterListCode: 2, afterDivListCode: 2, afterSectionListCode: 2, nestedItem: 2 },
  gothic: { afterListCode: 2, afterDivListCode: 2, afterSectionListCode: 2 },
  sandwake: { afterListCode: 2, afterDivListCode: 2, afterSectionListCode: 2 },
  letter: { afterListCode: 6, afterDivListCode: 6, afterSectionListCode: 6 },
};

test('Safari prints a collapsed section open in every style (#102)', { skip: !swiftc && 'needs macOS and swiftc' }, () => {
  assert.deepEqual(Object.keys(SAFARI_TIGHTER).filter((style) => !STYLE_NAMES.includes(style)), [], 'offsets for a style that no longer exists');
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'doc.md'), DETAILS_DOC);
    const pages = STYLE_NAMES.map((style) => {
      mkdirSync(join(dir, style));
      const r = runHtml('-s', style, '-o', join(dir, style, 'doc.pdf'), join(dir, 'doc.md'));
      assert.equal(r.status, 0, r.stderr);
      // Without the CLI's script that opens each section, as md2pdf.me prints, so only the stylesheet opens them.
      const page = join(dir, style, 'doc.html');
      const html = readFileSync(page, 'utf8');
      const opener = /<script>document\.addEventListener\('DOMContentLoaded', \(\) => \{\n  for \(const section of document\.querySelectorAll\('details'\)\)[^]*?<\/script>/;
      assert.match(html, opener, style);
      // The Chrome test's spacing measurements, taken in Safari's layout and printed at the top of the page,
      // since only the PDF's text comes back: how much tighter each pair is with a section, where it differs.
      const report = `<script>${DETAILS_SPACING}
addEventListener('load', () => {
  const { count, pairs } = detailsSpacing();
  const off = pairs.filter(([, , a, b]) => !(Math.abs(b - a) <= 0.3)).map(([id, , a, b]) => id + ':' + (b - a).toFixed(2));
  const p = document.createElement('p');
  p.style.hyphens = 'none';
  p.textContent = 'SPACING ' + count + ' ' + (off.join(' ') || 'even') + ' END';
  document.querySelector('.markdown-body').prepend(p);
});
</script></body>`;
      writeFileSync(page, html.replace(opener, '').replace('</body>', report));
      return page;
    });
    execFileSync(webkitPrint(), pages, { stdio: 'pipe', timeout: 120_000 });
    for (const style of STYLE_NAMES) {
      const text = readFileSync(join(dir, style, 'doc.webkit.txt'), 'utf8');
      assert.match(text, /The hidden paragraph\./, style);
      assert.match(text, /The nested paragraph\./, style);
      assert.match(text, /Forty-two/, style);
      const [, count, report] = text.replace(/\s+/g, ' ').match(/SPACING (\d+) (.*?) END/) ?? [];
      assert.equal(count, '14', `${style}: boxes found`);
      const measured = Object.fromEntries(report === 'even' ? [] : report.split(' ').map((item) => {
        const [id, tighter] = item.split(':');
        return [id, parseFloat(tighter)];
      }));
      const expected = SAFARI_TIGHTER[style] ?? {};
      const off = [...new Set([...Object.keys(measured), ...Object.keys(expected)])]
        .filter((id) => !(Math.abs((measured[id] ?? 0) - (expected[id] ?? 0)) <= 0.5))
        .map((id) => `${id}: ${measured[id] ?? 0}px tighter with a section, expected ${expected[id] ?? 0}px`);
      assert.deepEqual(off, [], `${style}, in Safari`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
