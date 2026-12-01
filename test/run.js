// End-to-end tests: run the real CLI against fixtures and inspect the PDFs.
// Run with: npm test

import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readFileSync, readdirSync, existsSync, copyFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';
import { buildDocument, createRenderer, cssString, headingText, isPageSize, titleOf } from '../lib/render.js';
import { pageMargins } from '../lib/styles.js';
import { relativeUrls, rewriteUrls, splitImports } from '../lib/css.js';
import mathRules from '../lib/math.js';

const require = createRequire(import.meta.url);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'md2pdf.js');
const FIXTURES = join(ROOT, 'test', 'fixtures');

// Every temp folder the suite and the processes it starts make goes in one folder, removed when the
// suite exits, pass or fail, so a test that forgets its own leaves nothing behind.
const SUITE_TMP = mkdtempSync(join(tmpdir(), 'md2pdf-suite-'));
process.env.TMPDIR = SUITE_TMP;
process.on('exit', () => rmSync(SUITE_TMP, { recursive: true, force: true, maxRetries: 3 }));

// Point every run at a throwaway config so tests never touch the real default style.
const CONFIG = join(mkdtempSync(join(tmpdir(), 'md2pdf-config-')), 'config.json');
process.env.MD2PDF_CONFIG = CONFIG;

// Longer than the CLI gives Chrome for one document, so a run() that hangs fails its test instead of
// stalling the suite. SIGTERM lets the CLI stop its Chrome and remove its temp folders.
const CLI_TIMEOUT = 120_000;

// A Chrome launch sometimes aborts mid-suite with dyld unable to load Chrome's framework, which says
// nothing about the change under test. Such a run is tried once more, and the suite ends by naming the
// tests it happened in. Only that signature is retried: a Chrome that quits for any other reason fails
// its test at once.
const retried = [];
let currentTest = '';
beforeEach((t) => {
  currentTest = t.name;
});
// True for a result of the CLI or of Chrome itself, as spawnSync returns it.
const lostFramework = (r) =>
  (r.signal === 'SIGABRT' || /Chrome quit before printing \(stopped by SIGABRT\)/.test(r.stderr ?? '')) &&
  /Library not loaded: .*Framework/.test(r.stderr ?? '');
const RETRY_PAUSE = 2000;
const retrySummary = (names = retried) => {
  if (!names.length) return '';
  const tests = [...new Set(names)];
  return (
    `\nA Chrome launch aborted during this run, unable to load Chrome's framework. ${tests.length === 1 ? 'This test' : 'These tests'} ran a launch a second time because of it:\n` +
    tests.map((name) => `  ${name}\n`).join('') +
    'One that still failed is likely Chrome, not the change: run it again alone.\n'
  );
};
process.on('exit', () => process.stdout.write(retrySummary()));
function retryLostFramework(attempt) {
  const r = attempt();
  if (!lostFramework(r)) return r;
  retried.push(currentTest);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_PAUSE);
  return attempt();
}
const run = (...args) => retryLostFramework(() => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: CLI_TIMEOUT }));
// run() for a test that must keep answering while the CLI runs, as one serving it files does.
async function runAsync(...args) {
  const once = () =>
    new Promise((done) => {
      const cli = spawn(process.execPath, [CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      cli.stdout.on('data', (d) => (stdout += d));
      cli.stderr.on('data', (d) => (stderr += d));
      cli.on('close', (status, signal) => done({ status, signal, stdout, stderr }));
    });
  const r = await once();
  if (!lostFramework(r)) return r;
  retried.push(currentTest);
  await new Promise((waited) => setTimeout(waited, RETRY_PAUSE));
  return once();
}
// WCAG contrast ratio of two opaque CSS rgb() colors.
function contrast(a, b) {
  const luminance = (rgb) => {
    const [r, g, bl] = rgb.match(/\d+(\.\d+)?/g).slice(0, 3).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const pageCount = (pdf) => readFileSync(pdf, 'latin1').match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
// The PostScript names of the fonts a PDF embeds, without their subset prefix (AAAAAA+).
const pdfFonts = (pdf) => [...new Set([...readFileSync(pdf, 'latin1').matchAll(/\/BaseFont\s*\/(?:[A-Z]{6}\+)?([^\s/<>[\]()]+)/g)].map((m) => m[1]))];

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  copyFileSync(join(FIXTURES, 'sample.md'), join(dir, 'sample.md'));
  mkdirSync(join(dir, 'images'));
  copyFileSync(join(FIXTURES, 'images', 'bar.png'), join(dir, 'images', 'bar.png'));
  return dir;
}

// A document with every kind of block whose spacing a style sets.
const SPACING_DOC = `# Title

Contact line under the title.

## Section

### Subsection

A paragraph long enough to wrap across more than one line of the page, so line height has something to act on here.

A second paragraph straight after the first.

#### Fourth

##### Fifth

###### Sixth

- One
- Two
  - Nested
- [ ] A task
- [x] Another task

1. An item with a paragraph.

   Its second paragraph.

2. Another item.

> A quote.
>
> Its second paragraph.

> [!NOTE]
> A callout.

\`\`\`js
const a = 1;
\`\`\`

| A | B |
| - | - |
| 1 | 2 |

---

![Blue bar](images/bar.png)

# A later title

Text with a footnote.[^1]

[^1]: The footnote.
`;

// Opens an HTML file in headless Chrome and returns what its script put in window.probeOut. With
// `afterLoad`, probeOut is a function, called once the page has loaded and its fonts with it, after the
// page's own handlers for those.
function probeInChrome(htmlFile, dir, { afterLoad = false } = {}) {
  const probed = htmlFile.replace(/\.html$/, '.probe.html');
  const write = `const pre = document.createElement('pre');
    pre.id = 'probe-out';
    pre.textContent = JSON.stringify(${afterLoad ? 'window.probeOut()' : 'window.probeOut'});
    document.body.append(pre);`;
  const report = `<script>${afterLoad ? `addEventListener('load', () => document.fonts.ready.then(() => { ${write} }));` : write}</script>`;
  writeFileSync(probed, readFileSync(htmlFile, 'utf8').replace('</body>', `${report}</body>`));
  // The browsers bin/md2pdf.js looks for, in its order.
  const chrome = process.env.CHROME_PATH ?? ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome Canary']
    .flatMap((app) => ['/Applications', join(homedir(), 'Applications')].map((folder) => join(folder, `${app}.app/Contents/MacOS/${app}`)))
    .find((p) => existsSync(p));
  const r = retryLostFramework(() => spawnSync(chrome, ['--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${join(dir, 'chrome')}`,
    '--window-size=816,1056', ...(afterLoad ? ['--virtual-time-budget=10000'] : []), '--dump-dom', `file://${probed}`],
    { encoding: 'utf8', timeout: 60000, maxBuffer: 64 << 20 }));
  const json = r.stdout.match(/<pre id="probe-out">([^<]*)<\/pre>/)?.[1];
  assert.ok(json, `no output from Chrome: ${r.stderr}`);
  return JSON.parse(json.replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&'));
}

// Each element's vertical margins, line height and font size in px, as Chrome computes them for an
// HTML file written by --html.
function computedSpacing(htmlFile, dir) {
  const probe = `<script>
    window.probeOut = [];
    for (const el of document.querySelectorAll('.markdown-body, .markdown-body *')) {
      for (const pseudo of [null, '::before', '::after']) {
        const s = getComputedStyle(el, pseudo);
        if (s.display === 'none' || (pseudo && s.content === 'none')) continue;
        probeOut.push({
          what: el.tagName.toLowerCase() + (el.getAttribute('class') ? '.' + el.getAttribute('class').split(' ').join('.') : '') + (pseudo ?? ''),
          top: parseFloat(s.marginTop), bottom: parseFloat(s.marginBottom),
          lineHeight: parseFloat(s.lineHeight) || 0, fontSize: parseFloat(s.fontSize),
        });
      }
    }
  </script>`;
  const probed = htmlFile.replace(/\.html$/, '.spacing.html');
  writeFileSync(probed, readFileSync(htmlFile, 'utf8').replace('</body>', `${probe}</body>`));
  return probeInChrome(probed, dir);
}

const STYLE_NAMES = ['github', 'classic', 'academic', 'modern', 'report', 'resume', 'worksheet', 'gothic', 'sandwake', 'elvish', 'cyberpunk', 'newspaper', 'fiendish'];

// The CSS a page loads to show a style on screen, without its print rules.
const screenCss = (style) =>
  [...(style === 'github' ? [require.resolve('github-markdown-css/github-markdown-light.css')] : []), join(ROOT, 'styles', `${style}.css`)]
    .map((f) => rewriteUrls(readFileSync(f, 'utf8'), (ref) => new URL(ref, pathToFileURL(f)).href))
    .join('\n');

// Rendered HTML with every element and class the styles target: code with highlighting, callouts,
// footnotes, task lists, tables, headings of every level.
const allFeaturesHtml = () => {
  const md = createRenderer({ hljs });
  return [readFileSync(join(FIXTURES, 'sample.md'), 'utf8'), readFileSync(join(FIXTURES, 'callouts.md'), 'utf8'), SPACING_DOC]
    .map((doc) => md.render(doc))
    .join('\n');
};

// Every computed property of an element and its pseudo-elements, one per line, leaving out the
// properties in `skip`. Of the custom properties, only those in `vars`: an overridden variable is
// inherited by every element under it, so listing them all would show a change even if no rule used it.
// Runs in the page.
const SIGNATURE_JS = `
  function signature(el, vars, skip = []) {
    return [null, '::before', '::after', '::marker'].flatMap((pseudo) => {
      const s = getComputedStyle(el, pseudo);
      return [...[...s].filter((name) => !name.startsWith('--')), ...vars]
        .filter((name) => !skip.includes(name))
        .map((name) => (pseudo ?? '') + ' ' + name + ': ' + s.getPropertyValue(name));
    }).join('\\n');
  }`;

test('converts Markdown to a PDF next to the source file', () => {
  const dir = workspace();
  const r = run(join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  const pdf = join(dir, 'sample.pdf');
  assert.equal(r.stdout.trim(), pdf);
  assert.ok(readFileSync(pdf, 'latin1').startsWith('%PDF-'));
  assert.ok(pageCount(pdf) >= 1);
});

test('embeds images referenced by relative path', () => {
  const dir = workspace();
  run(join(dir, 'sample.md'));
  assert.match(readFileSync(join(dir, 'sample.pdf'), 'latin1'), /\/Subtype\s*\/Image/);
});

test('renders GitHub-flavored features into the HTML', () => {
  const dir = workspace();
  run('--html', join(dir, 'sample.md'));
  const html = readFileSync(join(dir, 'sample.html'), 'utf8');
  assert.match(html, /<title>md2pdf Sample Document<\/title>/);
  assert.match(html, /class="hljs language-js"/);
  assert.match(html, /<table>/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /class="footnotes"/);
  assert.match(html, /🚀/);
});

test('the CLI renders math with KaTeX and embeds its fonts', () => {
  const dir = workspace();
  const r = run('--html', join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(dir, 'sample.html'), 'utf8');
  assert.equal(html.match(/<span class="katex">/g)?.length, 6);
  assert.doesNotMatch(html, /katex-error/);
  assert.match(html, /prices like \$5 and \$10 stay text/);
  assert.match(html, /font-family:KaTeX_Main;[^}]*src:url\("file:\/\/\/[^)]*\/katex\/dist\/fonts\/KaTeX_Main-/);
  assert.match(html, /section\.eqno > span \{ width: 3em; text-align: right; \}/);
  assert.match(html, /<pre><code class="hljs language-mermaid">flowchart LR/);
  const fonts = pdfFonts(join(dir, 'sample.pdf'));
  for (const font of ['KaTeX_Main-Regular', 'KaTeX_Math-Italic', 'KaTeX_Size1-Regular']) assert.ok(fonts.includes(font), `${font} in ${fonts}`);
});

test('the CLI adds no math stylesheet to a document without formulas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'prices.md'), '# Prices\n\nIt costs $5 and $10.\n');
    const r = run('--html', join(dir, 'prices.md'));
    assert.equal(r.status, 0, r.stderr);
    const html = readFileSync(join(dir, 'prices.html'), 'utf8');
    assert.doesNotMatch(html, /katex|eqno/i);
    assert.ok(!pdfFonts(join(dir, 'prices.pdf')).some((f) => f.startsWith('KaTeX')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a checkout installed without KaTeX still converts, printing formulas as source', () => {
  // A copy of the CLI whose node_modules has every package but katex, as before install.sh is run again.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    for (const sub of ['bin', 'lib', 'styles']) cpSync(join(ROOT, sub), join(dir, sub), { recursive: true });
    copyFileSync(join(ROOT, 'package.json'), join(dir, 'package.json'));
    mkdirSync(join(dir, 'node_modules'));
    for (const pkg of readdirSync(join(ROOT, 'node_modules')).filter((p) => p !== 'katex')) {
      symlinkSync(join(ROOT, 'node_modules', pkg), join(dir, 'node_modules', pkg));
    }
    writeFileSync(join(dir, 'euler.md'), '# Euler\n\nIt says $e^{i\\pi} + 1 = 0$.\n');
    const r = retryLostFramework(() => spawnSync(process.execPath, [join(dir, 'bin', 'md2pdf.js'), '--html', join(dir, 'euler.md')], { encoding: 'utf8' }));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /^md2pdf: KaTeX isn't installed, so formulas print as their source; run .*install\.sh again\n$/);
    const html = readFileSync(join(dir, 'euler.html'), 'utf8');
    assert.match(html, /<p>It says \$e\^\{i\\pi\} \+ 1 = 0\$\.<\/p>/);
    assert.doesNotMatch(html, /katex/i);
    assert.ok(existsSync(join(dir, 'euler.pdf')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI adds the math stylesheet when every formula is an error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'bad.md'), '$$\\def\\a{x}\\a$$ (1)\n');
    const r = run('--html', join(dir, 'bad.md'));
    assert.equal(r.status, 0, r.stderr);
    const html = readFileSync(join(dir, 'bad.html'), 'utf8');
    assert.doesNotMatch(html, /<span class="katex">/);
    assert.match(html, /section\.eqno > span \{ width: 3em; text-align: right; \}/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const longSum = (v, n) => Array.from({ length: n }, (_, i) => `${v}_{${i + 1}}`).join(' + ');
// Displayed formulas wider than any column: alone, with md2pdf's number, with KaTeX's \tag, in a quote, a
// list, a callout and a collapsed section. Then one that fits and one in a table cell.
const FIT_DOC = `# Formulas

$$
${longSum('a', 26)} = S
$$

$$
${longSum('b', 21)} = T
$$ (1)

$$
${longSum('d', 22)} = V \\tag{42}
$$

> $$${longSum('c', 20)} = U$$

- An item:

  $$
  ${longSum('e', 22)} = W
  $$

> [!NOTE]
> $$${longSum('f', 22)} = X$$

<details><summary>Proof</summary>

$$
${longSum('g', 22)} = Y
$$

</details>

$$E = mc^2$$

| a | b |
|--|--|
| $$x+y$$ | 2 |
`;

test('a displayed formula wider than its column shrinks to fit it, in every style (#115)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'f.md'), FIT_DOC);
    for (const style of STYLE_NAMES) {
      const r = run('-s', style, '--html', '-o', join(dir, `${style}.pdf`), join(dir, 'f.md'));
      assert.equal(r.status, 0, r.stderr);
      const probe = `<script>
  window.probeOut = () => {
    const article = document.querySelector('.markdown-body');
    const displays = [...document.querySelectorAll('.katex-display')];
    const names = ['long', 'numbered', 'tagged', 'quoted', 'listed', 'callout', 'collapsed', 'short', 'cell'];
    const formula = Object.fromEntries(names.map((name, i) => [name, displays[i]]));
    // Where a formula's own text reaches, without a \\tag: not its box, which is as wide as the column.
    const reach = (display) => {
      const range = document.createRange();
      const bases = display.querySelectorAll('.katex-html > .katex-base');
      range.setStartBefore(bases[0]);
      range.setEndAfter(bases[bases.length - 1]);
      return range.getBoundingClientRect();
    };
    const out = { problems: [] };
    const fix = (n) => n.toFixed(1);
    // Other columns, as a printed page has, without running the script again.
    for (let width = 150; width <= 760; width += 10) {
      article.style.width = width + 'px';
      for (const name of names.slice(0, -1)) {
        const display = formula[name];
        // The section, which is as wide as the column; a numbered formula's own box grows with it.
        const box = display.closest('section').getBoundingClientRect();
        const text = reach(display);
        if (text.left < box.left - 0.5 || text.right > box.right + 0.5) {
          out.problems.push(\`\${width}px \${name}: text \${fix(text.left)}–\${fix(text.right)}, column \${fix(box.left)}–\${fix(box.right)}\`);
        }
      }
      // Each number clears its formula.
      for (const [name, number] of [['numbered', 'section.eqno > span'], ['tagged', '.katex-tag']]) {
        const end = reach(formula[name]).right;
        const start = formula[name].closest('section').querySelector(number).getBoundingClientRect().left;
        if (end > start + 0.5) out.problems.push(\`\${width}px \${name}: formula ends at \${fix(end)}, its number starts at \${fix(start)}\`);
      }
    }
    article.style.width = '';
    // Running the script again, even while a formula is shrunk, changes nothing.
    const sizes = () => displays.map((display) => display.firstElementChild.style.fontSize);
    const before = sizes();
    out.hasFit = typeof fitFormulas;
    if (out.hasFit === 'function') {
      article.style.width = '300px';
      fitFormulas();
      article.style.width = '';
      fitFormulas();
    }
    out.rerun = sizes().every((size, i) => size === before[i]) ? 'same' : JSON.stringify([before, sizes()]);
    // A formula that fits keeps the size the style gives it.
    const size = (display) => getComputedStyle(display.firstElementChild).fontSize;
    out.shortSize = size(formula.short);
    formula.short.firstElementChild.style.fontSize = '';
    out.styleSize = size(formula.short);
    // A formula in a table cell is left as it was, so its column doesn't collapse.
    out.cellContainer = formula.cell.style.containerType;
    out.count = displays.length;
    return out;
  };
</script></body>`;
      writeFileSync(join(dir, `${style}.html`), readFileSync(join(dir, `${style}.html`), 'utf8').replace('</body>', probe));
      const { problems, hasFit, rerun, shortSize, styleSize, cellContainer, count } = probeInChrome(join(dir, `${style}.html`), dir, { afterLoad: true });
      assert.equal(count, 9, `${style}: formulas found`);
      assert.deepEqual(problems, [], `${style}: ${problems.length} problems, such as ${JSON.stringify(problems.slice(0, 3))}`);
      assert.equal(hasFit, 'function', `${style}: the page runs fitFormulas`);
      assert.equal(rerun, 'same', style);
      assert.equal(shortSize, styleSize, `${style}: a formula that fits keeps its size`);
      assert.equal(cellContainer, '', style);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI adds the formula-fitting script only to a document with a displayed formula (#115)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    for (const [name, markdown, fits] of [['shown', 'Text.\n\n$$x$$\n', true], ['inline', 'Text with $x$ in it.\n', false], ['none', '# Prices\n\nIt costs $5.\n', false]]) {
      writeFileSync(join(dir, `${name}.md`), markdown);
      const r = run('--html', join(dir, `${name}.md`));
      assert.equal(r.status, 0, r.stderr);
      const html = readFileSync(join(dir, `${name}.html`), 'utf8');
      (fits ? assert.match : assert.doesNotMatch)(html, /function fitFormulas/, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The printed column's width in px: the paper's width less the style's side margins, or `margins`'.
const PAPER_WIDTH = { Letter: 8.5 * 96, A4: (210 / 25.4) * 96 };
const printedColumn = (size, margins) => {
  const [, right = margins.split(' ')[0], , left = right] = margins.split(' ');
  return PAPER_WIDTH[size] - (parseFloat(left) + parseFloat(right)) * 96;
};

// Single-cell tables of one long word, from 30 to 150 characters: across every style's column at both
// paper sizes, so some fit and some don't, and which ones depends on the column.
const WORD_SERIES = Array.from({ length: 121 }, (_, i) => `| n |\n|---|\n| ${'abcdefghij'.repeat(15).slice(0, 30 + i)} |\n`).join('\n');

// Lays the page out at the printed column's width, as fitTables does, and reports each table that runs
// past its box or has a cell whose content runs past it; whether each table was fitted, and whether it
// would run past its box if it hadn't been. Then runs fitTables again at screen width.
const fitTablesProbe = (column) => `<script>
  window.probeOut = () => {
    const html = document.documentElement;
    const out = { htmlStyle: html.getAttribute('style'), hasFit: typeof fitTables, problems: [], series: [] };
    const FIT = '[data-md2pdf-fit]';
    const overflows = (table) => {
      const parent = table.parentElement;
      const s = getComputedStyle(parent);
      const edge = parent.getBoundingClientRect().right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight);
      return Math.max(table.getBoundingClientRect().right, ...[...table.rows].map((row) => row.getBoundingClientRect().right)) > edge + 1;
    };
    // Runs f with the table as it was before it was fitted; with \`half\`, its fitted formulas at half size.
    const unfitted = (table, f, half = false) => {
      const wbrs = [...table.querySelectorAll(\`wbr\${FIT}\`)].map((wbr) => [wbr, wbr.previousSibling]);
      for (const [wbr] of wbrs) wbr.remove();
      const saved = [...table.querySelectorAll(FIT)].map((el) => [el, el.getAttribute('style')]);
      for (const [el] of saved) {
        el.style.removeProperty('overflow-wrap');
        el.style.removeProperty('font-size');
      }
      for (const [el] of saved) {
        if (half && el.classList.contains('katex')) {
          el.style.fontSize = (parseFloat(getComputedStyle(el).fontSize) / parseFloat(getComputedStyle(el.parentElement).fontSize)) / 2 + 'em';
        }
      }
      const result = f();
      for (const [el, style] of saved) el.setAttribute('style', style);
      for (const [wbr, place] of wbrs) place.after(wbr);
      return result;
    };
    // Where the text of code or a link moves to a new line: each pair of characters either side.
    const lineBreaks = (el) => {
      const chars = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        for (let i = 0; i < node.data.length; i++) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getClientRects()[0];
          if (rect) chars.push([node.data[i], rect.top]);
        }
      }
      return chars.slice(1).flatMap(([ch, top], i) => (top > chars[i][1] + 1 ? [[chars[i][0], ch]] : []));
    };
    const after = (marker, el) => marker.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
    html.style.width = '${column}px';
    [...document.querySelectorAll('table')].forEach((table, i) => {
      const group = after(document.getElementById('series'), table) ? 'series' : after(document.getElementById('fits'), table) ? 'fits' : 'overflowing';
      const name = \`\${group} table \${i} (\${table.rows[0].cells[0].textContent.trim().slice(0, 12)})\`;
      const fitted = table.querySelector(FIT) !== null;
      const wouldOverflow = unfitted(table, () => overflows(table));
      if (overflows(table)) out.problems.push(\`\${name} runs past its box\`);
      for (const cell of table.querySelectorAll('td, th')) {
        if (cell.closest('table') !== table) continue;
        // A formula's boxes reach past its text, so it's measured by where its text reaches.
        const formulas = cell.querySelectorAll('.katex-html');
        if (!formulas.length && cell.scrollWidth > cell.clientWidth + 1) out.problems.push(\`\${name}: a cell's content runs past it\`);
        const s = getComputedStyle(cell);
        const inside = cell.getBoundingClientRect().right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight) + 0.5;
        for (const formula of formulas) {
          const bases = formula.querySelectorAll(':scope > .base');
          if (!bases.length) continue;
          const range = document.createRange();
          range.setStartBefore(bases[0]);
          range.setEndAfter(bases[bases.length - 1]);
          if (range.getBoundingClientRect().right > inside) out.problems.push(\`\${name}: a formula runs past its cell by \${(range.getBoundingClientRect().right - inside).toFixed(1)}px\`);
        }
      }
      // Only a table that runs past its box is fitted, and it always is.
      if (fitted !== wouldOverflow) out.problems.push(\`\${name}: \${fitted ? 'fitted' : 'not fitted'}, but \${wouldOverflow ? 'runs' : "doesn't run"} past its box unfitted\`);
      if (group === 'fits' && wouldOverflow) out.problems.push(\`\${name} is meant to fit\`);
      if (table.getAttribute('style') !== null) out.problems.push(\`\${name} has a style of its own\`);
      if (group === 'series') out.series.push(fitted);
      // Short values and dates stay whole beside long ones.
      if (table.rows[0].cells[0].textContent.trim() === 'Id') {
        for (const row of table.rows) for (const cell of [...row.cells].slice(0, 3)) if (cell.matches(FIT) || cell.querySelector(FIT)) out.problems.push(\`\${name}: "\${cell.textContent}" may break\`);
      }
      // Code and links break only at a slash, a dot, an underscore, a hyphen or a space, unless a cell
      // breaks anywhere; and, in a cell that doesn't, code or a link no wider than its column's longest
      // unbroken piece is whole.
      const anywhere = table.querySelector(\`:is(td, th)\${FIT}\`) !== null;
      for (const el of table.querySelectorAll('code, a')) {
        const cell = el.closest('td, th');
        if (!cell || el.closest('table') !== table || el.parentElement.closest('code, a')) continue;
        const breaks = lineBreaks(el);
        if (!anywhere) {
          for (const [before, after] of breaks) {
            if (!/[\\s/-]/.test(before) && !/[\\s._]/.test(after)) out.problems.push(\`\${name}: "\${el.textContent}" breaks between "\${before}" and "\${after}"\`);
          }
        }
        if (breaks.length && el.querySelector(\`wbr\${FIT}\`) && !cell.matches(FIT) && cell.colSpan === 1) {
          // Its column's width with every cell at its narrowest, with its break points and without them.
          const narrowest = () => {
            const tableStyle = table.getAttribute('style');
            table.style.width = 'min-content';
            const s = getComputedStyle(cell);
            const width = cell.getBoundingClientRect().width - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, p) => sum + parseFloat(s[p]), 0);
            table.setAttribute('style', tableStyle ?? '');
            if (tableStyle === null) table.removeAttribute('style');
            return width;
          };
          const softened = narrowest();
          const wbrs = [...el.querySelectorAll(\`wbr\${FIT}\`)].map((wbr) => [wbr, wbr.previousSibling]);
          for (const [wbr] of wbrs) wbr.remove();
          const whole = narrowest();
          for (const [wbr, place] of wbrs) place.after(wbr);
          if (whole <= softened + 0.5) out.problems.push(\`\${name}: "\${el.textContent}" breaks, though it fits its column whole\`);
        }
      }
      // A break point sits after a slash or before a dot or an underscore, never within a run of them, in
      // the characters the text of its code or link starts or ends with, or at a dot between digits.
      for (const wbr of table.querySelectorAll(\`wbr\${FIT}\`)) {
        const el = wbr.closest('code, a');
        const range = document.createRange();
        range.selectNodeContents(el);
        range.setEndBefore(wbr);
        const head = range.toString();
        range.selectNodeContents(el);
        range.setStartAfter(wbr);
        const tail = range.toString();
        const [before, after] = [head.at(-1), tail[0]];
        const slash = before === '/' && after !== '/';
        const dot = /[._]/.test(after) && !/[._/]/.test(before) && !(after === '.' && /\\d/.test(before) && /^[._]+\\d/.test(tail));
        if (!(slash || dot) || /^[@.~/_]*$/.test(head) || /^[._]*$/.test(tail)) out.problems.push(\`\${name}: "\${el.textContent}" may break between "\${head}" and "\${tail}"\`);
      }
      if (table.rows[0].cells[0].textContent.trim() === 'Export') {
        out.export = fitted ? (anywhere ? 'anywhere' : 'natural') : 'fits';
        out.exportBreaks = lineBreaks(table.rows[1].cells[0].querySelector('code')).map((pair) => pair.join(''));
      }
      // Its formulas are as large as fits: no smaller than full size if the table fits at that size.
      const reach = () => {
        const parent = table.parentElement;
        const s = getComputedStyle(parent);
        const edge = parent.getBoundingClientRect().right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight);
        return Math.max(table.getBoundingClientRect().right, ...[...table.rows].map((row) => row.getBoundingClientRect().right)) - edge;
      };
      const shrunk = [...table.querySelectorAll('.katex')].filter((formula) => formula.matches(FIT));
      if (shrunk.length) {
        const sizes = shrunk.map((formula) => formula.style.fontSize);
        for (const formula of shrunk) formula.style.removeProperty('font-size');
        if (reach() <= 0) out.problems.push(\`\${name}: its formulas shrink, though it fits with them at full size\`);
        shrunk.forEach((formula, i) => (formula.style.fontSize = sizes[i]));
      }
      // A formula in a cell shrinks to half size before any word breaks.
      const formulas = [...table.querySelectorAll('.katex')].filter((formula) => formula.matches(FIT));
      if (formulas.length && table.querySelector(\`:is(td, th)\${FIT}\`) && !unfitted(table, () => overflows(table), true)) {
        out.problems.push(\`\${name}: words break, though it fits with its formulas at half size\`);
      }
      out.shrunk = (out.shrunk ?? 0) + formulas.length;
    });
    out.fitted = [...document.querySelectorAll(FIT)].map((el) => el.outerHTML.slice(0, 200));
    // Chrome keeps an empty style attribute after a script writes the style, unless it is set first.
    html.setAttribute('style', '');
    html.removeAttribute('style');
    if (out.hasFit === 'function') fitTables();
    out.rerun = JSON.stringify([...document.querySelectorAll(FIT)].map((el) => el.outerHTML.slice(0, 200))) === JSON.stringify(out.fitted) ? 'same' : 'changed';
    out.rerunHtmlStyle = html.getAttribute('style');
    delete out.fitted;
    return out;
  };
</script></body>`;

const fitTablesDoc = () =>
  `${readFileSync(join(FIXTURES, 'overflowing-tables.md'), 'utf8')}\n<div id="fits"></div>\n\n${readFileSync(join(FIXTURES, 'wide-tables.md'), 'utf8')}\n<div id="series"></div>\n\n${WORD_SERIES}`;

const probeFitTables = (dir, name, column, ...args) => {
  const r = run('--html', '-o', join(dir, `${name}.pdf`), ...args, join(dir, 't.md'));
  assert.equal(r.status, 0, r.stderr);
  writeFileSync(join(dir, `${name}.html`), readFileSync(join(dir, `${name}.html`), 'utf8').replace('</body>', fitTablesProbe(column)));
  const out = probeInChrome(join(dir, `${name}.html`), dir, { afterLoad: true });
  assert.deepEqual(out.problems, [], `${name}: ${out.problems.length} problems, such as ${JSON.stringify(out.problems.slice(0, 4))}`);
  assert.equal(out.hasFit, 'function', `${name}: the page runs fitTables`);
  assert.equal(out.htmlStyle, null, `${name}: the page's width is put back`);
  assert.equal(out.rerun, 'same', `${name}: running fitTables again changes nothing`);
  assert.equal(out.rerunHtmlStyle, null, name);
  assert.ok(out.series.includes(true) && out.series.includes(false), `${name}: some of the series fit and some don't`);
  return out;
};

test('a table too wide for the printed page breaks its long words and fits, in every style, at Letter and A4; one that fits is left alone (#116)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 't.md'), fitTablesDoc());
    for (const style of STYLE_NAMES) {
      const [letter, a4] = ['Letter', 'A4'].map((size) =>
        probeFitTables(dir, `${style}-${size}`, printedColumn(size, pageMargins[style]), '-s', style, '-p', size));
      // Fitted at the printed page's width, which differs between the two.
      assert.notDeepEqual(letter.series, a4.series, `${style}: the same tables fit at Letter and A4`);
      assert.ok(letter.shrunk > 0 && a4.shrunk > 0, `${style}: a formula in a cell shrinks`);
      // A copy of README's Export table breaks its package paths at their slashes, not mid-word (#126).
      if (style === 'worksheet') {
        assert.equal(letter.export, 'natural', `${style}: the Export table at Letter`);
        assert.deepEqual(letter.exportBreaks, ['/m'], `${style}: @threepenny/md2pdf/render at Letter`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a table is fitted to the page margins a --css file sets (#116)", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 't.md'), fitTablesDoc());
    writeFileSync(join(dir, 'narrow.css'), '@page { margin: 1in 1.5in; }\n');
    const plain = probeFitTables(dir, 'plain', printedColumn('Letter', pageMargins.github), '-s', 'github', '-p', 'Letter');
    const narrow = probeFitTables(dir, 'narrow', printedColumn('Letter', '1in 1.5in'), '-s', 'github', '-p', 'Letter', '--css', join(dir, 'narrow.css'));
    assert.notDeepEqual(plain.series, narrow.series);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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

test("in Newspaper, a list or quote whose table fits a printed column stays in its column, and a block whose table doesn't runs across both, at Letter and A4 (#166)", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    for (const size of ['Letter', 'A4']) {
      const column = printedColumn(size, pageMargins.newspaper);
      const printed = (fixture) => {
        const name = `${fixture}-${size}`;
        const r = run('--html', '-o', join(dir, `${name}.pdf`), '-s', 'newspaper', '-p', size, join(FIXTURES, `${fixture}.md`));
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
        const r = run('--html', '-o', join(dir, `${name}.pdf`), '-s', style, '-p', size, join(dir, 't.md'));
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

const render = (markdown) =>
  createRenderer({ hljs: { getLanguage: () => undefined } }).render(markdown).replace(/<svg[^]*?<\/svg>/g, '<svg/>');

test('GitHub alerts render as titled boxes in their own family', () => {
  for (const type of ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']) {
    const family = type.toLowerCase();
    const title = type[0] + family.slice(1);
    assert.equal(
      render(`> [!${type}]\n> Body *text*.`),
      `<div class="markdown-alert markdown-alert-${family}" data-callout="${family}">\n` +
        `<p class="markdown-alert-title"><svg/>${title}</p>\n<p>Body <em>text</em>.</p>\n</div>\n`,
    );
  }
});

test('Obsidian callouts take a title, ignore fold markers and map types to families', () => {
  assert.equal(
    render('> [!question]- Is it **done**?\n> Not yet.\n>\n> - one'),
    '<div class="markdown-alert markdown-alert-warning" data-callout="question">\n' +
      '<p class="markdown-alert-title"><svg/>Is it <strong>done</strong>?</p>\n<p>Not yet.</p>\n<ul>\n<li>one</li>\n</ul>\n</div>\n',
  );
  assert.match(render('> [!bug]+ Crash on save'), /^<div class="markdown-alert markdown-alert-caution" data-callout="bug">\n<p class="markdown-alert-title"><svg\/>Crash on save<\/p>\n<\/div>/);
  assert.match(render('> [!success]\n> Shipped.'), /markdown-alert-tip" data-callout="success"[^]*>Success<\/p>/);
  assert.match(render('> [!example]\n> x'), /markdown-alert-important/);
  assert.match(render('> [!cite]\n> x'), /markdown-alert-quote/);
});

test('unknown callout types look like notes; ordinary and nested quotes still work', () => {
  assert.match(render('> [!mystery]\n> x'), /markdown-alert-note" data-callout="mystery"[^]*>Mystery<\/p>/);
  assert.equal(render('> Just a quote, [!note] and all.'), '<blockquote>\n<p>Just a quote, [!note] and all.</p>\n</blockquote>\n');
  assert.match(render('> > [!tip]\n> > inner'), /^<blockquote>\n<div class="markdown-alert markdown-alert-tip"[^]*<\/div>\n<\/blockquote>/);
});

test('a callout closes at its own blockquote, around quotes nested in it and inside list items', () => {
  assert.equal(
    render('> [!note]\n> > inner\n>\n> after'),
    '<div class="markdown-alert markdown-alert-note" data-callout="note">\n<p class="markdown-alert-title"><svg/>Note</p>\n' +
      '<blockquote>\n<p>inner</p>\n</blockquote>\n<p>after</p>\n</div>\n',
  );
  assert.equal(
    render('- > [!tip]\n  > x'),
    '<ul>\n<li>\n<div class="markdown-alert markdown-alert-tip" data-callout="tip">\n' +
      '<p class="markdown-alert-title"><svg/>Tip</p>\n<p>x</p>\n</div>\n</li>\n</ul>\n',
  );
});

test('front matter at the start of the document is left out', () => {
  assert.equal(render('---\ntitle: Notes\ntags: [a, b]\n---\n\n# Heading\n\nBody'), '<h1 id="heading" tabindex="-1">Heading</h1>\n<p>Body</p>\n');
  assert.equal(render('---\r\ntitle: Notes\r\n---\r\nBody'), '<p>Body</p>\n');
  assert.equal(render('---\n---\nBody'), '<p>Body</p>\n');
  assert.equal(render('---\ntitle: Notes\n---'), '');
});

test('--- elsewhere, unclosed or longer still renders as before', () => {
  assert.equal(render('Intro\n\n---\n\nAfter'), '<p>Intro</p>\n<hr>\n<p>After</p>\n');
  assert.equal(render('---\nnot closed\n\nBody'), '<hr>\n<p>not closed</p>\n<p>Body</p>\n');
  assert.equal(render('----\nsetext\n----'), '<hr>\n<h2 id="setext" tabindex="-1">setext</h2>\n');
  assert.match(render('> ---\n> quoted\n> ---'), /^<blockquote>\n<hr>/);
});

test('a document that opens with a --- divider keeps its first section', () => {
  assert.equal(
    render('---\n\n# Title\n\ntext\n\n---\n\nend'),
    '<hr>\n<h1 id="title" tabindex="-1">Title</h1>\n<p>text</p>\n<hr>\n<p>end</p>\n',
  );
  assert.equal(render('---\nJust a paragraph.\n---\n'), '<hr>\n<h2 id="just-a-paragraph" tabindex="-1">Just a paragraph.</h2>\n');
  assert.equal(render('---\n# Only a heading\n---\nBody'), '<hr>\n<h1 id="only-a-heading" tabindex="-1">Only a heading</h1>\n<hr>\n<p>Body</p>\n');
  assert.equal(titleOf('---\n\n# Title\n\ntext\n\n---\n\nend', 'stem'), 'Title');
  // An AI answer's opening list, with or without a heading over it.
  assert.equal(
    render('---\n\n## Key takeaways\n\n- One\n- Two\n\n---\n\nMore'),
    '<hr>\n<h2 id="key-takeaways" tabindex="-1">Key takeaways</h2>\n<ul>\n<li>One</li>\n<li>Two</li>\n</ul>\n<hr>\n<p>More</p>\n',
  );
  assert.match(render('---\n- One\n- Two\n---\n\nBody'), /^<hr>\n<ul>\n<li>One<\/li>/);
  // Real front matter: properties, lists, block scalars and comments.
  assert.equal(render('---\ntags:\n  - a\n- b\nnote: |\n  two\n  lines\n# a comment\n---\nBody'), '<p>Body</p>\n');
});

test('titleOf skips front matter and falls back to its title field', () => {
  assert.equal(titleOf('---\ntitle: From YAML\n---\n# From heading', 'stem'), 'From heading');
  assert.equal(titleOf('---\ntitle: From YAML\n---\nNo heading', 'stem'), 'From YAML');
  assert.equal(titleOf('---\n# a YAML comment\ntitle: From YAML\n---\nNo heading', 'stem'), 'From YAML');
  assert.equal(titleOf('---\ntitle: "Quoted: title"\n---\n', 'stem'), 'Quoted: title');
  assert.equal(titleOf("---\nsubtitle: x\ntitle: 'Single'\n---\n", 'stem'), 'Single');
  assert.equal(titleOf('---\ntags: [a]\n---\nNothing', 'stem'), 'stem');
  assert.equal(titleOf('title: Not front matter\n', 'stem'), 'stem');
});

test('titleOf reads block-scalar titles and drops a trailing comment (#105)', () => {
  const title = (yaml) => titleOf(`---\n${yaml}\n---\nNo heading`, 'stem');
  assert.equal(title('title: >\n  Folded\n  over lines\nauthor: x'), 'Folded over lines');
  assert.equal(title('title: |\n  Literal\n\n  lines\n'), 'Literal lines');
  assert.equal(title('title: >-\n\tTabbed'), 'Tabbed');
  assert.equal(title('title: |2+ # why\n    Indicators'), 'Indicators');
  assert.equal(title('title: >\nauthor: x'), 'stem');
  assert.equal(title('title: |'), 'stem');
  assert.equal(title('title: > not a block'), '> not a block');
  assert.equal(title("title: It's here  # comment"), "It's here");
  assert.equal(title('title: "Quoted # kept" # dropped'), 'Quoted # kept');
  assert.equal(title("title: 'It''s'"), "It''s");
  assert.equal(title('title: C# and F#'), 'C# and F#');
  assert.equal(title('title: # only a comment'), 'stem');
  assert.equal(title('Title: Caps'), 'stem');
  assert.equal(title('titles: x\nsubtitle: y'), 'stem');
});

test('a byte-order mark changes nothing (#105)', () => {
  for (const doc of ['# Title\n\nBody', '---\ntitle: From YAML\ntags: [a]\n---\nBody', '---\ntitle: >\n  Folded\n---\n\n- item']) {
    assert.equal(render(`\uFEFF${doc}`), render(doc), doc);
    assert.equal(titleOf(`\uFEFF${doc}`, 'stem'), titleOf(doc, 'stem'), doc);
    assert.notEqual(titleOf(doc, 'stem'), 'stem');
  }
  assert.equal(render('\uFEFF# Title'), '<h1 id="title" tabindex="-1">Title</h1>\n');
  // One mark, and only at the very start.
  assert.match(render('\uFEFF\uFEFF---\ntitle: x\n---\nBody'), /title: x/);
  assert.equal(titleOf('\uFEFF\uFEFF---\ntitle: x\n---\nBody', 'stem'), 'stem');
  assert.equal(render('Text\n\n\uFEFF# Not a heading'), '<p>Text</p>\n<p>\uFEFF# Not a heading</p>\n');
});

test('the CLI reads a file that starts with a byte-order mark (#105)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'note.md'), '\uFEFF---\ntags: [a]\n---\n# From Notepad\n');
    const r = run('--html', join(dir, 'note.md'));
    assert.equal(r.status, 0, r.stderr);
    const html = readFileSync(join(dir, 'note.html'), 'utf8');
    assert.match(html, /<title>From Notepad<\/title>/);
    assert.match(html, /<article class="markdown-body">\n<h1 id="from-notepad"[^>]*>From Notepad<\/h1>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('titleOf reads the heading as it renders, never a # line in code', () => {
  assert.equal(titleOf('```bash\n# install deps\nnpm i\n```\n\n# Setup guide\n', 'stem'), 'Setup guide');
  assert.equal(titleOf('    # indented code\n\nText', 'stem'), 'stem');
  assert.equal(titleOf('```\n# only in code\n```\n', 'stem'), 'stem');
  assert.equal(titleOf('# Meeting with [[Sam]]', 'stem'), 'Meeting with Sam');
  assert.equal(titleOf('# The **final** plan', 'stem'), 'The final plan');
  assert.equal(titleOf('# Use `npm` & [the docs](https://example.com) <em>now</em> :tada:', 'stem'), 'Use npm & the docs now 🎉');
  assert.equal(titleOf('## Not a title\n\nUnderlined\n===\n', 'stem'), 'Underlined');
});

test('titleOf reads a title written in raw HTML, the same h1 as the running header (#114)', () => {
  const md = createRenderer({ hljs });
  const both = (src) => {
    const title = titleOf(src, 'stem');
    assert.equal(title, headingText(md.render(src)) || 'stem', src);
    return title;
  };
  assert.equal(both('<h1>Café &amp; menu</h1>'), 'Café & menu');
  assert.equal(both('---\ntitle: Old\n---\n<h1>New</h1>'), 'New');
  // Whichever comes first, Markdown or raw HTML.
  assert.equal(both('# Markdown\n\n<h1>Raw</h1>'), 'Markdown');
  assert.equal(both('<h1>Raw</h1>\n\n# Markdown'), 'Raw');
  assert.equal(both('Text <H1 class=x>Inline</H1 > more'), 'Inline');
  assert.equal(both('<h1>\n\nA *b*\n\n</h1>'), 'A b');
  assert.equal(both('<h1>Unclosed\n\n# Markdown'), 'Unclosed\nMarkdown');
  // An h1 in a comment or an attribute value isn't one, and a comment that never closes hides the rest.
  assert.equal(both('<!-- <h1>No</h1> -->\n\n# Yes'), 'Yes');
  assert.equal(both('<p><img alt="<h1>x</h1>"></p>\n\n# Real'), 'Real');
  assert.equal(both('<div><!--\n\n# Hidden\n\n-->'), 'stem');
  assert.equal(both('<h1></h1>\n\n# Later'), 'stem');
  // Code after raw HTML renders too.
  assert.equal(both('<br>\n\n```js\nlet a = 1 < 2;\n```\n\n# After code'), 'After code');
  assert.equal(both('<h1>\n\n```js\nlet a = 1 < 2;\n```\n\n</h1>'), 'let a = 1 < 2;');
});

test('the CLI titles the PDF with the heading as it renders', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'note.md'), '```bash\n# install deps\n```\n\n# The **final** plan for [[Sam]]\n');
    const r = run('--html', join(dir, 'note.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(dir, 'note.html'), 'utf8'), /<title>The final plan for Sam<\/title>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('$ math renders beside a line break; prices stay text', async () => {
  const { default: katex } = await import('katex');
  const md = createRenderer({ hljs, math: { katex } });
  const formulas = (src) => md.render(src).match(/<eq>/g)?.length ?? 0;
  assert.equal(formulas('First line ends with $x$\n$y$ starts the second line, and so\non with $z$.'), 3);
  assert.equal(formulas('A formula $x$, then $y$; then $z$.'), 3);
  assert.equal(formulas('It costs $5 and $10.\nOr $5\nand $10.'), 0);
  assert.match(md.render('Displayed\n$$a+b$$\ninline'), /<eqn>/);
  // Prices beside a formula stay text too (#94).
  for (const src of ['From $5 to $10 each, $x$', '$5 and $x$ and $10', '$x$ costs $5']) {
    const html = md.render(src);
    assert.equal(formulas(src), 1, src);
    assert.doesNotMatch(html, /katex-error/, src);
    assert.match(html, /<annotation encoding="application\/x-tex">x<\/annotation>/, src);
  }
  assert.equal(formulas('Pay $5, or $\\$5$'), 1);
});

test('$ math renders beside emphasis, parentheses and ? ! : (#99)', async () => {
  const { default: katex } = await import('katex');
  const md = createRenderer({ hljs, math: { katex } });
  const formulas = (src) => md.render(src).match(/<eq>/g)?.length ?? 0;
  for (const src of ['**Answer: $x=2$**', 'the root ($x=2$) is', 'Is it $x=2$?', 'So $x=2$: done', 'It is $x=2$!',
    '*$x=2$*', '_$x=2$_', '__Answer: $x=2$__']) {
    const html = md.render(src);
    assert.equal(formulas(src), 1, src);
    assert.match(html, /<annotation encoding="application\/x-tex">x=2<\/annotation>/, src);
  }
  assert.match(md.render('**Answer: $x=2$**'), /<strong>Answer: <eq>/);
  // Prices stay text beside the same punctuation.
  for (const src of ['($5 and $10)', '**$5 and $10**', 'Is it $5 or $10?', 'From $5: $10!', '($5)', '$5-$10)']) {
    assert.equal(formulas(src), 0, src);
  }
  // A $ still needs one of them beside it.
  for (const src of ['a$x$', '$x$b', 'US$5 and US$10', '$HOME/$USER']) assert.equal(formulas(src), 0, src);
});

test('starred environments render as displayed formulas (#94)', async () => {
  const { default: katex } = await import('katex');
  const md = createRenderer({ hljs, math: { katex } });
  for (const [env, body] of [['align*', 'a &= b \\\\ c &= d'], ['equation*', 'E = mc^2'], ['gather*', 'a \\\\ b'], ['alignat*', '{1} a &= b']]) {
    const html = md.render(`\\begin{${env}}\n${body}\n\\end{${env}}\n\nAfter.`);
    assert.match(html, /^<section><eqn><span class="katex-display">/, env);
    assert.doesNotMatch(html, /katex-error/, env);
    assert.match(html, /<p>After\.<\/p>/, env);
  }
  // A starred end doesn't close the unstarred environment, nor the other way round.
  assert.doesNotMatch(md.render('\\begin{align}x\\end{align*}'), /<eqn>/);
  assert.doesNotMatch(md.render('\\begin{align*}x\\end{align}'), /<eqn>/);
});

test('formulas carry MathML for screen readers and look as before (#94)', async () => {
  const { default: katex } = await import('katex');
  const md = createRenderer({ hljs, math: { katex } });
  const html = md.render('Euler: $e^{i\\pi} + 1 = 0$');
  assert.match(html, /<span class="katex-mathml"><math xmlns="http:\/\/www\.w3\.org\/1998\/Math\/MathML">/);
  assert.match(html, /<annotation encoding="application\/x-tex">e\^\{i\\pi\} \+ 1 = 0<\/annotation>/);
  assert.match(html, /<span class="katex-html" aria-hidden="true">/);
});

test('the running header shows a formula in the first heading as its TeX (#94)', async () => {
  const { default: katex } = await import('katex');
  const md = createRenderer({ hljs, math: { katex } });
  const header = (src) => headingText(md.render(src));
  assert.equal(header("# Euler $e^{i\\pi}$ and $f'(x) < 1$"), "Euler $e^{i\\pi}$ and $f'(x) < 1$");
  assert.equal(header('# A \\(x\\) and $$y$$'), 'A $x$ and $$y$$');
  // A formula that failed to render shows its source, as on the page.
  assert.equal(header('# Bad $\\frac{$ end'), 'Bad \\frac{ end');
  assert.equal(header('# No math & <b>tags</b>'), 'No math & tags');
  const doc = buildDocument({ bodyHtml: md.render('# Euler $e^{i\\pi}$\n\nText.'), title: 't', css: '' });
  assert.match(doc, /--document-title: "Euler \$e\^\{i\\\\pi\}\$";/);
});

test('the running header reads a title written in raw HTML as a browser shows it (#100)', () => {
  const md = createRenderer({ hljs });
  const header = (src) => headingText(md.render(src));
  assert.equal(header('<h1 align="center"><img src="logo.png" width="32">&nbsp;Project</h1>'), 'Project');
  assert.equal(header('<h1>Caf&eacute; &mdash; menu &#169;</h1>'), 'Café — menu ©');
  assert.equal(header('<H1>Upper</H1>'), 'Upper');
  assert.equal(header('<!-- <h1>Draft</h1> -->\n\n# Real'), 'Real');
  assert.equal(header('<h1 title="a>b">Attr</h1>'), 'Attr');
  assert.equal(header('<h1 title=\'<!--\'>A <!-- b > c --> d<br/>e</h1>'), 'A  de');
  assert.equal(header('<h10>Not a heading</h10>\n\n# Heading'), 'Heading');
  // A quote opens an attribute value only after =.
  assert.equal(header('<h1 class=it\'s>Title</h1>'), 'Title');
  assert.equal(header('<h1>A <span title=don\'t data-x = "a>b">B</span> C</h1>'), 'A B C');
  // An h1 or a comment in an attribute value isn't one, and a </h1> in a comment doesn't close the heading.
  assert.equal(header('<p><img alt="<!--"></p>\n\n<h1>T</h1>'), 'T');
  assert.equal(header('<p><img alt="<h1>x</h1>"></p>\n\n# Real'), 'Real');
  assert.equal(header('<h1>A <!-- </h1> --> B</h1>'), 'A  B');
  const doc = buildDocument({ bodyHtml: md.render('<h1>Caf&eacute; &quot;menu&quot;</h1>'), title: 't', css: '' });
  assert.match(doc, /--document-title: "Café \\"menu\\"";/);
  assert.equal(headingText('<h1>a'.repeat(5)), '');
});

test('the CLI takes the document title from front matter when there is no heading', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  writeFileSync(join(dir, 'note.md'), '---\ntitle: Weekly notes\n---\n\nJust a paragraph.\n');
  const r = run('--html', join(dir, 'note.md'));
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(dir, 'note.html'), 'utf8');
  assert.match(html, /<title>Weekly notes<\/title>/);
  assert.equal(html.match(/<article class="markdown-body">\n([^]*)<\/article>/)[1], '<p>Just a paragraph.</p>\n\n');
});

test('(c), (r) and (tm) print as typed; dashes, ellipses and quotes are set as before (#108)', () => {
  assert.equal(render('(a) one (b) two (c) three; Rule 12(c), f(r), Acme(tm)'), '<p>(a) one (b) two (c) three; Rule 12(c), f(r), Acme(tm)</p>\n');
  assert.equal(render('(C) (R) (TM) *(c)* **(tm)**'), '<p>(C) (R) (TM) <em>(c)</em> <strong>(tm)</strong></p>\n');
  assert.match(render('# Rule 12(c)\n\n| (r) |\n|---|\n| (tm) |\n\n[[#Rule 12(c)]]'), /<h1 id="rule-12c"[^>]*>Rule 12\(c\)<\/h1>[^]*<th>\(r\)<\/th>[^]*<td>\(tm\)<\/td>[^]*<a href="#rule-12c">/);
  assert.equal(titleOf('# Rule 12(c) for Acme(tm)', 'stem'), 'Rule 12(c) for Acme(tm)');
  assert.equal(titleOf('---\ntitle: Part (c)\n---\n', 'stem'), 'Part (c)');
  assert.equal(render('© ® ™ &copy; &#169; &reg; &trade;'), '<p>© ® ™ © © ® ™</p>\n');
  // Everything else is set as markdown-it's typographer sets it.
  const theirs = new MarkdownIt({ html: true, linkify: true, typographer: true });
  for (const text of [
    'a -- b --- c, d--e, f---g, ---- and -----',
    'Wait... what?.... no!..... really???? yes!!!!! one,, two,,,',
    '10 +- 2 and "double" and \'single\' and it\'s',
    'https://example.com/a--b...c stays, `a -- b...` stays, [a -- b...](https://example.com/--)',
    'line one --\n-- line two...\n...and three',
  ]) {
    // Without the marks md2pdf adds to a long address (#150).
    const unmarked = render(text).replace(/ class="markdown-address"/g, '');
    assert.equal(unmarked, theirs.render(text), text);
  }
  assert.equal(render('a -- b... +-1'), '<p>a – b… ±1</p>\n');
});

test('wikilinks render as the text Obsidian shows', () => {
  assert.equal(render('[[Note]] [[Note|alias]] [[Note#Heading]] [[Note#A#B]]'), '<p>Note alias Note &gt; Heading Note &gt; A &gt; B</p>\n');
  assert.equal(render('[[Note#^block-id]] [[ Spaced | Alias ]] [[folder/Note.md]]'), '<p>Note Alias folder/Note.md</p>\n');
  assert.equal(render('[[Note\\|escaped pipe]]'), '<p>escaped pipe</p>\n');
  assert.match(render('| a |\n|---|\n| [[Note\\|in a table]] |'), /<td>in a table<\/td>/);
  assert.equal(render('## My **bold** heading\n\nSee [[#My bold heading]].'),
    '<h2 id="my-bold-heading" tabindex="-1">My <strong>bold</strong> heading</h2>\n<p>See <a href="#my-bold-heading">My bold heading</a>.</p>\n');
  // The link must match the heading's id after typographer and emoji replacements.
  for (const heading of ['A -- B', 'Notes (c) 2024', ':rocket: Launch']) {
    const html = render(`## ${heading}\n\n[[#${heading}]]`);
    assert.equal(html.match(/<a href="#([^"]+)"/)[1], html.match(/<h2 id="([^"]+)"/)[1], heading);
  }
});

test('brackets that are not wikilinks render as before', () => {
  assert.equal(render('\\[[escaped]] `[[code]]` [[unclosed and [[]] [[a\nb]]'), '<p>[[escaped]] <code>[[code]]</code> [[unclosed and [[]] [[a\nb]]</p>\n');
  // AI assistants write citations as [[1]](url): a link whose text is [1].
  assert.equal(render('Cited.[[1]](https://example.com)'), '<p>Cited.<a href="https://example.com">[1]</a></p>\n');
  assert.equal(render('[[|]] ![[|]] ![[|alias]]'), '<p>[[|]] ![[|]] ![[|alias]]</p>\n');
  // Obsidian reads any [[…]] as a wikilink, so bracketed prose outside code loses its brackets too.
  assert.equal(render('the matrix [[1, 2]]'), '<p>the matrix 1, 2</p>\n');
  assert.equal(render('[see [[Note]] here](https://example.com)'), '<p><a href="https://example.com">see Note here</a></p>\n');
});

test('image embeds render as images; other embeds as a labelled placeholder', () => {
  assert.equal(render('![[Pasted image 1.png]]'), '<p><img src="Pasted%20image%201.png" alt="Pasted image 1.png"></p>\n');
  assert.equal(render('![[a.png|A cat]] ![[a.png|300]] ![[a.png|300x200]]'),
    '<p><img src="a.png" alt="A cat"> <img src="a.png" alt="a.png" width="300"> <img src="a.png" alt="a.png" width="300" height="200"></p>\n');
  assert.equal(render('![[Other note]]'), '<p><span class="markdown-embed">Embedded note: Other note</span></p>\n');
  assert.equal(render('![[Other note#Part|Alias]] ![[Slides.pdf]]'),
    '<p><span class="markdown-embed">Embedded note: Other note &gt; Part</span> <span class="markdown-embed">Embedded file: Slides.pdf</span></p>\n');
  assert.equal(render('![[javascript:alert(1).png]]'), '<p><img src="" alt="javascript:alert(1).png"></p>\n');
  assert.equal(render('![[<b>x</b>]]'), '<p><span class="markdown-embed">Embedded note: &lt;b&gt;x&lt;/b&gt;</span></p>\n');
});

test('the CLI loads an embedded image relative to the note', () => {
  const dir = workspace();
  writeFileSync(join(dir, 'note.md'), 'Chart:\n\n![[images/bar.png]]\n');
  const r = run(join(dir, 'note.md'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(dir, 'note.pdf'), 'latin1'), /\/Subtype\s*\/Image/);
});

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
          if (!/^\\s*(\\.markdown-body|:where\\(\\.markdown-body\\))(?![\\w-])/.test(sel)) global.push(sel.trim());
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

test('--output writes to the given path', () => {
  const dir = workspace();
  const target = join(dir, 'custom name.pdf');
  const r = run('-o', target, join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(target));
});

test('converts multiple files in one call', () => {
  const dir = workspace();
  copyFileSync(join(dir, 'sample.md'), join(dir, 'second.md'));
  const r = run(join(dir, 'sample.md'), join(dir, 'second.md'));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, 'sample.pdf')) && existsSync(join(dir, 'second.pdf')));
});

test('A4 page size produces a different page box than Letter', () => {
  const dir = workspace();
  run('-o', join(dir, 'a4.pdf'), '-p', 'A4', join(dir, 'sample.md'));
  run('-o', join(dir, 'letter.pdf'), join(dir, 'sample.md'));
  const box = (f) => readFileSync(join(dir, f), 'latin1').match(/\/MediaBox\s*\[([^\]]+)\]/)[1].trim();
  assert.notEqual(box('a4.pdf'), box('letter.pdf'));
});

test('reports a missing file with exit code 1', () => {
  const r = run('/nonexistent/nope.md');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No such file/);
});

test('a PDF that can\'t be written fails, even with an older PDF at its path (#103)', () => {
  const dir = workspace();
  const target = join(dir, 'out.pdf');
  writeFileSync(target, 'older');
  chmodSync(target, 0o444);
  const r = run('-o', target, join(dir, 'sample.md'));
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^md2pdf: .*sample\.md: Could not write .*out\.pdf: EACCES: permission denied\n$/);
  assert.equal(readFileSync(target, 'utf8'), 'older');
});

test('a missing output folder is named in one line (#103)', () => {
  const dir = workspace();
  const r = run('-o', join(dir, 'missing', 'x.pdf'), join(dir, 'sample.md'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^md2pdf: .*sample\.md: No such folder: .*missing\n$/);
});

test('an input is never replaced by its own PDF (#103)', () => {
  const dir = workspace();
  const input = join(dir, 'report.pdf');
  copyFileSync(join(dir, 'sample.md'), input);
  const before = readFileSync(input, 'utf8');
  for (const args of [[input], ['-o', input, input], ['-o', join(dir, 'REPORT.PDF'), input]]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /would replace the file it is made from/);
    assert.equal(readFileSync(input, 'utf8'), before);
  }
});

test('--html never replaces an input with the page it renders (#110)', () => {
  const dir = workspace();
  const input = join(dir, 'note.html');
  copyFileSync(join(dir, 'sample.md'), input);
  symlinkSync(input, join(dir, 'link.html'));
  const before = readFileSync(input, 'utf8');
  const cases = [['--html', input], ['--html', '-o', join(dir, 'x.pdf'), join(dir, 'x.html')], ['--html', '-o', join(dir, 'link.pdf'), input]];
  copyFileSync(input, join(dir, 'x.html'));
  if (existsSync(join(dir, 'NOTE.HTML'))) cases.push(['--html', '-o', join(dir, 'NOTE.pdf'), input]);
  for (const args of cases) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /The HTML would replace the file it is made from/);
    assert.equal(readFileSync(args.at(-1), 'utf8'), before);
  }
  copyFileSync(input, join(dir, 'sample.html'));
  const r = run('--html', join(dir, 'sample.md'), join(dir, 'sample.html'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /sample\.md: The HTML would replace .*sample\.html, another input/);
  assert.equal(readFileSync(join(dir, 'sample.html'), 'utf8'), before);
});

test('two inputs that would write the same PDF are reported (#103)', () => {
  const dir = workspace();
  copyFileSync(join(dir, 'sample.md'), join(dir, 'sample.markdown'));
  let r = run(join(dir, 'sample.md'), join(dir, 'sample.markdown'));
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim().split('\n').length, 1);
  assert.match(r.stderr, /sample\.markdown: .*sample\.pdf was already written from .*sample\.md/);
  // The same PDF under another name: by case where the disk ignores it, and through a symlink.
  symlinkSync(join(dir, 'sample.pdf'), join(dir, 'other.pdf'));
  copyFileSync(join(dir, 'sample.md'), join(dir, 'other.md'));
  r = run(join(dir, 'sample.md'), join(dir, 'other.md'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /other\.md: .*other\.pdf was already written from .*sample\.md/);
  if (existsSync(join(dir, 'SAMPLE.MD'))) {
    rmSync(join(dir, 'sample.markdown'));
    copyFileSync(join(dir, 'sample.md'), join(dir, 'SAMPLE.markdown'));
    r = run(join(dir, 'sample.md'), join(dir, 'SAMPLE.markdown'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /SAMPLE\.markdown: .*SAMPLE\.pdf was already written from .*sample\.md/);
  }
});

// Page sizes the CLI and buildDocument refuse: unknown words, malformed lengths, CSS that would leave the
// @page rule or the <style> element (#111), whitespace CSS doesn't treat as whitespace, and characters that
// only look like the ones taken.
const BAD_PAGE_SIZES = [
  'Bogus', 'A4 sideways', '5 8', '5.in 8in', '5in -8in', '5in 8in 2in', 'auto landscape', 'A4 A3', '', ' ',
  'Letter; } body { color: red', 'A4; } body { display:none', 'A4 }</style><script>x</script>', '</style>',
  'url(https://example.com/x)', 'A4;', 'A4 /**/', '5in 8in !important', '"A4"', 'calc(5in) 8in', 'A4\\;',
  'A4\u00a0landscape', 'A4\u000blandscape', 'A4\u2028landscape', '\ufeffA4', 'A\u212a', '５in 8in',
];
// A sample of the sizes the CLI took before #111 and still takes, paper names in three cases.
const GOOD_PAGE_SIZES = [
  ...['a5', 'a4', 'a3', 'b5', 'b4', 'jis-b5', 'jis-b4', 'letter', 'legal', 'ledger'].flatMap((paper) =>
    [paper, paper.toUpperCase(), paper[0].toUpperCase() + paper.slice(1)].flatMap((name) => [
      name, `${name} portrait`, `${name} landscape`, `landscape ${name}`, `Portrait ${name}`,
    ]),
  ),
  'auto', 'AUTO', ' auto ', 'portrait', 'landscape', 'Landscape', '5in 8in', '148mm 210mm', '+5.0in .8e1in',
  '10em 20rem', '50vw 50vh', '5in', '0in', '1cm\t2cm', '1q\n2pc', '3pt\r\n4px', '2ex\f3ch', '1vmin 1vmax',
];

test('an unknown page size is an error; names, orientations and lengths are taken (#103)', () => {
  const dir = workspace();
  for (const size of BAD_PAGE_SIZES) {
    const r = run('-p', size, join(dir, 'sample.md'));
    assert.equal(r.status, 2, size);
    assert.match(r.stderr, /unknown page size/);
    assert.ok(!existsSync(join(dir, 'sample.pdf')));
  }
  const box = (size) => {
    const r = run('-o', join(dir, 'sized.pdf'), '-p', size, join(dir, 'sample.md'));
    assert.equal(r.status, 0, `${size}: ${r.stderr}`);
    return readFileSync(join(dir, 'sized.pdf'), 'latin1').match(/\/MediaBox\s*\[([^\]]+)\]/)[1].trim().split(/\s+/).slice(2).map(Math.round);
  };
  assert.deepEqual(box('legal'), [612, 1008]);
  assert.deepEqual(box('A4 landscape'), [842, 595]);
  assert.deepEqual(box('landscape letter'), [792, 612]);
  assert.deepEqual(box('5in 8in'), [360, 576]);
  assert.deepEqual(box('148mm 210mm'), box('A5'));
  assert.deepEqual(box('+5.0in .8e1in'), [360, 576]);
  assert.deepEqual(box('10em 20rem'), [120, 240]);
  assert.deepEqual(box('50vw 50vh'), [306, 396]);
  assert.deepEqual(box('auto'), [612, 792]);
  // The size is written as given, not tidied, so a PDF made before #111 prints the same.
  assert.equal(run('--html', '-o', join(dir, 'sized.pdf'), '-p', 'A4  Landscape', join(dir, 'sample.md')).status, 0);
  assert.match(readFileSync(join(dir, 'sized.html'), 'utf8'), /@page \{ size: A4 {2}Landscape; \}/);
});

test("buildDocument's css can't end its style element, and means what it did (#119)", () => {
  const closers = ['</style>', '</STYLE >', '</style/>', '</sTyLe\t', '</style'];
  for (const closer of closers) {
    const doc = buildDocument({ bodyHtml: '<p>x</p>', title: 't', css: `p { color: red }${closer}<img src=x onerror=alert(1)>` });
    assert.equal(doc.match(/<\/style/gi).length, 1, closer);
    assert.match(doc, /<\/style>\n<\/head>/);
  }
  // CSS without one is written as given.
  const css = `@font-face { font-family: "A"; src: url("fonts/a.woff2") format("woff2"), url(b.woff) }
/* a comment </sty le> */ p::after { content: "<\/" '\\3c /style>' } a[href^="<"] { color: rgb(1 2 3) }`;
  assert.ok(buildDocument({ bodyHtml: '', title: 't', css }).includes(`<style>\n${css}\n@page`));
  // In Chrome, the escaped CSS keeps its meaning, the rules after it apply, and nothing reads as HTML.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const probe = `<script>
      const content = (id) => getComputedStyle(document.getElementById(id), '::after').content;
      window.probeOut = {
        a: content('a'), b: content('b'), image: getComputedStyle(document.getElementById('c')).backgroundImage,
        color: getComputedStyle(document.getElementById('a')).color, styles: document.querySelectorAll('style').length,
        injected: document.querySelectorAll('img, #injected').length,
        title: getComputedStyle(document.documentElement).getPropertyValue('--document-title'),
      };
    </script>`;
    writeFileSync(join(dir, 'doc.html'), buildDocument({
      bodyHtml: `<h1>Title</h1><p id="a">a</p><p id="b">b</p><p id="c">c</p>${probe}`,
      title: 't',
      css: `#a::after { content: "</style><p id=injected>" } #b::after { content: '</STYLE >' }
#c { background-image: url(x</style>.png) } #a { color: rgb(1, 2, 3) }</style><img src=x>`,
    }));
    const out = probeInChrome(join(dir, 'doc.html'), dir);
    assert.deepEqual({ ...out, image: out.image.endsWith('/x%3C/style%3E.png")') }, {
      a: '"</style><p id=injected>"', b: '"</STYLE >"', image: true, color: 'rgb(1, 2, 3)', styles: 1, injected: 0, title: '"Title"',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDocument takes only the page sizes the CLI takes, and writes them as given (#111)', () => {
  const doc = (pageSize) => buildDocument({ bodyHtml: '<p>x</p>', title: 't', css: '', pageSize });
  for (const size of [...BAD_PAGE_SIZES, null, 5, true, ['A4'], new String('A4'), { toString: () => 'A4; } body { color: red' }]) {
    assert.throws(() => doc(size), TypeError, JSON.stringify(size));
    assert.equal(isPageSize(size), false, JSON.stringify(size));
  }
  for (const size of GOOD_PAGE_SIZES) {
    assert.ok(doc(size).includes(`@page { size: ${size}; }`), JSON.stringify(size));
    assert.equal(isPageSize(size), true, JSON.stringify(size));
  }
  assert.match(doc(undefined), /@page \{ size: Letter; \}/);
  // The message names the value, with < > & escaped for a host that shows it as HTML, and cut short.
  assert.throws(() => doc('A4 }</style><script>x</script>&'), {
    message: /^buildDocument: pageSize "A4 }\\u003c\/style\\u003e\\u003cscript\\u003ex\\u003c\/script\\u003e\\u0026" isn't a page size/,
  });
  // So are line and paragraph separators, C1 controls and bidi overrides, which can forge or reorder log lines.
  assert.throws(() => doc('a\u2028b\u2029c\u0085d\u009b31m\u202ee\u00a0'), {
    message: /pageSize "a\\u2028b\\u2029c\\u0085d\\u009b31m\\u202ee\\u00a0" isn't/,
  });
  assert.throws(() => doc('x'.repeat(500)), (err) => err.message.includes(`"${'x'.repeat(80)}…" isn't`));
  assert.throws(() => doc(null), { message: /pageSize null isn't/ });
  assert.throws(() => doc({}), { message: /pageSize an object isn't/ });
  assert.throws(() => doc(['A4']), { message: /pageSize an object isn't/ });
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assert.throws(() => doc(proxy), { message: /pageSize an object isn't/ });
});

// A stand-in Chrome whose first `failures` launches die as `failure` says, by default as a Chrome that
// can't load its framework does. Later launches print: a PDF where --print-to-pdf names one, and a probe's output.
const LOST_FRAMEWORK = `echo 'dyld[1]: Library not loaded: /private/var/folders/x/T/code_sign_clone/Google Chrome Framework.framework/Versions/158.0.8127.38/Google Chrome Framework' >&2\nkill -ABRT $$`;
function standInChrome(failures, failure = LOST_FRAMEWORK) {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const count = join(dir, 'launches');
  const chrome = join(dir, 'chrome');
  writeFileSync(
    chrome,
    `#!/bin/sh
n=$(cat '${count}' 2>/dev/null || echo 0)
echo $((n + 1)) > '${count}'
if [ "$n" -lt ${failures} ]; then
${failure}
fi
for a; do case "$a" in --print-to-pdf=*) printf '%%PDF-1.4\\n' > "\${a#--print-to-pdf=}" ;; esac; done
echo '<pre id="probe-out">"printed"</pre>'
`,
    { mode: 0o755 },
  );
  return { chrome, launches: () => Number(readFileSync(count, 'utf8')) };
}
// Runs `body` with CHROME_PATH naming a stand-in, and forgets the retries it caused. `body` gets a
// function that lists them, apart from any real one earlier in the run.
async function withChrome(chrome, body) {
  const real = process.env.CHROME_PATH;
  const before = retried.length;
  process.env.CHROME_PATH = chrome;
  try {
    return await body(() => retried.slice(before));
  } finally {
    if (real === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = real;
    retried.length = before;
  }
}

test("a launch that aborts unable to load Chrome's framework runs once more, and the suite names its test (#164)", async (t) => {
  const dir = workspace();
  assert.equal(retrySummary([]), '');

  let fake = standInChrome(1);
  await withChrome(fake.chrome, async (faked) => {
    const r = run(join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fake.launches(), 2);
    assert.deepEqual(faked(), [t.name]);

    fake = standInChrome(1);
    process.env.CHROME_PATH = fake.chrome;
    const async = await runAsync(join(dir, 'sample.md'));
    assert.equal(async.status, 0, async.stderr);
    assert.equal(fake.launches(), 2);

    fake = standInChrome(1);
    process.env.CHROME_PATH = fake.chrome;
    writeFileSync(join(dir, 'page.html'), '<body></body>');
    assert.equal(probeInChrome(join(dir, 'page.html'), dir), 'printed');
    assert.equal(fake.launches(), 2);

    assert.deepEqual(faked(), [t.name, t.name, t.name]);
    assert.equal(
      retrySummary(faked()),
      "\nA Chrome launch aborted during this run, unable to load Chrome's framework. This test ran a launch a second time because of it:\n" +
        `  ${t.name}\n` +
        'One that still failed is likely Chrome, not the change: run it again alone.\n',
    );
  });
});

test('a launch that aborts that way twice fails its test, after two tries (#164)', async () => {
  const dir = workspace();
  const fake = standInChrome(99);
  await withChrome(fake.chrome, (faked) => {
    const r = run(join(dir, 'sample.md'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Chrome quit before printing \(stopped by SIGABRT\)/);
    assert.equal(fake.launches(), 2);
    assert.equal(faked().length, 1);
  });
});

test('a Chrome that quits for another reason is not run again (#164)', async () => {
  const dir = workspace();
  const dyld = LOST_FRAMEWORK.split('\n')[0];
  for (const [what, failure] of [
    ['aborts without the dyld error', "echo 'Check failed' >&2\nkill -ABRT $$"],
    ['exits with the dyld error', `${dyld}\nexit 3`],
    ['is killed with the dyld error', `${dyld}\nkill -KILL $$`],
    ['exits and says nothing', 'exit 1'],
  ]) {
    const fake = standInChrome(99, failure);
    await withChrome(fake.chrome, async (faked) => {
      for (const r of [run(join(dir, 'sample.md')), await runAsync(join(dir, 'sample.md'))]) {
        assert.equal(r.status, 1, what);
        assert.match(r.stderr, /Chrome quit before printing/, what);
      }
      assert.equal(fake.launches(), 2, what);
      assert.deepEqual(faked(), [], what);
    });
  }
});

test('a Chrome that fails to start leaves nothing in the temp folder', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const r = spawnSync(process.execPath, [CLI, '-o', join(tmp, 'out.pdf'), join(FIXTURES, 'sample.md')], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tmp, CHROME_PATH: '/nonexistent/chrome' },
    });
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      `md2pdf: ${join(FIXTURES, 'sample.md')}: Chrome couldn't start: there's no file at CHROME_PATH (ENOENT). ` +
        'Check that it names a Chrome-based browser.\n' +
        '  Chrome: /nonexistent/chrome\n',
    );
    assert.deepEqual(readdirSync(tmp), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('a Chrome that fails says so plainly, names the Chrome it ran and keeps its output below', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const bin = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const convert = (chrome) =>
    spawnSync(process.execPath, [CLI, '-o', join(tmp, 'out.pdf'), join(FIXTURES, 'sample.md')], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tmp, CHROME_PATH: chrome },
    });
  try {
    // Quits early, as a Chrome that is updating itself can.
    const quits = join(bin, 'quits');
    writeFileSync(quits, `#!/bin/sh\necho 'first line from Chrome' >&2\necho 'second line' >&2\nexit 3\n`, { mode: 0o755 });
    let r = convert(quits);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(
      r.stderr,
      `md2pdf: ${join(FIXTURES, 'sample.md')}: Chrome quit before printing (exit 3). It may be updating; try again in a moment.\n` +
        '  If it keeps failing, set CHROME_PATH to a different Chrome-based browser.\n' +
        `  Chrome: ${quits}\n` +
        "  Chrome's output:\n    first line from Chrome\n    second line\n",
    );
    assert.equal(existsSync(join(tmp, 'out.pdf')), false);

    // Stopped by a signal.
    const killed = join(bin, 'killed');
    writeFileSync(killed, '#!/bin/sh\nkill -KILL $$\n', { mode: 0o755 });
    r = convert(killed);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome quit before printing \(stopped by SIGKILL\)\. It may be updating; try again in a moment\.\n/);

    // Exits cleanly without printing, and says nothing.
    const silent = join(bin, 'silent');
    writeFileSync(silent, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    r = convert(silent);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome quit without printing\. It may be updating; try again in a moment\.\n {2}If it keeps failing, set CHROME_PATH/);
    assert.doesNotMatch(r.stderr, /Chrome's output/);

    // Can't be spawned: it's there, but not executable.
    const stuck = join(bin, 'stuck');
    writeFileSync(stuck, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
    r = convert(stuck);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(
      r.stderr,
      `md2pdf: ${join(FIXTURES, 'sample.md')}: Chrome couldn't start: the file at CHROME_PATH can't be run (EACCES). ` +
        `Check that it names a Chrome-based browser.\n  Chrome: ${stuck}\n`,
    );

    // Names a folder, as when CHROME_PATH is the app rather than the program inside it.
    const app = join(bin, 'Google Chrome.app');
    mkdirSync(app);
    r = convert(app);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome couldn't start: CHROME_PATH names a folder \(EACCES\)\. For an app, give the program inside it, such as \/Applications\/Google Chrome\.app\/Contents\/MacOS\/Google Chrome\.\n {2}Chrome: /);

    // Under a file, which spawn() throws for rather than reporting as an 'error' event.
    r = convert(join(stuck, 'chrome'));
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome couldn't start: there's no file at CHROME_PATH \(ENOTDIR\)\. Check that it names a Chrome-based browser\.\n {2}Chrome: /);

    // In a folder md2pdf can't read, so it can't tell whether CHROME_PATH is a folder.
    const locked = join(bin, 'locked');
    mkdirSync(locked, { mode: 0o000 });
    try {
      r = convert(join(locked, 'chrome'));
    } finally {
      chmodSync(locked, 0o755);
    }
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome couldn't start: the file at CHROME_PATH can't be run \(EACCES\)\. Check that it names/);
    assert.deepEqual(readdirSync(tmp), []);
  } finally {
    rmSync(bin, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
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

test('Control + C while Chrome prints stops it and leaves nothing in the temp folder', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const bin = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  // A stand-in Chrome that says it has started, then prints forever. Like headless Chrome after a
  // SIGINT, it ignores SIGINT and SIGTERM.
  const started = join(bin, 'started');
  const chrome = join(bin, 'chrome');
  writeFileSync(
    chrome,
    `#!/bin/sh\ntrap '' INT TERM HUP\necho $$ > '${started}.part' && mv '${started}.part' '${started}'\nexec sleep 60\n`,
    { mode: 0o755 },
  );

  // In its own process group, so the interrupt can reach md2pdf and Chrome together as a terminal's does.
  const cli = spawn(process.execPath, [CLI, '-o', join(tmp, 'out.pdf'), join(FIXTURES, 'sample.md')], {
    env: { ...process.env, TMPDIR: tmp, CHROME_PATH: chrome },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
  });
  let stderr = '';
  cli.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise((done) => cli.on('exit', (code, signal) => done({ code, signal })));
  try {
    for (let i = 0; i < 400 && !existsSync(started); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(started), `the stand-in Chrome started\n${stderr}`);
    const chromePid = Number(readFileSync(started, 'utf8'));
    assert.ok(readdirSync(tmp).some((f) => f.startsWith('md2pdf-chrome-')), 'the profile exists while Chrome runs');

    process.kill(-cli.pid, 'SIGINT');
    const exit = await exited;
    assert.deepEqual(exit, { code: null, signal: 'SIGINT' }, `${JSON.stringify(exit)}\n${stderr}`);
    assert.deepEqual(readdirSync(tmp), []);
    assert.throws(() => process.kill(chromePid, 0), { code: 'ESRCH' }, 'Chrome was stopped');
  } finally {
    try {
      process.kill(-cli.pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
    rmSync(bin, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('rejects an unknown style', () => {
  const r = run('-s', 'bogus', join(FIXTURES, 'sample.md'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown style "bogus"/);
});

test('a name every object inherits is not a style (#103)', () => {
  const dir = workspace();
  for (const name of ['toString', 'constructor', '__proto__']) {
    const r = run('-s', name, join(dir, 'sample.md'));
    assert.equal(r.status, 2, name);
    assert.match(r.stderr, new RegExp(`unknown style "${name}"`));
  }
});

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

test('no style lets a page break between a heading and the rule it draws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    for (const style of STYLE_NAMES) {
      writeFileSync(join(dir, 'h.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body><article class="markdown-body"><p>x</p><h1>A</h1><h2>B</h2><h3>C</h3><h4>D</h4><h5>E</h5><h6>F</h6></article>
<script>
  window.probeOut = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => ({
    tag: h.tagName,
    block: ['::before', '::after'].some((p) => getComputedStyle(h, p).content !== 'none' && getComputedStyle(h, p).display === 'block'),
    breakInside: getComputedStyle(h).breakInside,
  }));
</script></body></html>`);
      for (const { tag, block, breakInside } of probeInChrome(join(dir, 'h.html'), dir)) {
        if (block) assert.equal(breakInside, 'avoid', `${style} ${tag}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no style lets a page break between the footnotes line and the first footnote', () => {
  // Styles that draw the line as the section's top border need nothing: Chrome moves a border with
  // the first line under it. A line drawn by ::before is a block of its own.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const notes = createRenderer({ hljs }).render('Text.[^1]\n\n[^1]: The note.');
    for (const style of STYLE_NAMES) {
      writeFileSync(join(dir, 'fn.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body><article class="markdown-body">${notes}</article>
<script>
  const s = getComputedStyle(document.querySelector('.footnotes'), '::before');
  window.probeOut = { block: s.content !== 'none' && s.display === 'block', breakAfter: s.breakAfter };
</script></body></html>`);
      const { block, breakAfter } = probeInChrome(join(dir, 'fn.html'), dir);
      if (block) assert.equal(breakAfter, 'avoid', style);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a page-break div starts a new page in every style, at Letter and A4, and one that ends a Newspaper document adds no blank page (#168)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const div = '<div class="page-break"></div>';
    // Text follows the first break and a heading the second: Newspaper runs a heading across its columns.
    const parts = `# Title\n\nFirst part.\n\n${div}\n\nSecond part.\n\n${div}\n\n## Third part\n\nIts text.\n`;
    writeFileSync(join(dir, 'parts.md'), parts);
    writeFileSync(join(dir, 'ends.md'), `${parts}\n${div}\n`);
    const pages = (style, size, name) => {
      const r = run('-s', style, '-p', size, '-o', join(dir, 'out.pdf'), join(dir, name));
      assert.equal(r.status, 0, r.stderr);
      return pageCount(join(dir, 'out.pdf'));
    };
    for (const style of STYLE_NAMES) {
      for (const size of ['Letter', 'A4']) assert.equal(pages(style, size, 'parts.md'), 3, `${style} at ${size}`);
    }
    assert.equal(pages('newspaper', 'Letter', 'ends.md'), 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no style hyphenates inside a link, code or a table, and a long address or command still breaks at the margin (#149, #154)', () => {
  // A hyphen printed inside an address or a command gets typed by whoever copies it from the paper.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const long = 'secretary@marrowbayrowingclubandsocietyofancientmariners.lighthousekeepers.example.org';
    const command = 'fitTablesToTheirOwnContainingBoxWithoutShrinkingTheTextOrTheColumnsAtAll';
    const doc = createRenderer({ hljs }).render(`# A heading with [a link](https://example.org) and \`code\`

A paragraph with [a link with *emphasis* and \`code\`](https://example.org) and <secretary@marrowbayrowingclub.example.org>, \`code\` and <kbd>Control</kbd>.

- An item with https://www.marrowbayrowingclub.example.org/membership and \`code\` in it.

- An item with a code block and a table.

  \`\`\`
  npm run demo
  \`\`\`

  | Cell | Cell |
  | - | - |
  | Unquestionably | \`code\` |

> A quote with [a link](https://example.org) and \`code\`.

| Cell |
| - |
| [a link](https://example.org) and \`code\` |

> [!NOTE]
> A callout with [a link](https://example.org) and \`code\`.

Text with a note.[^1]

[^1]: A note with [a link](https://example.org) and \`code\`.

Write to <${long}> today.

Run \`${command}\` today.
`);
    for (const style of STYLE_NAMES) {
      writeFileSync(join(dir, 'unhyphenated.html'), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body><article class="markdown-body">${doc}</article>
<script>
  const links = [...document.querySelectorAll('.markdown-body a:not(.header-anchor):not(.footnote-backref)')];
  const code = [...document.querySelectorAll('.markdown-body :is(code, kbd)')];
  const cells = [...document.querySelectorAll('.markdown-body :is(td, th)')];
  const hyphenated = [...links, ...code, ...cells].flatMap((el) => [el, ...el.querySelectorAll('*')])
    .filter((el) => getComputedStyle(el).hyphens === 'auto')
    .map((el) => el.tagName.toLowerCase() + ' in "' + el.closest('p, li, td, th, pre, h1, h2, h3, h4, h5, h6').textContent.trim().slice(0, 30) + '"');
  const margin = (el) => {
    const p = el.closest('p');
    p.style.width = '240px';
    const rects = [...el.getClientRects()];
    return { lines: rects.length, overrun: Math.max(...rects.map((r) => r.right)) - p.getBoundingClientRect().right };
  };
  window.probeOut = {
    links: links.length,
    code: code.length,
    inList: cells.filter((cell) => cell.closest('li')).length,
    hyphenated,
    address: margin(document.querySelector('a[href="mailto:${long}"]')),
    command: margin([...document.querySelectorAll('code')].find((el) => el.textContent === '${command}')),
  };
</script></body></html>`);
      const out = probeInChrome(join(dir, 'unhyphenated.html'), dir);
      assert.equal(out.links, 10, `${style}: links found`);
      assert.equal(out.code, 12, `${style}: code and keys found`);
      assert.equal(out.inList, 4, `${style}: cells of the table in a list found`);
      assert.deepEqual(out.hyphenated, [], `${style} hyphenates inside a link, code or a table`);
      for (const what of ['address', 'command']) {
        assert.ok(out[what].overrun <= 0.5, `${style}: the long ${what} runs ${out[what].overrun.toFixed(1)}px past the margin`);
        assert.ok(out[what].lines > 1, `${style}: the long ${what} didn't need to break, so the margin went untested`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a long address breaks anywhere only in justified text, where it starts on the line it falls on (#150)', () => {
  // Unhyphenated (#149), an address that drops whole to the next line leaves wide gaps in a justified line.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const at = (place) => `https://www.stmarksparish.example.org/${place}`;
  const address = at('spring-rummage-sale-tickets');
  try {
    const doc = createRenderer({ hljs }).render(`# Parish News

Dateline with ${at('dateline')}

## A headline with ${at('headline')}

*A deck with ${at('deck')}*

${at('first')} opens a story, on its first line.

Bring your tickets to the hall before the doors open, as sales close at noon. Buy them at ${address} or see [page two](#two), [page three](#three) and [the notices](#notices) for the times.

- An item with ${at('item')} in it.
  - A nested item with ${at('nested')} in it.

1. A loose item with ${at('loose')} in it.

2. Another loose item.

> A pull quote with ${at('pull-quote')} in it.

> A letter with ${at('letter')} in it.
>
> - A list in a letter with ${at('letter-list')} in it.

> [!NOTE]
> A callout with ${at('callout')} in it.

#### A heading with ${at('heading')}

Text with a note.[^1]

[^1]: A note with ${at('note')} in it.
`);
    for (const style of STYLE_NAMES) {
      writeFileSync(join(dir, 'addresses.html'), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body><article class="markdown-body">${doc}</article>
<script>
  window.probeOut = () => {
    const out = { problems: [], justified: 0, widths: 0, sameLine: 0 };
    const addresses = [...document.querySelectorAll('a.markdown-address')];
    if (addresses.length !== 14) out.problems.push(addresses.length + ' addresses marked');
    for (const a of addresses) {
      const block = a.closest('p, li, h1, h2, h3, h4, h5, h6');
      const justified = getComputedStyle(block).textAlign === 'justify';
      const breaks = getComputedStyle(a).wordBreak === 'break-all';
      if (justified !== breaks) out.problems.push(a.href.split('/').pop() + (breaks ? ' breaks anywhere in text aligned ' + getComputedStyle(block).textAlign : " doesn't break in justified text"));
      if (justified) out.justified++;
    }
    const link = document.querySelector('a[href="${address}"]');
    const p = link.closest('p');
    // An address prints alike on a story's first line, which Newspaper sets in small capitals, as elsewhere.
    const startWidth = (a) => {
      const range = document.createRange();
      range.setStart(a.firstChild, 0);
      range.setEnd(a.firstChild, 15);
      return [...range.getClientRects()].reduce((sum, r) => sum + r.width, 0);
    };
    const opening = startWidth(document.querySelector('a[href$="/first"]'));
    const elsewhere = startWidth(link);
    if (Math.abs(opening - elsewhere) > 0.5) out.problems.push('the address on a first line is ' + opening.toFixed(1) + 'px wide at its start, elsewhere ' + elsewhere.toFixed(1) + 'px');
    if (getComputedStyle(p).textAlign !== 'justify') return out;
    // Each character of el's text with its box.
    const chars = (el) => {
      const list = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node; (node = walker.nextNode());) {
        for (let i = 0; i < node.data.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getClientRects()[0];
          if (rect) list.push({ ch: node.data[i], top: rect.top, right: rect.right });
        }
      }
      return list;
    };
    const lines = (list) => list.slice(1).reduce((acc, c, i) => {
      if (c.top > list[i].top + 1) acc.push([]);
      acc.at(-1).push(c);
      return acc;
    }, [[list[0]]]);
    const measure = (text) => {
      const span = document.createElement('span');
      span.style.whiteSpace = 'pre';
      span.textContent = text;
      p.append(span);
      const width = span.getBoundingClientRect().width;
      span.remove();
      return width;
    };
    const space = measure('x x') - measure('xx');
    const before = link.previousSibling;
    const first = document.createRange();
    first.setStart(link.firstChild, 0);
    first.setEnd(link.firstChild, 1);
    for (let width = 180; width <= 560; width += 4) {
      p.style.width = width + 'px';
      out.widths++;
      const right = p.getBoundingClientRect().right;
      const range = document.createRange();
      range.setStart(before, before.data.length - 3);
      range.setEnd(before, before.data.length - 1);
      const word = range.getBoundingClientRect();
      const pieces = lines(chars(link));
      if (pieces[0][0].top <= word.top + 1) out.sameLine++;
      // It may start on the next line only when not even its first character would fit after "at".
      else if (word.right + space + first.getBoundingClientRect().width <= right - 0.5) out.problems.push(width + 'px: the address drops to the next line with room for its start');
      if (Math.max(...pieces.flat().map((c) => c.right)) > right + 0.5) out.problems.push(width + 'px: the address runs past the margin');
      // A link with words for text breaks only between them.
      for (const words of p.querySelectorAll('a:not(.markdown-address)')) {
        const list = chars(words);
        list.forEach((c, i) => {
          if (i && c.top > list[i - 1].top + 1 && list[i - 1].ch !== ' ' && c.ch !== ' ') out.problems.push(width + 'px: "' + words.textContent + '" breaks mid-word');
        });
      }
    }
    return out;
  };
</script></body></html>`);
      const out = probeInChrome(join(dir, 'addresses.html'), dir, { afterLoad: true });
      assert.deepEqual(out.problems, [], style);
      if (['classic', 'academic', 'gothic', 'sandwake', 'newspaper', 'fiendish'].includes(style)) {
        assert.ok(out.justified >= 3, `${style}: only ${out.justified} addresses in justified text`);
        // Most widths leave room after "at" for the address's start, so it starts there.
        assert.ok(out.sameLine > out.widths / 2, `${style}: the address started on the line it falls on at only ${out.sameLine} of ${out.widths} widths`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Newspaper prints a long address in the case it was typed in its lines of capitals (#163)", () => {
  // A path in capitals can lead to another page, or to none.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const at = (place) => `https://www.stmarksparish.example.org/Notices/${place}`;
  try {
    const doc = createRenderer({ hljs }).render(`# Parish News

A dateline with [page two](#dateline-words) and ${at('dateline')}

## A headline with [page three](#headline-words) and ${at('headline')}

A story.

### A section head with [the notices](#section-words) and ${at('section')}

#### A smaller head with [the rota](#smaller-words) and ${at('smaller')}

> The hall was full by nine.
> — The Treasurer, [by letter](#line-words), ${at('line')}

> The hall was full by ten.
>
> — The Verger, [by post](#paragraph-words), ${at('paragraph')}

> [!NOTE] A callout with [the hours](#callout-words) and ${at('callout')}
> Its text.
`);
    writeFileSync(join(dir, 'capitals.html'), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>${screenCss('newspaper')}</style></head>
<body><article class="markdown-body">${doc}</article>
<script>
  window.probeOut = [...document.querySelectorAll('.markdown-body a:not(.header-anchor)')].map((a) => {
    const own = getComputedStyle(a);
    return {
      place: a.getAttribute('href').split(/[/#]/).pop(),
      address: a.classList.contains('markdown-address'),
      around: getComputedStyle(a.parentElement).textTransform,
      transform: own.textTransform,
      caps: own.fontVariantCaps,
      spacing: own.letterSpacing,
    };
  });
</script></body></html>`);
    const links = probeInChrome(join(dir, 'capitals.html'), dir);
    const places = ['dateline', 'headline', 'section', 'smaller', 'line', 'paragraph', 'callout'];
    assert.deepEqual(links.map((l) => l.place), places.flatMap((place) => [`${place}-words`, place]));
    for (const link of links) {
      assert.equal(link.address, !link.place.endsWith('-words'), link.place);
      assert.equal(link.around, 'uppercase', `${link.place}: the text around it`);
      if (link.address) assert.deepEqual([link.transform, link.caps, link.spacing], ['none', 'normal', 'normal'], link.place);
      else assert.equal(link.transform, 'uppercase', link.place);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no style lets a footnote mark start a line', () => {
  // Browsers may break a line between punctuation and the "[" that follows it.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const n = Array.from({ length: 12 }, (_, i) => i + 1);
    const notes = createRenderer({ hljs }).render(`${n.map((i) => `Sentence ${i}.[^${i}]`).join(' ')}\n\n${n.map((i) => `[^${i}]: Note.`).join('\n')}`);
    for (const style of STYLE_NAMES) {
      writeFileSync(join(dir, 'marks.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss(style)}</style></head>
<body><article class="markdown-body">${notes}</article>
<script>
  const p = document.querySelector('.markdown-body p');
  const started = [];
  for (let width = 150; width <= 650; width++) {
    p.style.width = width + 'px';
    for (const mark of p.querySelectorAll('.footnote-ref')) {
      // A mark that starts a line sits left of the character before it.
      const before = document.createRange();
      before.setStart(mark.previousSibling, mark.previousSibling.length - 1);
      before.setEnd(mark.previousSibling, mark.previousSibling.length);
      if (mark.getBoundingClientRect().left < before.getBoundingClientRect().left) started.push(width + 'px ' + mark.textContent);
    }
  }
  window.probeOut = started.slice(0, 5);
</script></body></html>`);
      assert.deepEqual(probeInChrome(join(dir, 'marks.html'), dir), [], style);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every style trims the space below the last block of a printed document', () => {
  // Safari prints a blank last page when that space runs past the end of a page. Only Safari trims it:
  // Chrome's margin-trim also drops the space above a block that a page break moves.
  const rule = /\n@supports \(font: -apple-system-body\) \{\s*\.markdown-body \{\s*margin-trim: block-end;\s*\}\s*\}/;
  for (const style of STYLE_NAMES) assert.match(readFileSync(join(ROOT, 'styles', 'print', `${style}.css`), 'utf8'), rule, style);
});

// A closed section with a paragraph and a closed section in it, one whose body is bare text, a paragraph,
// and a list item that ends with a section, before another item. Then boxes that end with a section, each
// beside the same box ending in what the section holds: a quote, a callout, a nested section in a quote, a
// list in a callout whose last item is a section, a callout that ends with a section ending in code, and one
// that ends three sections deep. Then sections in table cells, beside plain cells. Last, sections before a
// paragraph, each beside the same thing outside a section: one that ends a <div>, one that ends in a code
// block, both together, a section ending in a table that ends another section, and lists whose last item
// ends with a section ending in code: on their own, in a <div> and in a section. Then a callout with an
// ordered list whose items end with a section, beside the same list in plain text, and a nested list whose
// last item ends with a section, before the next outer item, beside the same in plain text.
const DETAILS_DOC = `<details><summary>Show the proof</summary>

The hidden paragraph.

<details><summary>A lemma</summary>

The nested paragraph.

</details>

</details>

<details><summary>Answer</summary>
Forty-two
</details>

The paragraph after.

- <details><summary>Why</summary>
  The reason.
  </details>
- The next item.

> A quote that ends with a section:
>
> <details><summary>Hint</summary>
>
> The hint.
>
> </details>

> A quote that ends with a paragraph:
>
> The last paragraph.

> [!NOTE]
> A callout that ends with a section:
>
> <details><summary>Hint</summary>
>
> The hint.
>
> </details>

> [!NOTE]
> A callout that ends with a paragraph.

> A quote that ends with a nested section:
>
> <details><summary>Outer</summary>
>
> <details><summary>Inner</summary>
>
> The inner paragraph.
>
> </details>
>
> </details>

> A quote that ends with a paragraph:
>
> The last paragraph.

> [!NOTE]
> - An item.
> - <details><summary>Last</summary>
>   The last reason.
>   </details>

> [!NOTE]
> - An item.
> - The last item.

> [!NOTE]
> A callout that ends with a section:
>
> <details><summary>Code</summary>
>
> \`\`\`js
> const v = 5;
> \`\`\`
>
> </details>

> [!NOTE]
> A callout that ends with code:
>
> \`\`\`js
> const u = 6;
> \`\`\`

> [!NOTE]
> A callout that ends three sections deep:
>
> <details><summary>One</summary>
>
> <details><summary>Two</summary>
>
> <details><summary>Three</summary>
>
> \`\`\`js
> const t = 7;
> \`\`\`
>
> </details>
>
> </details>
>
> </details>

> [!NOTE]
> A callout that ends with code:
>
> \`\`\`js
> const s = 8;
> \`\`\`

| <details><summary>Head</summary>Hidden head</details> | x |
|--|--|
| <details><summary>More</summary>Hidden</details> | y |

| Plain head | x |
|--|--|
| Plain cell | y |

<div>

<details><summary>Wrapped</summary>

The wrapped paragraph.

</details>

</div>

After the wrapped section.

<div>

The wrapped plain paragraph.

</div>

After the wrapped paragraph.

<details><summary>Code</summary>

\`\`\`js
const x = 1;
\`\`\`

</details>

After the section with code.

\`\`\`js
const y = 2;
\`\`\`

After the code.

<div>

<details><summary>Wrapped code</summary>

\`\`\`js
const z = 3;
\`\`\`

</details>

</div>

After the wrapped code section.

<div>

\`\`\`js
const w = 4;
\`\`\`

</div>

After the wrapped code.

<details><summary>Outer</summary>

<details><summary>Table</summary>

| a | b |
|--|--|
| 1 | 2 |

</details>

</details>

After the nested table section.

| a | b |
|--|--|
| 1 | 2 |

After the table.

- An item.
- <details><summary>Last code</summary>

  \`\`\`js
  const r = 9;
  \`\`\`

  </details>

After the list ending in a section with code.

- An item.

- \`\`\`js
  const q = 10;
  \`\`\`

After the list ending in code.

<div>

- An item.

- <details><summary>Wrapped list code</summary>

  \`\`\`js
  const p = 11;
  \`\`\`

  </details>

</div>

After the wrapped list with a section.

<div>

- An item.

- \`\`\`js
  const o = 12;
  \`\`\`

</div>

After the wrapped list with code.

<details><summary>Steps</summary>

- An item.

- <details><summary>Step code</summary>

  \`\`\`js
  const n = 13;
  \`\`\`

  </details>

</details>

After the steps with a section.

<details><summary>Steps</summary>

- An item.

- \`\`\`js
  const m = 14;
  \`\`\`

</details>

After the steps with code.

> [!NOTE]
> 1. <details><summary>First</summary>
>    The first reason.
>    </details>
> 2. <details><summary>Last</summary>
>    The last reason.
>    </details>

> [!NOTE]
> 1. The first item.
> 2. The last item.

- Outer one.
  - Inner.
  - <details><summary>Deep</summary>
    The deep reason.
    </details>
- After the nested section.

Between the lists.

- Outer two.
  - Inner.
  - The deep text.
- After the nested text.
`;

// Defines detailsSpacing(), which measures DETAILS_DOC's sections against the same thing without a section:
// the space inside each box below its last line, and the space before each paragraph after a section or the
// next item after a nested list.
const DETAILS_SPACING = `
  // Where the last line of text in an element ends.
  const lastLine = (element) => {
    const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, (t) => t.data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP);
    let last;
    while (walk.nextNode()) last = walk.currentNode;
    const text = document.createRange();
    text.selectNodeContents(last);
    return text.getBoundingClientRect().bottom;
  };
  // Each pair is an id, what it measures, and the space with a section and without.
  const detailsSpacing = () => {
    const below = (box) => {
      const style = getComputedStyle(box);
      return box.getBoundingClientRect().bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom) - lastLine(box);
    };
    const after = (text) => {
      const p = [...document.querySelectorAll('.markdown-body > p')].find((p) => p.textContent === text);
      return p.getBoundingClientRect().top - lastLine(p.previousElementSibling);
    };
    const beforeItem = (text) => {
      const li = [...document.querySelectorAll('.markdown-body > ul > li')].find((li) => li.textContent.trim() === text);
      return li.getBoundingClientRect().top - lastLine(li.previousElementSibling);
    };
    const boxes = [...document.querySelectorAll('.markdown-body > :is(blockquote, .markdown-alert)')];
    const names = [['quoteBox', 'a quote'], ['calloutBox', 'a callout'], ['nestedBox', 'a quote ending in nested sections'],
      ['listBox', 'a callout ending in a list'], ['codeCalloutBox', 'a callout ending in code'],
      ['deepCalloutBox', 'a callout ending three sections deep'], ['orderedBox', 'a callout ending in an ordered list']];
    const [cells, plain] = document.querySelectorAll('.markdown-body > table');
    return {
      count: boxes.length,
      pairs: [
        ...names.map(([id, what], i) => [id, 'inside ' + what, below(boxes[2 * i]), below(boxes[2 * i + 1])]),
        ['headerCell', 'inside a header cell', below(cells.querySelector('th')), below(plain.querySelector('th'))],
        ['cell', 'inside a cell', below(cells.querySelector('td')), below(plain.querySelector('td'))],
        ['afterDiv', 'after a <div>', after('After the wrapped section.'), after('After the wrapped paragraph.')],
        ['afterCode', 'after a code block', after('After the section with code.'), after('After the code.')],
        ['afterDivCode', 'after a code block in a <div>', after('After the wrapped code section.'), after('After the wrapped code.')],
        ['afterSectionTable', 'after a table in a section', after('After the nested table section.'), after('After the table.')],
        ['afterListCode', 'after a list ending in code', after('After the list ending in a section with code.'), after('After the list ending in code.')],
        ['afterDivListCode', 'after a list in a <div> ending in code', after('After the wrapped list with a section.'), after('After the wrapped list with code.')],
        ['afterSectionListCode', 'after a list in a section ending in code', after('After the steps with a section.'), after('After the steps with code.')],
        ['nestedItem', 'before the item after a nested list', beforeItem('After the nested section.'), beforeItem('After the nested text.')],
      ],
    };
  };`;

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

test('worksheet style prints with its bundled fonts', () => {
  // One page, so it has no page number, which is set in Fredoka too.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Title\n\nPlain, **bold** and *italic* text.\n');
    const r = run('-s', 'worksheet', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(pageCount(join(dir, 'one.pdf')), 1);
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['Andika', 'Andika-Bold', 'Andika-Italic', 'FredokaLight-SemiBold']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gothic style prints with its bundled fonts', () => {
  // One page, so it has no page number, which is set in IM Fell too.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Title\n\nPlain, **bold** and *italic* text.\n');
    const r = run('-s', 'gothic', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(pageCount(join(dir, 'one.pdf')), 1);
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['GrenzeGotisch-SemiBold', 'IM_FELL_English_Roman', 'IM_FELL_English_Italic']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Classic and Modern ask for Mac fonts first. A face of the same name covering only a private-use character
// shadows the Mac's own, as if the computer lacked it.
for (const [style, macFont, prefix] of [
  ['classic', 'Iowan Old Style', 'Literata'],
  ['modern', 'Avenir Next', 'NunitoSans12ptExtraLight12pt'],
]) {
  const faces = ['Regular', 'Bold', 'Italic', 'BoldItalic'].map((face) => `${prefix}-${face}`);
  const hideMacFont = (extra = '') => stylesheetWithFonts(`${[400, 700].flatMap((weight) => ['normal', 'italic'].map((fontStyle) =>
    `@font-face { font-family: "${macFont}"; font-weight: ${weight}; font-style: ${fontStyle}; unicode-range: U+E000;
  src: url("fonts/comic-neue/comic-neue-latin-400-normal.woff2") format("woff2"); }`)).join('\n')}\n${extra}`);

  test(`${style} style falls back to its bundled font without ${macFont} (#38)`, () => {
    const dir = workspace();
    // Modern's h2 is 600, which its bold serves; the Polish needs the latin-ext files.
    writeFileSync(join(dir, 'one.md'), '# Title\n\n## Section\n\nPlain, **bold**, *italic* and ***both***: zażółć gęślą jaźń.\n');
    const r = run('-s', style, '--css', hideMacFont(), join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.deepEqual(pdfFonts(join(dir, 'one.pdf')).sort(), [...faces].sort());
  });

  test(`${style} style's bundled font sets about as wide as ${macFont} (#38)`, () => {
    const dir = workspace();
    writeFileSync(join(dir, 'one.md'), 'Text.\n');
    const width = (css) => {
      const r = run('-s', style, '--html', ...(css ? ['--css', css] : []), join(dir, 'one.md'));
      assert.equal(r.status, 0, r.stderr);
      const html = join(dir, 'one.html');
      writeFileSync(html, readFileSync(html, 'utf8').replace('</body>', `<script>
        window.probeOut = () => {
          const span = document.createElement('span');
          span.textContent = 'Sphinx of black quartz, judge my vow; the five boxing wizards jump quickly.';
          // A wrapped line would measure the column, whatever the font.
          span.style.whiteSpace = 'nowrap';
          document.querySelector('.markdown-body p').append(span);
          return span.getBoundingClientRect().width;
        };
      </script></body>`));
      return probeInChrome(html, dir, { afterLoad: true });
    };
    const ratio = width(hideMacFont()) / width();
    assert.ok(Math.abs(ratio - 1) < 0.03, `${prefix} sets ${ratio.toFixed(3)} times as wide as ${macFont}`);
  });

  test(`${style} style's page numbers fall back to its bundled font without ${macFont} (#38)`, () => {
    const dir = workspace();
    // The text in another font, so the bundled one can only come from the page numbers on page 2 on.
    writeFileSync(join(dir, 'two.md'), 'Text.\n\n'.repeat(80));
    const r = run('-s', style, '--css', hideMacFont('.markdown-body { --md2pdf-font: "Times New Roman"; }'), join(dir, 'two.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.ok(pageCount(join(dir, 'two.pdf')) >= 2);
    const fonts = pdfFonts(join(dir, 'two.pdf'));
    assert.ok(fonts.includes(faces[0]), `${faces[0]} not in ${fonts}`);
  });
}

test('gothic style sets a drop cap only under a leading title, and a short paragraph holds it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    const doc = (body) => `<article class="markdown-body" style="width: 500px">${md.render(body)}</article>`;
    writeFileSync(join(dir, 'cap.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('gothic')}</style></head>
<body>${doc('# Title\n\nShort.\n\nThe next paragraph starts at the margin.')}${doc('No title.')}${doc('Text.\n\n# Later title\n\nUnder a later title.')}${doc('# Title\n\n`code` starts this one.')}${doc('# Title\n\n[`createRenderer`](https://example.com) builds it.')}${doc('# Title\n\n**`code`** first.')}${doc('# Title\n\n<kbd>Ctrl</kbd> + C copies.')}
<script>
  const [titled, untitled, later, coded, linked, bolded, keyed] = document.querySelectorAll('.markdown-body');
  const font = (p) => getComputedStyle(p, '::first-letter').fontFamily;
  const next = titled.querySelectorAll('p')[1];
  const range = document.createRange();
  range.selectNodeContents(next.firstChild);
  window.probeOut = {
    indent: range.getClientRects()[0].left - titled.getBoundingClientRect().left,
    titled: font(titled.querySelector('p')),
    untitled: font(untitled.querySelector('p')),
    later: font(later.querySelectorAll('p')[1]),
    coded: font(coded.querySelector('p')),
    linked: font(linked.querySelector('p')),
    bolded: font(bolded.querySelector('p')),
    keyed: font(keyed.querySelector('p')),
  };
</script></body></html>`);
    const cap = probeInChrome(join(dir, 'cap.html'), dir);
    assert.match(cap.titled, /Grenze Gotisch/);
    for (const start of ['coded', 'linked', 'bolded', 'keyed']) assert.doesNotMatch(cap[start], /Grenze Gotisch/, `a paragraph starting with ${start} code has a drop cap`);
    assert.doesNotMatch(cap.untitled, /Grenze Gotisch/);
    assert.doesNotMatch(cap.later, /Grenze Gotisch/);
    assert.ok(Math.abs(cap.indent) < 1, `the paragraph after a short first one starts ${cap.indent}px from the margin`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gothic style sets bold in a color of its own at the weight around it, never a faked bold', () => {
  // IM Fell has no bold; Safari fakes one by drawing the letters three times, tripling the PDF's text.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    writeFileSync(join(dir, 'bold.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('gothic')}</style></head>
<body><article class="markdown-body">${md.render([
      'Its **own** counsel, <b>kept</b>, [the **door**](https://example.com).',
      '# A **bold** title', '## A **bold** section', '### A **bold** subsection', '#### A **bold** aside',
      '| **Name** |\n|---|\n| x |',
      '> [!note] Is it **done**?\n> Not yet.',
    ].join('\n\n'))}</article>
<script>
  const look = (sel) => { const s = getComputedStyle(document.querySelector(sel)); return { weight: s.fontWeight, color: s.color }; };
  window.probeOut = Object.fromEntries(Object.entries({
    strong: 'p > strong', b: 'p > b', link: 'a strong', h1: 'h1 strong', h2: 'h2 strong', h3: 'h3 strong', h4: 'h4 strong', th: 'th strong',
    title: '.markdown-alert-title strong',
  }).map(([what, sel]) => [what, look(sel)]));
</script></body></html>`);
    const bold = probeInChrome(join(dir, 'bold.html'), dir);
    const [oxblood, ink] = ['rgb(122, 31, 31)', 'rgb(28, 25, 22)'];
    assert.deepEqual(bold.strong, { weight: '400', color: oxblood });
    assert.deepEqual(bold.b, { weight: '400', color: oxblood });
    assert.deepEqual(bold.h3, { weight: '600', color: oxblood });
    // Inside text that's already oxblood or a callout's color, bold is set in the body text's color.
    for (const what of ['h1', 'h2']) assert.deepEqual(bold[what], { weight: '600', color: ink }, what);
    for (const what of ['h4', 'link', 'th', 'title']) assert.deepEqual(bold[what], { weight: '400', color: ink }, what);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sandwake style prints with its bundled fonts', () => {
  // One page, so it has no running header or folio, which are set in Space Mono too.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Title\n\nPlain, **bold**, *italic* and `code` text.\n\n## Section\n');
    const r = run('-s', 'sandwake', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(pageCount(join(dir, 'one.pdf')), 1);
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['Michroma-Regular', 'Spectral-Regular', 'Spectral-SemiBold', 'Spectral-Italic', 'SpaceMono-Regular', 'SpaceMono-Bold']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sandwake style numbers only the document's own titles as books", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = createRenderer({ hljs }).render('# Title\n\n## One\n\n> # Quoted\n\n> [!note]\n> # In a callout\n\n# Book two\n');
    writeFileSync(join(dir, 'books.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('sandwake')}</style></head>
<body><article class="markdown-body">${html}</article>
<script>
  window.probeOut = [...document.querySelectorAll('h1')].map((h) => ({
    text: h.textContent.trim(),
    counts: getComputedStyle(h).counterIncrement,
    sets: getComputedStyle(h).counterSet,
    label: getComputedStyle(h, '::before').content,
  }));
</script></body></html>`);
    const [title, quoted, callout, two] = probeInChrome(join(dir, 'books.html'), dir);
    assert.match(title.counts, /md2pdf-book/);
    assert.match(title.sets, /md2pdf-section 0/);
    assert.equal(title.label, 'none', 'the first title has no book label');
    for (const nested of [quoted, callout]) {
      assert.equal(nested.counts, 'none', `${nested.text} counts as a book`);
      assert.equal(nested.sets, 'none', `${nested.text} restarts the sections`);
      assert.equal(nested.label, 'none', `${nested.text} has a book label`);
    }
    assert.match(two.counts, /md2pdf-book/);
    assert.notEqual(two.label, 'none');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sandwake style sets a drop cap only under a leading title, and a short paragraph holds it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    const doc = (body) => `<article class="markdown-body" style="width: 500px">${md.render(body)}</article>`;
    writeFileSync(join(dir, 'cap.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('sandwake')}</style></head>
<body>${doc('# Title\n\nShort.\n\nThe next paragraph starts at the margin.')}${doc('No title.')}${doc('Text.\n\n# Later title\n\nUnder a later title.')}${doc('# Title\n\n`code` starts this one.')}${doc('# Title\n\n[`createRenderer`](https://example.com) builds it.')}${doc('# Title\n\n**`code`** first.')}${doc('# Title\n\n<kbd>Ctrl</kbd> + C copies.')}
<script>
  const [titled, untitled, later, coded, linked, bolded, keyed] = document.querySelectorAll('.markdown-body');
  const font = (p) => getComputedStyle(p, '::first-letter').fontFamily;
  const next = titled.querySelectorAll('p')[1];
  const range = document.createRange();
  range.selectNodeContents(next.firstChild);
  window.probeOut = {
    indent: range.getClientRects()[0].left - titled.getBoundingClientRect().left,
    titled: font(titled.querySelector('p')),
    untitled: font(untitled.querySelector('p')),
    later: font(later.querySelectorAll('p')[1]),
    coded: font(coded.querySelector('p')),
    linked: font(linked.querySelector('p')),
    bolded: font(bolded.querySelector('p')),
    keyed: font(keyed.querySelector('p')),
  };
</script></body></html>`);
    const cap = probeInChrome(join(dir, 'cap.html'), dir);
    assert.match(cap.titled, /Michroma/);
    for (const start of ['coded', 'linked', 'bolded', 'keyed']) assert.doesNotMatch(cap[start], /Michroma/, `a paragraph starting with ${start} code has a drop cap`);
    assert.doesNotMatch(cap.untitled, /Michroma/);
    assert.doesNotMatch(cap.later, /Michroma/);
    assert.ok(Math.abs(cap.indent) < 1, `the paragraph after a short first one starts ${cap.indent}px from the margin`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('elvish style prints with its bundled fonts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Title\n\nPlain, **bold**, *italic* and ***both*** text.\n\n## Section\n');
    const r = run('-s', 'elvish', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['CormorantUnicase-SemiBold', 'CormorantGaramondLight-Medium', 'CormorantGaramondLight-MediumItalic', 'CormorantGaramondLight-Bold', 'CormorantGaramondLight-BoldItalic']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("elvish style sets a drop cap under the document's own # headings, and a short paragraph holds it", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    const doc = (body) => `<article class="markdown-body" style="width: 500px">${md.render(body)}</article>`;
    writeFileSync(join(dir, 'cap.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('elvish')}</style></head>
<body>${doc('# Title\n\nShort.\n\nThe next paragraph starts at the margin.')}${doc('No title.')}${doc('Text.\n\n# Later title\n\nUnder a later title.')}${doc('> # Quoted\n>\n> Under a quoted title.')}${doc('# Title\n\n[A link](https://example.com) starts this one.')}${doc('# Title\n\n`code` starts this one.')}${doc('# Title\n\n[`createRenderer`](https://example.com) builds it.')}${doc('# Title\n\n**`code`** first.')}${doc('# Title\n\n<kbd>Ctrl</kbd> + C copies.')}
<script>
  const [titled, untitled, later, quoted, linkfirst, coded, linked, bolded, keyed] = document.querySelectorAll('.markdown-body');
  const font = (p) => getComputedStyle(p, '::first-letter').fontFamily;
  const next = titled.querySelectorAll('p')[1];
  const range = document.createRange();
  range.selectNodeContents(next.firstChild);
  window.probeOut = {
    indent: range.getClientRects()[0].left - titled.getBoundingClientRect().left,
    titled: font(titled.querySelector('p')),
    untitled: font(untitled.querySelector('p')),
    later: font(later.querySelectorAll('p')[1]),
    quoted: font(quoted.querySelector('p')),
    linkfirst: font(linkfirst.querySelector('p')),
    coded: font(coded.querySelector('p')),
    linked: font(linked.querySelector('p')),
    bolded: font(bolded.querySelector('p')),
    keyed: font(keyed.querySelector('p')),
  };
</script></body></html>`);
    const cap = probeInChrome(join(dir, 'cap.html'), dir);
    assert.match(cap.titled, /Cormorant Unicase/);
    assert.match(cap.later, /Cormorant Unicase/);
    for (const start of ['coded', 'linked', 'bolded', 'keyed']) assert.doesNotMatch(cap[start], /Cormorant Unicase/, `a paragraph starting with ${start} code has a drop cap`);
    assert.doesNotMatch(cap.linkfirst, /Cormorant Unicase/, 'a paragraph starting with a link has a drop cap, with the underline under it');
    assert.doesNotMatch(cap.untitled, /Cormorant Unicase/);
    assert.doesNotMatch(cap.quoted, /Cormorant Unicase/, 'a paragraph under a # heading in a quote has a drop cap');
    assert.ok(Math.abs(cap.indent) < 1, `the paragraph after a short first one starts ${cap.indent}px from the margin`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cyberpunk style prints with its bundled fonts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Title\n\nPlain, **bold**, *italic*, ***both*** and `code` text.\n\n## Section\n');
    const r = run('-s', 'cyberpunk', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['ChakraPetch-Regular', 'ChakraPetch-Bold', 'ChakraPetch-Italic', 'ChakraPetch-BoldItalic', 'JetBrainsMono-Regular', 'JetBrainsMono-Bold']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('newspaper style prints with its bundled fonts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Title\n\nDateline\n\n## Headline\n\nPlain, **bold**, *italic* and `code` text.\n');
    const r = run('-s', 'newspaper', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['GrenzeGotisch-SemiBold', 'BodoniModa28pt-Black', 'OldStandardTT-Regular', 'OldStandardTT-Bold', 'OldStandardTT-Italic', 'CourierPrime-Regular']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('newspaper style makes an italic line under a headline its deck, and every ### a section head', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = createRenderer({ hljs }).render('# Paper\n\nVol. 1\n\n## Headline\n\n*The deck*\n\nStory.\n\n## Events\n\n### First\n\nText.\n\n### Second\n\n## Notes\n\n*Courier* has learned.\n');
    writeFileSync(join(dir, 'deck.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('newspaper')}</style></head>
<body><article class="markdown-body">${html}</article>
<script>
  const look = (el) => ({ size: parseFloat(getComputedStyle(el).fontSize), align: getComputedStyle(el).textAlign, transform: getComputedStyle(el).textTransform });
  window.probeOut = {
    deck: look(document.querySelector('.markdown-italic-line')),
    story: look([...document.querySelectorAll('p')].find((p) => p.textContent === 'Story.')),
    heads: [...document.querySelectorAll('h3')].map(look),
    courier: look([...document.querySelectorAll('p')].find((p) => p.textContent.startsWith('Courier'))),
  };
</script></body></html>`);
    const { deck, story, heads, courier } = probeInChrome(join(dir, 'deck.html'), dir);
    assert.ok(deck.size > story.size, `the deck is ${deck.size}px, the story ${story.size}px`);
    assert.equal(deck.align, 'center');
    assert.deepEqual(heads[0], heads[1], 'a ### straight after a ## looks unlike the next ###');
    assert.equal(heads[0].transform, 'uppercase');
    assert.deepEqual(courier, story, 'a paragraph that only begins in italic became a deck');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('newspaper style keeps a quote and its attribution a pull quote, and a letter that ends in a signature plain text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = createRenderer({ hljs }).render('> Pull quote.\n\n> Quoted.\n>\n> — The Treasurer\n\n> Dear editor,\n>\n> Thanks.\n>\n> — A reader\n\n> First.\n>\n> Second.\n\n> Quoted.\n> — The Treasurer\n\n> Quoted.  \n> — The Treasurer\n\nNoted.[^1]\n\n[^1]: A note.\n\n    > First.\n    >\n    > Second.\n');
    writeFileSync(join(dir, 'quotes.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('newspaper')}</style></head>
<body><article class="markdown-body">${html}</article>
<script>
  const look = (el) => { const s = getComputedStyle(el); return { size: parseFloat(s.fontSize), style: s.fontStyle, align: s.textAlign, transform: s.textTransform }; };
  const quotes = [...document.querySelectorAll('.markdown-body > blockquote')];
  // Where the attribution sits in its quote, and how tall the quote is.
  const place = (quote) => { const el = quote.querySelector('.markdown-attribution'); const q = quote.getBoundingClientRect(); const r = el.getBoundingClientRect();
    return { ...look(el), display: getComputedStyle(el).display, spacing: getComputedStyle(el).letterSpacing, top: r.top - q.top, height: r.height, quote: q.height }; };
  window.probeOut = { quotes: quotes.map(look), attribution: look(quotes[1].lastElementChild), signature: look(quotes[2].lastElementChild),
    places: [quotes[1], quotes[4], quotes[5]].map(place),
    footnoteIndent: getComputedStyle(document.querySelector('.footnotes blockquote p + p')).textIndent };
</script></body></html>`);
    const { quotes: [pull, attributed, letter, plain, sameParagraph], attribution, signature, places: [apart, under, underBreak], footnoteIndent } = probeInChrome(join(dir, 'quotes.html'), dir);
    assert.deepEqual(attributed, pull, 'a quote with an attribution is no longer a pull quote');
    assert.deepEqual(letter, plain, "a letter that ends in a signature looks unlike one that doesn't");
    assert.notDeepEqual(letter, pull);
    assert.equal(attribution.style, 'normal');
    assert.equal(attribution.transform, 'uppercase');
    assert.equal(attribution.align, 'center');
    assert.ok(attribution.size < pull.size, `the attribution is ${attribution.size}px, the quote ${pull.size}px`);
    assert.equal(signature.transform, 'none', "a letter's signature is set as an attribution");
    assert.deepEqual(sameParagraph, pull, 'a quote with an attribution on its last line is no longer a pull quote');
    assert.equal(apart.transform, 'uppercase');
    assert.deepEqual(under, apart, 'an attribution typed straight under the quote is set unlike one after a blank line');
    assert.deepEqual(underBreak, apart, 'an attribution after a hard line break is set unlike one after a blank line');
    assert.equal(footnoteIndent, '0px', "a quote's later paragraphs in a footnote are indented");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A picture three and two-thirds times as tall as it is wide: taller than a Letter or an A4 page once it's
// as wide as one of Newspaper's two columns.
const TALL_PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="1100"><rect width="300" height="1100" fill="#345"/></svg>';

test('newspaper style prints a picture taller than the page on one page, at Letter and A4 (#169)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'tall.svg'), TALL_PICTURE);
    // The nameplate and the first line fill page one's columns too far for the picture, which starts
    // page two. Left taller than the page, it runs on over a third page's text.
    writeFileSync(join(dir, 'tall.md'), '# The Paper\n\nBefore the picture.\n\n![Tall](tall.svg)\n\nAfter the picture.\n');
    for (const size of ['Letter', 'A4']) {
      const r = run('-o', join(dir, `${size}.pdf`), '-s', 'newspaper', '-p', size, join(dir, 'tall.md'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(pageCount(join(dir, `${size}.pdf`)), 2, size);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("newspaper style scales a tall picture to the printed page's height, and keeps its shape (#169)", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'tall.svg'), TALL_PICTURE);
    writeFileSync(join(dir, 'tall.md'), '![Tall](tall.svg)\n\n> [!NOTE]\n> ![Tall](tall.svg)\n\n- ![Tall](tall.svg)\n\n> ![Tall](tall.svg)\n\n![[tall.svg|300]]\n\n![Short](images/bar.png)\n');
    mkdirSync(join(dir, 'images'));
    copyFileSync(join(FIXTURES, 'images', 'bar.png'), join(dir, 'images', 'bar.png'));
    const r = run('--html', '-s', 'newspaper', join(dir, 'tall.md'));
    assert.equal(r.status, 0, r.stderr);
    // With the print rules on, the window stands in for the printed page: 100vh is the window's height
    // here and the height of the page's text area in print.
    writeFileSync(join(dir, 'tall.html'), readFileSync(join(dir, 'tall.html'), 'utf8').replace('</body>', `<script>
  window.probeOut = () => {
    const screen = [...document.images].map((img) => img.getBoundingClientRect().height);
    const turnOn = (rules) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule && rule.media.mediaText === 'print') rule.media.mediaText = 'all';
        if (rule.cssRules) turnOn(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) turnOn(sheet.cssRules);
    return {
      page: innerHeight,
      columns: getComputedStyle(document.querySelector('.markdown-body')).columnCount,
      images: [...document.images].map((img, i) => {
        const box = img.getBoundingClientRect();
        return { in: img.closest('.markdown-alert, li, blockquote')?.tagName.toLowerCase() ?? 'p', alt: img.alt, width: box.width, height: box.height, screen: screen[i], fit: getComputedStyle(img).objectFit };
      }),
    };
  };
</script></body>`));
    const out = probeInChrome(join(dir, 'tall.html'), dir, { afterLoad: true });
    assert.equal(out.columns, '2', 'the print rules are on');
    assert.deepEqual(out.images.map((img) => `${img.in} ${img.alt}`), ['p Tall', 'div Tall', 'li Tall', 'blockquote Tall', 'p tall.svg', 'p Short']);
    for (const img of out.images.slice(0, 4)) {
      assert.ok(img.screen > out.page, `${img.in}: the picture is ${img.screen}px tall on screen, taller than the ${out.page}px window`);
      assert.ok(img.height < out.page, `${img.in}: the picture prints ${img.height}px tall on a ${out.page}px page`);
      assert.ok(img.height > out.page * 0.9, `${img.in}: the picture prints ${img.height}px tall, well short of the ${out.page}px page`);
      assert.ok(Math.abs(img.height / img.width - 1100 / 300) < 0.01, `${img.in}: the picture prints ${img.width} by ${img.height}px, out of shape`);
    }
    // A picture given a width keeps it, so its box is too short for its shape; the picture is drawn
    // whole inside the box, not stretched to it.
    const sized = out.images[4];
    assert.equal(sized.width, 300);
    assert.ok(sized.height < out.page, `a picture given a width prints ${sized.height}px tall on a ${out.page}px page`);
    assert.equal(sized.fit, 'contain');
    const short = out.images[5];
    assert.ok(short.height < out.page / 2 && short.height > 0, `a short picture is ${short.height}px tall`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cyberpunk style numbers only the document's own ## sections", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = createRenderer({ hljs }).render('# Title\n\n## One\n\n> ## Quoted\n\n> [!note]\n> ## In a callout\n\n## Two\n');
    writeFileSync(join(dir, 'sections.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('cyberpunk')}</style></head>
<body><article class="markdown-body">${html}</article>
<script>
  window.probeOut = [...document.querySelectorAll('h2')].map((h) => ({
    text: h.textContent.trim(),
    counts: getComputedStyle(h).counterIncrement,
    label: getComputedStyle(h, '::before').content,
  }));
</script></body></html>`);
    const [one, quoted, callout, two] = probeInChrome(join(dir, 'sections.html'), dir);
    for (const section of [one, two]) {
      assert.match(section.counts, /md2pdf-section/, `${section.text} isn't counted`);
      assert.match(section.label, /counter\(md2pdf-section/, `${section.text} has no number`);
    }
    for (const nested of [quoted, callout]) {
      assert.equal(nested.counts, 'none', `${nested.text} counts as a section`);
      assert.equal(nested.label, 'none', `${nested.text} has a section number`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fiendish style prints with its bundled fonts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Title\n\nPreamble.\n\n## Clause\n\n##### Note\n\nPlain, **bold**, *italic* and `code` text.\n');
    const r = run('-s', 'fiendish', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['Cinzel-Bold', 'Cinzel-Regular', 'LibreCaslonText-Regular', 'LibreCaslonText-Bold', 'LibreCaslonText-Italic', 'CourierPrime-Regular']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fiendish style numbers the document's own ## clauses, starting again under each #", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = createRenderer({ hljs }).render('# Pact\n\n## One\n\n> ## Quoted\n\n> [!note]\n> ## In a callout\n\n## Two\n\n# Addendum\n\n## Three\n');
    writeFileSync(join(dir, 'clauses.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('fiendish')}</style></head>
<body><article class="markdown-body">${html}</article>
<script>
  // Where each heading's own text starts, from its box's left edge: after its clause number, if it has one.
  window.probeOut = () => Object.fromEntries([...document.querySelectorAll('h2')].map((h) => {
    const range = document.createRange();
    range.selectNodeContents(h);
    return [h.textContent.trim(), range.getClientRects()[0].left - h.getBoundingClientRect().left - parseFloat(getComputedStyle(h).paddingLeft)];
  }));
</script></body></html>`);
    const at = probeInChrome(join(dir, 'clauses.html'), dir, { afterLoad: true });
    assert.ok(at.One > 20, `Clause I. takes no room: ${JSON.stringify(at)}`);
    assert.ok(at.Two > at.One + 2, `the second clause isn't II: ${JSON.stringify(at)}`);
    // The addendum starts the clauses again, at I.
    assert.ok(Math.abs(at.Three - at.One) < 0.5, `the addendum's first clause isn't I: ${JSON.stringify(at)}`);
    for (const nested of ['Quoted', 'In a callout']) assert.ok(at[nested] < 1, `${nested} is numbered: ${JSON.stringify(at)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fiendish style sets emphasis in the italic preamble upright, so it shows (#180)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = createRenderer({ hljs }).render('# Brewing better coffee\n\nA few numbers worth *writing down*.\n\nLater, *stressed*.\n');
    writeFileSync(join(dir, 'preamble.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('fiendish')}</style></head>
<body><article class="markdown-body">${html}</article>
<script>
  window.probeOut = () => [...document.querySelectorAll('p')].map((p) => [getComputedStyle(p).fontStyle, getComputedStyle(p.querySelector('em')).fontStyle]);
</script></body></html>`);
    const [preamble, later] = probeInChrome(join(dir, 'preamble.html'), dir, { afterLoad: true });
    assert.deepEqual(preamble, ['italic', 'normal'], 'emphasis in the preamble is as italic as its paragraph');
    assert.deepEqual(later, ['normal', 'italic'], 'emphasis in a later paragraph is not italic');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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

test('gives styles the first heading for running headers', () => {
  const dir = workspace();
  const r = run('--html', join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(dir, 'sample.html'), 'utf8'), /--document-title: "md2pdf Sample Document";/);
});

test('headingText takes the rendered first h1, not its Markdown source', () => {
  assert.equal(headingText('<p>x</p><h1 id="q3">Q3 <strong>Revenue</strong> &amp; “costs” 🚀</h1><h1>Later</h1>'), 'Q3 Revenue & “costs” 🚀');
  assert.equal(headingText('<h2>Only a subheading</h2>'), '');
});

test('the running-header title is the first heading, empty without one, never the file name', () => {
  const doc = (bodyHtml) => buildDocument({ bodyHtml, title: 'file-stem', css: '' });
  assert.match(doc('<h1>Real <em>Title</em></h1>'), /--document-title: "Real Title";/);
  assert.match(doc('<p>No heading</p>'), /--document-title: "";/);
});

test('pageMargins gives each style the margin of its @page rule', () => {
  const listed = run('--list-styles').stdout.match(/^. (\S+)$/gm).map((line) => line.slice(2));
  assert.deepEqual(Object.keys(pageMargins).sort(), listed.sort());
  for (const style of listed) {
    const css = readFileSync(join(ROOT, 'styles', 'print', `${style}.css`), 'utf8');
    const margins = [...css.matchAll(/^@page[^{]*\{([^]*?)^\}/gm)].flatMap(([, body]) => body.match(/^  margin: ([^;]+);/m)?.[1] ?? []);
    assert.deepEqual(margins, [pageMargins[style]], style);
  }
});

test('rewriteUrls rewrites relative url()s and leaves everything else as it was', () => {
  const rewrite = (css) => rewriteUrls(css, (ref) => `file:///s/${ref}`);
  for (const [css, expected] of [
    ['a { src: url("fonts/a.woff2") }', 'a { src: url("file:///s/fonts/a.woff2") }'],
    ["a { src: url('x y.png') }", 'a { src: url("file:///s/x y.png") }'],
    ['a { src: url( b.png ) URL(../c.png) }', 'a { src: url("file:///s/b.png") url("file:///s/../c.png") }'],
    ['a { src: url(100%.png) }', 'a { src: url("file:///s/100%.png") }'],
    ['@import "a.css"; @import\'b c.css\' print;', '@import "file:///s/a.css"; @import "file:///s/b c.css" print;'],
  ]) assert.equal(rewrite(css), expected);
  for (const css of ['@import "https://example.com/a.css";', '/* @import "a.css"; */', 'a { content: "@import \'b.css\'" }']) {
    assert.equal(rewrite(css), css);
  }
  for (const css of [
    '/* src: url("fonts/<family>/<file>.woff2") */',
    'a { content: "see url(x.png)" } b { content: \'it\\\'s url(y.png)\' }',
    'a { b: url("fonts/\\66oo.woff2") url(a\\(1\\).png) }',
    'a { b: url(https://example.com/a.png) url("data:image/png;base64,AAAA") url(#clip) url(/abs/b.png) url("") }',
    readFileSync(require.resolve('github-markdown-css/github-markdown-light.css'), 'utf8'),
    // The styles, less those that bundle fonts: their url()s are relative.
    ...STYLE_NAMES.flatMap((s) => [`${s}.css`, `print/${s}.css`].map((f) => readFileSync(join(ROOT, 'styles', f), 'utf8')))
      .filter((css) => relativeUrls(css).length === 0),
  ]) assert.equal(rewrite(css), css);
});

test('splitImports takes the @imports that open a stylesheet, with the @layer statements among them (#107)', () => {
  for (const [css, head, rest] of [
    ['﻿@charset "utf-8";\n/* a; { */\n@import url("x;y.css") screen;\n@import "b.css";\n.a {}\n@import "late.css";',
      ['@import url("x;y.css") screen;', '@import "b.css";'], '﻿@charset "utf-8";\n/* a; { */\n\n\n.a {}\n@import "late.css";'],
    ['@layer a, b;\n@import "x.css" layer(b);\n@IMPORT "y.css" layer(a);\n.a {}', ['@layer a, b;', '@import "x.css" layer(b);', '@IMPORT "y.css" layer(a);'], '\n\n\n.a {}'],
    ['@import url(a.css) /* x; */ screen;\n.a {}', ['@import url(a.css) /* x; */ screen;'], '\n.a {}'],
    ['@import url(a.css) supports(selector(:has(b)));', ['@import url(a.css) supports(selector(:has(b)));'], ''],
    ['@import "a.css" /* end */', ['@import "a.css" /* end */;'], ''],
    ['@import "a.css" /** x **/;', ['@import "a.css" /** x **/;'], ''],
    ['@import url(a.css) supports(display: grid /* ) */);', ['@import url(a.css) supports(display: grid /* ) */);'], ''],
    ['@import "x.css";\n@layer base /* reset */ {\n  html { /* type */ font-size: 16px; }\n}', ['@import "x.css";'],
      '\n@layer base /* reset */ {\n  html { /* type */ font-size: 16px; }\n}'],
  ]) assert.deepEqual(splitImports(css), { head, rest }, css);
  for (const css of ['', '.a {}', '@layer a;\n.a {}', '@layer a { .b {} }\n@import "x.css";', '@import "a.css" /* unclosed',
    '@import-x "a.css";\n.a {}', '@import "a.css"\n.a {}', '@import "x.css" /* a */\n.a { color: red /* b */; }',
    `@import ${'url(a) '.repeat(40)}{`, `@import "a.css" ${'/**/ '.repeat(12)}{`]) {
    assert.deepEqual(splitImports(css), { head: [], rest: css }, css);
  }
});

// A stylesheet in a folder of its own, away from the Markdown, with the test fonts in fonts/ beside it.
function stylesheetWithFonts(css) {
  const dir = join(mkdtempSync(join(tmpdir(), 'md2pdf-css-')), 'My Styles é');
  cpSync(join(FIXTURES, 'fonts'), join(dir, 'fonts'), { recursive: true });
  writeFileSync(join(dir, 'style.css'), css);
  return join(dir, 'style.css');
}
const TEST_FONT_FACES = [['400-normal', 400, 'normal'], ['700-normal', 700, 'normal'], ['400-italic', 400, 'italic']]
  .map(([file, weight, style]) => `@font-face { font-family: "md2pdf Test"; font-weight: ${weight}; font-style: ${style};
  src: url("fonts/comic-neue/comic-neue-latin-${file}.woff2") format("woff2"); }`)
  .join('\n');

test('the CLI loads the fonts a stylesheet bundles, relative to the stylesheet', () => {
  const dir = workspace();
  const css = stylesheetWithFonts(`${TEST_FONT_FACES}\n.markdown-body { font-family: "md2pdf Test", Georgia; }`);
  const r = run('--css', css, join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  const fonts = pdfFonts(join(dir, 'sample.pdf'));
  for (const face of ['ComicNeue-Regular', 'ComicNeue-Bold', 'ComicNeue-Italic']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
});

test('a font used only in the page header still loads', () => {
  const dir = workspace();
  const css = stylesheetWithFonts(`${TEST_FONT_FACES}\n@page { @top-center { content: "Header"; font-family: "md2pdf Test"; font-weight: 700; } }`);
  const r = run('--css', css, join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  const fonts = pdfFonts(join(dir, 'sample.pdf'));
  assert.ok(fonts.includes('ComicNeue-Bold'), fonts.join(' '));
});

test('a stylesheet URL to a missing file is reported once, and an unreadable one is left to Chrome', () => {
  const dir = workspace();
  copyFileSync(join(dir, 'sample.md'), join(dir, 'second.md'));
  const css = stylesheetWithFonts('@import "gone.css";\n@font-face { font-family: "md2pdf Gone"; src: url(fonts/gone.woff2); }\n.markdown-body { background: url(a%2Fb.png); }');
  const r = run('--css', css, join(dir, 'sample.md'), join(dir, 'second.md'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr.match(/no such file: fonts\/gone\.woff2/g)?.length, 1, r.stderr);
  assert.equal(r.stderr.match(/no such file: gone\.css/g)?.length, 1, r.stderr);
  assert.doesNotMatch(r.stderr, /a%2Fb/);
});

// A --css file, empty for now, with the given stylesheets in imports/ beside it and the test fonts in fonts/.
function stylesheetWithImports(imports) {
  const css = stylesheetWithFonts('');
  mkdirSync(join(dirname(css), 'imports'));
  for (const [name, text] of Object.entries(imports)) writeFileSync(join(dirname(css), 'imports', name), text);
  return css;
}

test("a --css file's @imports take effect, resolved against the file, with or without url() (#107)", () => {
  const dir = workspace();
  const face = (file, weight) => `@font-face { font-family: "md2pdf Test"; font-weight: ${weight};
  src: url("../fonts/comic-neue/comic-neue-latin-${file}.woff2") format("woff2"); }`;
  const css = stylesheetWithImports({ 'regular.css': face('400-normal', 400), 'bold.css': face('700-normal', 700) });
  writeFileSync(css, `/* Fonts. */\n@import url("imports/regular.css");\n@import "imports/bold.css" print;
.markdown-body { font-family: "md2pdf Test", Georgia; }`);
  const r = run('--css', css, join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  const fonts = pdfFonts(join(dir, 'sample.pdf'));
  for (const name of ['ComicNeue-Regular', 'ComicNeue-Bold']) assert.ok(fonts.includes(name), `${name} not in ${fonts}`);
  // An empty --css, as from a script's unset variable, is still no stylesheet at all.
  const empty = run('--css', '', join(dir, 'sample.md'));
  assert.equal(empty.status, 0, empty.stderr);
});

test('a font an imported stylesheet declares and only the page header uses still loads (#107)', () => {
  const dir = workspace();
  const css = stylesheetWithImports({
    'fonts.css': '@font-face { font-family: "md2pdf Test"; font-weight: 700; src: url("../fonts/comic-neue/comic-neue-latin-700-normal.woff2") format("woff2"); }',
  });
  writeFileSync(css, '@import "imports/fonts.css";\n@page { @top-center { content: "Header"; font-family: "md2pdf Test"; font-weight: 700; } }');
  const r = run('--css', css, join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  const fonts = pdfFonts(join(dir, 'sample.pdf'));
  assert.ok(fonts.includes('ComicNeue-Bold'), fonts.join(' '));
});

test("the style wins ties with a --css file's imported rules, and the file's own rules win ties with the style (#107)", () => {
  const dir = workspace();
  const css = stylesheetWithImports({ 'h1.css': '.markdown-body h1 { text-align: right; word-spacing: 7px; }' });
  // classic's h1 rule sets text-align: center and letter-spacing: 0.01em.
  writeFileSync(css, '@import "imports/h1.css";\n.markdown-body h1 { letter-spacing: 3px; }');
  const r = run('-s', 'classic', '--css', css, '--html', join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  const html = join(dir, 'sample.html');
  writeFileSync(html, readFileSync(html, 'utf8').replace('</body>', `<script>
    const h1 = getComputedStyle(document.querySelector('h1'));
    window.probeOut = { textAlign: h1.textAlign, wordSpacing: h1.wordSpacing, letterSpacing: h1.letterSpacing };
  </script></body>`));
  assert.deepEqual(probeInChrome(html, dir), { textAlign: 'center', wordSpacing: '7px', letterSpacing: '3px' });
});

test("a --css file's @import of a web address takes effect (#107)", async () => {
  const font = readFileSync(join(FIXTURES, 'fonts', 'comic-neue', 'comic-neue-latin-700-normal.woff2'));
  const server = createServer((req, res) => {
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (req.url === '/fonts.css') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/css' })
        .end('@font-face { font-family: "md2pdf Web"; src: url("/bold.woff2") format("woff2"); }');
    } else if (req.url === '/bold.woff2') res.writeHead(200, { ...headers, 'Content-Type': 'font/woff2' }).end(font);
    else res.writeHead(404).end();
  });
  // Port 0 lets the system pick a free port, so two runs of the suite can't collide.
  await new Promise((listening) => server.listen(0, '127.0.0.1', listening));
  try {
    const dir = workspace();
    const css = join(dir, 'web.css');
    writeFileSync(css, `@import url("http://127.0.0.1:${server.address().port}/fonts.css");
.markdown-body { font-family: "md2pdf Web", Georgia; }`);
    // Not run(): the server answers from this process, which spawnSync would block.
    const r = await runAsync('--css', css, join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    const fonts = pdfFonts(join(dir, 'sample.pdf'));
    assert.ok(fonts.includes('ComicNeue-Bold'), fonts.join(' '));
  } finally {
    server.close();
  }
});

// Families in styles/fonts/ that reserve a font name but may still be bundled, each with the reason.
const RESERVED_NAME_FONTS = new Map([
  ['im-fell-english', "its files' 2007 copyright reserves \"IM FELL English Roman\" and \"Italic\", but Google Fonts' 2010 OFL.txt reserves none, and that's the licence we go by (John, #37)"],
  ['andika', "SIL reserves \"Andika\" and \"SIL\"; these are SIL's own Andika 7.000 web fonts, unchanged, so they keep the name (John, #143)"],
]);

// The copyright and licence strings (name IDs 0 and 13) inside a woff2 font. In the table directory, tag
// index 5 is name, 10 and 11 are glyf and loca (transformed unless version 3) and 63 means a 4-byte tag follows.
function woff2Notices(font) {
  let p = 48;
  const uintBase128 = () => {
    let v = 0;
    for (let i = 0; i < 5; i++) { const b = font[p++]; v = v * 128 + (b & 0x7f); if (b < 128) return v; }
  };
  let offset = 0, name;
  for (let i = font.readUInt16BE(12); i > 0; i--) {
    const flags = font[p++], tag = flags & 0x3f, version = flags >> 6;
    if (tag === 63) p += 4;
    let length = uintBase128();
    if (tag === 10 || tag === 11 ? version !== 3 : version !== 0) length = uintBase128();
    if (tag === 5) name = [offset, length];
    offset += length;
  }
  if (!name) return [];
  const table = brotliDecompressSync(font.subarray(p, p + font.readUInt32BE(20))).subarray(name[0], name[0] + name[1]);
  const notices = [];
  for (let i = 0; i < table.readUInt16BE(2); i++) {
    const [platform, , , id, length, at] = [0, 2, 4, 6, 8, 10].map((o) => table.readUInt16BE(6 + i * 12 + o));
    if (id !== 0 && id !== 13) continue;
    const text = Buffer.from(table.subarray(table.readUInt16BE(4) + at).subarray(0, length));
    notices.push(platform === 1 ? text.toString('latin1') : text.swap16().toString('utf16le'));
  }
  return notices;
}

// What breaks the rules for bundled fonts (README, "Adding a style") in a folder laid out like styles/:
// on-screen stylesheets, print/ stylesheets and fonts/<family>/. `allowed` is the folder's RESERVED_NAME_FONTS.
function fontProblems(stylesDir, allowed = new Map()) {
  const problems = [];
  const fontsDir = join(stylesDir, 'fonts');
  for (const sub of ['', 'print'].filter((s) => existsSync(join(stylesDir, s)))) {
    for (const file of readdirSync(join(stylesDir, sub)).filter((f) => f.endsWith('.css')).map((f) => join(sub, f))) {
      const css = readFileSync(join(stylesDir, file), 'utf8');
      const code = css.replace(/\/\*[^]*?\*\//g, '');
      if (/local\(/i.test(code)) problems.push(`${file}: uses local()`);
      if (/font-display\s*:\s*optional/i.test(code)) problems.push(`${file}: uses font-display: optional`);
      const faces = code.match(/@font-face\s*\{[^}]*\}/gi) ?? [];
      if (sub && faces.length) problems.push(`${file}: declares @font-face in a print file`);
      for (const face of faces) {
        const family = face.match(/font-family\s*:\s*["']?([^;"'}]*)/i)?.[1].trim();
        if (!/^md2pdf /.test(family)) problems.push(`${file}: font family "${family}" isn't namespaced`);
      }
      for (const ref of relativeUrls(css)) {
        const target = relative(fontsDir, fileURLToPath(new URL(ref, pathToFileURL(join(stylesDir, file)))));
        if (!/^[^/.][^/]*\/[^/]+\.woff2$/.test(target)) problems.push(`${file}: ${ref} isn't a .woff2 in fonts/<family>/`);
        else if (!existsSync(join(fontsDir, target))) problems.push(`${file}: ${ref} doesn't exist`);
      }
    }
  }
  const families = existsSync(fontsDir) ? readdirSync(fontsDir, { withFileTypes: true }).filter((d) => d.isDirectory()) : [];
  const reservingFamilies = new Set();
  for (const { name: family } of families) {
    const files = readdirSync(join(fontsDir, family)).filter((f) => f !== '.DS_Store');
    const license = join(fontsDir, family, 'OFL.txt');
    const ofl = existsSync(license) ? readFileSync(license, 'utf8') : '';
    if (!/SIL Open Font License/.test(ofl)) problems.push(`fonts/${family}: has no OFL.txt`);
    // Reserved names follow the copyright lines; the licence's own definitions, after PREAMBLE, name the phrase
    // too, in OFL.txt and in a font whose licence string holds the full text.
    const reserves = (text) => /Reserved\s+Font\s+Names?/i.test(text.split(/^\s*PREAMBLE\b/m)[0]);
    const reserving = reserves(ofl) ? ['OFL.txt'] : [];
    for (const f of files.filter((f) => f !== 'OFL.txt')) {
      const font = f.endsWith('.woff2') && readFileSync(join(fontsDir, family, f));
      if (!font) problems.push(`fonts/${family}/${f}: only .woff2 files and OFL.txt belong here`);
      else if (font.subarray(0, 4).toString('latin1') !== 'wOF2') problems.push(`fonts/${family}/${f}: isn't a woff2 font`);
      // A Fontsource or Google Fonts copy of OFL.txt can leave out a name the font's own copyright reserves.
      else if (woff2Notices(font).some(reserves)) reserving.push(f);
    }
    if (reserving.length && !allowed.has(family)) {
      problems.push(`fonts/${family}: ${reserving.join(', ')} ${reserving.length > 1 ? 'reserve' : 'reserves'} a font name; bundle upstream's files unchanged and list the family in RESERVED_NAME_FONTS, or pick another font`);
    }
    if (reserving.length) reservingFamilies.add(family);
  }
  // A stale entry would exempt whatever font later lands under its folder name.
  for (const family of allowed.keys()) {
    if (!families.some((d) => d.name === family)) problems.push(`RESERVED_NAME_FONTS: fonts/${family} doesn't exist; remove its entry`);
    else if (!reservingFamilies.has(family)) problems.push(`RESERVED_NAME_FONTS: fonts/${family} reserves no font name, in OFL.txt or its woff2 files; remove its entry`);
  }
  return problems;
}

// A woff2 holding only a name table, whose Windows records are `notices` ({ nameId: text }).
function woff2WithNotices(notices) {
  const records = Object.entries(notices).map(([id, text]) => [Number(id), Buffer.from(text, 'utf16le').swap16()]);
  const table = Buffer.alloc(6 + records.length * 12);
  table.writeUInt16BE(records.length, 2);
  table.writeUInt16BE(table.length, 4);
  let at = 0;
  records.forEach(([id, text], i) => {
    [3, 1, 0x409, id, text.length, at].forEach((v, o) => table.writeUInt16BE(v, 6 + i * 12 + o * 2));
    at += text.length;
  });
  const name = Buffer.concat([table, ...records.map(([, text]) => text)]);
  const data = brotliCompressSync(name);
  const header = Buffer.alloc(48);
  header.write('wOF2', 0, 'latin1');
  header.writeUInt16BE(1, 12);
  header.writeUInt32BE(data.length, 20);
  return Buffer.concat([header, Buffer.from([5, ...uintBase128(name.length)]), data]);
}

function uintBase128(v) {
  const bytes = [v & 0x7f];
  for (v = Math.floor(v / 128); v; v = Math.floor(v / 128)) bytes.unshift(0x80 | (v & 0x7f));
  return bytes;
}

// A folder laid out like styles/ holding `files` ({ path: text }), with the test fonts in fonts/.
function styleTree(files) {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-styles-'));
  cpSync(join(FIXTURES, 'fonts'), join(dir, 'fonts'), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

test('the styles and test fonts follow the rules for bundled fonts', () => {
  assert.deepEqual(fontProblems(join(ROOT, 'styles'), RESERVED_NAME_FONTS), []);
  assert.deepEqual(fontProblems(FIXTURES), []);
  const face = (rest) => `@font-face { font-family : "md2pdf Test"; ${rest} }`;
  const font = 'fonts/comic-neue/comic-neue-latin-400-normal.woff2';
  const ofl = readFileSync(join(FIXTURES, 'fonts/comic-neue/OFL.txt'), 'utf8');
  const reserved = {
    'fonts/reserved/a.woff2': readFileSync(join(FIXTURES, font)),
    'fonts/reserved/OFL.txt': ofl.replace(/^Copyright [^\n]*/, '$&, with Reserved Font\nNames "Comic Neue" and "Comic"'),
  };
  assert.deepEqual(fontProblems(styleTree(reserved), new Map([['reserved', 'test']])), []);
  const notices = woff2Notices(readFileSync(join(FIXTURES, font)));
  assert.ok(notices.some((n) => n.startsWith('Copyright 2014 The Comic Neue Project Authors')), notices.join(' | '));
  // The full OFL text in a font's licence string defines "Reserved Font Name" without reserving one.
  const copyright = ofl.match(/^Copyright [^\n]*/m)[0];
  const licensed = { 'fonts/licensed/OFL.txt': ofl };
  assert.deepEqual(woff2Notices(woff2WithNotices({ 0: copyright, 13: ofl })), [copyright, ofl]);
  assert.deepEqual(fontProblems(styleTree({ ...licensed, 'fonts/licensed/a.woff2': woff2WithNotices({ 0: copyright, 13: ofl }) })), []);
  assert.deepEqual(fontProblems(join(ROOT, 'styles'), new Map()), [
    "fonts/andika: OFL.txt, Andika-Bold.woff2, Andika-BoldItalic.woff2, Andika-Italic.woff2, Andika-Regular.woff2 reserve a font name; bundle upstream's files unchanged and list the family in RESERVED_NAME_FONTS, or pick another font",
    "fonts/im-fell-english: im-fell-english-latin-400-italic.woff2, im-fell-english-latin-400-normal.woff2 reserve a font name; bundle upstream's files unchanged and list the family in RESERVED_NAME_FONTS, or pick another font",
  ]);
  assert.deepEqual(fontProblems(FIXTURES, new Map([['gone', 'test'], ['comic-neue', 'test']])), [
    "RESERVED_NAME_FONTS: fonts/gone doesn't exist; remove its entry",
    'RESERVED_NAME_FONTS: fonts/comic-neue reserves no font name, in OFL.txt or its woff2 files; remove its entry',
  ]);
  assert.deepEqual(fontProblems(styleTree({ ...licensed, 'fonts/licensed/a.woff2': woff2WithNotices({ 0: `${copyright}, with Reserved Font Name "Comic Neue"`, 13: ofl }) }), new Map([['licensed', 'test']])), []);
  assert.deepEqual(fontProblems(styleTree({
    'x.css': `${face(`src: URL( ${font} ) format("woff2");`)}\n/* src: url(fonts/<family>/x.ttf); local(Comic) */`,
    'print/x.css': `@page { @top-center { font-family: "md2pdf Test"; background: url(../${font}); } }`,
    'fonts/.DS_Store': '',
    'fonts/comic-neue/.DS_Store': '',
  })), []);
  for (const [files, problem] of [
    [{ 'x.css': `@FONT-FACE { font-family : Playful; src: url(${font}); }` }, /font family "Playful" isn't namespaced/],
    [{ 'x.css': face('src: local("Comic Neue");') }, /uses local\(\)/],
    [{ 'x.css': face(`src: url(${font}); font-display: optional;`) }, /font-display: optional/],
    [{ 'print/x.css': face(`src: url(../${font});`) }, /@font-face in a print file/],
    [{ 'x.css': face('src: url(fonts/comic-neue/a.ttf);') }, /a\.ttf isn't a \.woff2 in fonts\/<family>\//],
    [{ 'x.css': face(`src: url(../${font});`) }, /isn't a \.woff2 in fonts\/<family>\//],
    [{ 'x.css': face('src: url(fonts/comic-neue/missing.woff2);') }, /missing\.woff2 doesn't exist/],
    [{ 'fonts/comic-neue/ComicNeue-Regular.ttf': 'ttf' }, /only \.woff2 files and OFL\.txt belong here/],
    [{ 'fonts/lfs/a.woff2': 'version https://git-lfs.github.com/spec/v1', 'fonts/lfs/OFL.txt': 'SIL Open Font License' }, /fonts\/lfs\/a\.woff2: isn't a woff2 font/],
    [{ 'fonts/nolicense/a.woff2': readFileSync(join(FIXTURES, font)) }, /fonts\/nolicense: has no OFL\.txt/],
    [reserved, /fonts\/reserved: OFL\.txt reserves a font name/],
    [{ ...licensed, 'fonts/licensed/a.woff2': woff2WithNotices({ 0: `${copyright}, with Reserved Font Name "Comic Neue"`, 13: ofl }) }, /fonts\/licensed: a\.woff2 reserves a font name/],
    [{ ...licensed, 'fonts/licensed/a.woff2': woff2WithNotices({ 0: copyright, 13: ofl.replace(copyright, '$&, with Reserved Font Name "Comic Neue"') }) }, /fonts\/licensed: a\.woff2 reserves a font name/],
  ]) {
    const problems = fontProblems(styleTree(files));
    assert.equal(problems.length, 1, `${JSON.stringify(Object.keys(files))}: ${problems}`);
    assert.match(problems[0], problem);
  }
});

test('print rules stay out of the on-screen styles', () => {
  for (const style of STYLE_NAMES) {
    assert.doesNotMatch(readFileSync(join(ROOT, 'styles', `${style}.css`), 'utf8').replace(/\/\*[^]*?\*\//g, ''), /@page|:root|^html|^body|--document-title/m, style);
  }
});

test('every style turns off ligatures when Safari prints', () => {
  const rule = /@media print \{\s*@supports \(font: -apple-system-body\) \{\s*\.markdown-body \{\s*font-feature-settings: "liga" 0, "clig" 0;/;
  for (const style of STYLE_NAMES) assert.match(readFileSync(join(ROOT, 'styles', `${style}.css`), 'utf8'), rule, style);
});

// Safari's print dialog writes a ligature into the PDF as filler characters ("The" copies as "!e") or as a
// presentation form ("ﬃ"). WebKit's print path, which Safari uses, shows the same without Safari.
// xcode-select first: without the command line tools, running swiftc opens an install dialog.
const swiftc = process.platform === 'darwin' && spawnSync('xcode-select', ['-p']).status === 0 && spawnSync('swiftc', ['--version']).status === 0;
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
      const r = run('-s', style, '--html', '-o', join(dir, style, 'doc.pdf'), join(dir, 'doc.md'));
      assert.equal(r.status, 0, r.stderr);
      const html = readFileSync(join(dir, style, 'doc.html'), 'utf8');
      const off = '<style>.markdown-body, .markdown-body * { font-feature-settings: "liga" 0, "clig" 0 !important; }</style></head>';
      writeFileSync(join(dir, style, 'reference.html'), html.replace('</head>', off));
      return [join(dir, style, 'doc.html'), join(dir, style, 'reference.html')];
    });
    execFileSync('swiftc', ['-O', join(ROOT, 'test', 'webkit-print.swift'), '-o', join(dir, 'webkit-print')], { stdio: 'pipe' });
    execFileSync(join(dir, 'webkit-print'), pages, { stdio: 'pipe', timeout: 120_000 });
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
      const r = run('-s', style, '--html', '-o', join(sub, 'doc.pdf'), join(sub, 'doc.md'));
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
    execFileSync('swiftc', ['-O', join(ROOT, 'test', 'webkit-print.swift'), '-o', join(dir, 'webkit-print')], { stdio: 'pipe' });
    execFileSync(join(dir, 'webkit-print'), pages, { stdio: 'pipe', timeout: 180_000 });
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
};

test('Safari prints a collapsed section open in every style (#102)', { skip: !swiftc && 'needs macOS and swiftc' }, () => {
  assert.deepEqual(Object.keys(SAFARI_TIGHTER).filter((style) => !STYLE_NAMES.includes(style)), [], 'offsets for a style that no longer exists');
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'doc.md'), DETAILS_DOC);
    const pages = STYLE_NAMES.map((style) => {
      mkdirSync(join(dir, style));
      const r = run('-s', style, '--html', '-o', join(dir, style, 'doc.pdf'), join(dir, 'doc.md'));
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
    execFileSync('swiftc', ['-O', join(ROOT, 'test', 'webkit-print.swift'), '-o', join(dir, 'webkit-print')], { stdio: 'pipe' });
    execFileSync(join(dir, 'webkit-print'), pages, { stdio: 'pipe', timeout: 120_000 });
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

test('the demo loads every renderer dependency, at the installed version', () => {
  const page = readFileSync(join(ROOT, 'demo', 'index.html'), 'utf8');
  const { imports } = JSON.parse(page.match(/<script type="importmap">([^]*?)<\/script>/)[1]);
  // The packages render.js imports, directly or through its own modules.
  const libImports = [];
  const seen = new Set();
  (function follow(file) {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(/^import .* from '([^']+)';$/gm)) {
      if (spec.startsWith('.')) follow(join(dirname(file), spec));
      else libImports.push(spec);
    }
  })(join(ROOT, 'lib', 'render.js'));
  assert.ok(seen.size >= 3 && libImports.length >= 3, 'found the renderer imports');
  for (const name of libImports) assert.ok(imports[name], `import map lacks ${name}`);

  const urls = [...Object.values(imports), ...[...page.matchAll(/<link [^>]*href="(https:[^"]+)"/g)].map((m) => m[1])];
  assert.equal(urls.length, 6);
  for (const url of urls) {
    const [, name, version] = url.match(/^https:\/\/(?:esm\.sh|cdn\.jsdelivr\.net\/npm)\/(@?[^@]+)@([^/]+)/);
    const pkg = name === '@highlightjs/cdn-assets' ? 'highlight.js' : name;
    // Read from node_modules: not every package exports its package.json.
    const installed = JSON.parse(readFileSync(join(ROOT, 'node_modules', pkg, 'package.json'), 'utf8')).version;
    assert.equal(version, installed, url);
  }
});

test('createRenderer passes raw HTML through unless html is false', () => {
  const opts = { hljs: { getLanguage: () => undefined } };
  assert.equal(createRenderer(opts).render('<b>x</b>'), '<p><b>x</b></p>\n');
  const safe = createRenderer({ ...opts, html: false });
  assert.equal(safe.render('<b>x</b> <img src=x onerror=alert(1)>'), '<p>&lt;b&gt;x&lt;/b&gt; &lt;img src=x onerror=alert(1)&gt;</p>\n');
  assert.equal(safe.render('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n');
  assert.match(safe.render('> [!note]\n> x'), /^<div class="markdown-alert markdown-alert-note"/);
});

// Markdown someone else wrote, rendered the way the README tells a host page to: html: false, an id
// prefix and math. md2pdf.me also passes texmath, which the renderer no longer uses.
async function untrustedRenderer() {
  const { default: katex } = await import('katex');
  return createRenderer({ hljs, html: false, idPrefix: 'doc-', math: { katex, texmath: require('markdown-it-texmath') } });
}
// Other markdown-it instances on the page using the plugins md2pdf used to share state with. The last
// .use of markdown-it-task-lists sets its options for every instance.
async function poisonHostPlugins() {
  const { default: katex } = await import('katex');
  new MarkdownIt().use(require('markdown-it-texmath'), { engine: katex, katexOptions: { trust: true } });
  new MarkdownIt().use(require('markdown-it-task-lists'), { enabled: true, label: true, labelAfter: true });
}

test('task lists render as before', () => {
  assert.equal(render('- [ ] Open\n- [x] Done\n- [X] Also done\n- plain'),
    '<ul class="contains-task-list">\n' +
    '<li class="task-list-item"><label><input class="task-list-item-checkbox" disabled="" type="checkbox"> Open</label></li>\n' +
    '<li class="task-list-item"><label><input class="task-list-item-checkbox" checked="" disabled="" type="checkbox"> Done</label></li>\n' +
    '<li class="task-list-item"><label><input class="task-list-item-checkbox" checked="" disabled="" type="checkbox"> Also done</label></li>\n' +
    '<li>plain</li>\n</ul>\n');
  assert.equal(render('1. [ ] One\n\n2. [x] Two'),
    '<ol class="contains-task-list">\n' +
    '<li class="task-list-item">\n<p><label><input class="task-list-item-checkbox" disabled="" type="checkbox"> One</label></p>\n</li>\n' +
    '<li class="task-list-item">\n<p><label><input class="task-list-item-checkbox" checked="" disabled="" type="checkbox"> Two</label></p>\n</li>\n</ol>\n');
  assert.equal(render('> - [ ] Quoted'),
    '<blockquote>\n<ul class="contains-task-list">\n' +
    '<li class="task-list-item"><label><input class="task-list-item-checkbox" disabled="" type="checkbox"> Quoted</label></li>\n</ul>\n</blockquote>\n');
  assert.match(render('Text.[^1]\n\n[^1]: - [ ] In a note'),
    /<li id="fn1" class="footnote-item"><ul class="contains-task-list">\n<li class="task-list-item"><label><input class="task-list-item-checkbox" disabled="" type="checkbox"> In a note<\/label><\/li>/);
  // markdown-it-task-lists' quirk: an [x] that is a link reference still ticks the box and keeps the link.
  assert.equal(render('- [x] ref\n\n[x]: https://example.com'),
    '<ul class="contains-task-list">\n<li class="task-list-item"><label><input class="task-list-item-checkbox" checked="" disabled="" ' +
    'type="checkbox"><a href="https://example.com">x</a> ref</label></li>\n</ul>\n');
});

test('a paragraph that is italic from start to end is marked as an italic line', () => {
  const md = createRenderer({ hljs });
  assert.equal(md.render('*Third disappearance since August*'), '<p class="markdown-italic-line"><em>Third disappearance since August</em></p>\n');
  assert.equal(md.render('*With **bold** inside*'), '<p class="markdown-italic-line"><em>With <strong>bold</strong> inside</em></p>\n');
  for (const src of ['*Courier* has learned', 'Plain then *italic*', '*One* and *two*', '*x*\n*y*', '**Bold only**']) {
    assert.doesNotMatch(md.render(src), /markdown-italic-line/, src);
  }
});

test('a link longer than 12 characters whose text is its own address is marked (#150)', () => {
  const marked = (href, text) => `<a href="${href}" class="markdown-address">${text}</a>`;
  for (const md of [createRenderer({ hljs }), createRenderer({ hljs, html: false }), createRenderer({ hljs, idPrefix: 'x-' })]) {
    assert.equal(md.render('See https://example.org/tickets/150 today.'), `<p>See ${marked('https://example.org/tickets/150', 'https://example.org/tickets/150')} today.</p>\n`);
    assert.equal(md.render('Write to <volunteers@stmarks.org>.'), `<p>Write to ${marked('mailto:volunteers@stmarks.org', 'volunteers@stmarks.org')}.</p>\n`);
    assert.equal(md.render('[www.stmarks.org/fair](https://www.stmarks.org/fair/)'), `<p>${marked('https://www.stmarks.org/fair/', 'www.stmarks.org/fair')}</p>\n`);
    assert.equal(md.render('[tickets&more@stmarks.org](mailto:tickets&more@stmarks.org)'),
      `<p>${marked('mailto:tickets&amp;more@stmarks.org', 'tickets&amp;more@stmarks.org')}</p>\n`);
    // One of exactly 13 characters.
    assert.match(md.render('<info@stmk.org>'), /class="markdown-address"/);
    // An address after a table is marked, though one in it isn't.
    assert.equal(md.render('| a |\n| - |\n| https://example.org/tickets/150 |\n\nhttps://example.org/tickets/151').match(/markdown-address/g)?.length, 1);
    for (const src of [
      '[page two](#two)',
      '[the rummage sale tickets](https://example.org/rummage-sale-tickets)',
      '[`https://example.org/code`](https://example.org/code)',
      '[https://*example*.org/tickets](https://example.org/tickets)',
      // A link within the document, whatever its text.
      '[#a-long-heading-name](#a-long-heading-name)',
      // Short addresses stay whole: 9 and 12 characters.
      '[md2pdf.me](https://md2pdf.me)',
      '<info@stm.org>',
      // Tables break addresses at slashes and dots themselves.
      '| Tickets |\n| - |\n| https://example.org/tickets/150 |',
    ]) {
      assert.doesNotMatch(md.render(src), /markdown-address/, src);
    }
  }
});

test("a quote's last paragraph or last line is marked as its attribution when it starts with a dash", () => {
  const md = createRenderer({ hljs });
  assert.equal(md.render('> "Never better."\n>\n> — The Treasurer'),
    '<blockquote>\n<p>“Never better.”</p>\n<p class="markdown-attribution">— The Treasurer</p>\n</blockquote>\n');
  for (const src of ['> Q\n>\n> -- Sam', '> Q\n>\n> --- Sam', '> Q\n>\n> ― Sam', '> Q\n>\n> -- *Sam*, at the meeting', '> One\n>\n> Two\n>\n> — Sam', '- > Q\n  >\n  > — Sam']) {
    assert.match(md.render(src), /<p class="markdown-attribution">[–—―] (?:Sam|<em>Sam<\/em>, at the meeting)<\/p>/, src);
  }
  // Only the quote's last block, and a lone dash line is the quote itself.
  for (const src of ['> — Only line', '> Q\n>\n> Plain', '> Q\n>\n> **— Bold**', '> — Sam\n>\n> Q',
    '> Q\n>\n> — Sam\n>\n> - list', '> Q\n>\n> —', '> Q\n>\n> ---- Sam', '> Q\n>\n> \\-- Sam', '> [!NOTE]\n> Callout\n>\n> — Sam', 'Q\n\n— Not quoted']) {
    assert.doesNotMatch(md.render(src), /markdown-attribution/, src);
  }
  // Typed straight under the quote, it's the last line of the quote's only paragraph: a span, so the paragraph stays one.
  assert.equal(md.render('> "Never better."\n> — The Treasurer'),
    '<blockquote>\n<p>“Never better.”\n<span class="markdown-attribution">— The Treasurer</span></p>\n</blockquote>\n');
  assert.equal(md.render('> One\n> two.  \n> -- *Sam*, at the meeting'),
    '<blockquote>\n<p>One\ntwo.<br>\n<span class="markdown-attribution">– <em>Sam</em>, at the meeting</span></p>\n</blockquote>\n');
  for (const src of ['- > Q.\n  > --- Sam', '> Q?\n> — Sam', '> *"Q!"*\n> — Sam', '> Q…[^1]\n> — Sam\n\n[^1]: Note.', '> One —\n> two.\n> — Sam']) {
    assert.match(md.render(src), /<span class="markdown-attribution">— Sam<\/span><\/p>/, src);
  }
  // A last line that starts with a dash isn't an attribution when it carries on the sentence before it, or in dialogue.
  for (const src of ['> "I looked at the books for an hour\n> — and then I laughed."', '> — Are you coming?\n> — No.', '> Open daily\n> – 9 to 5', '> Never better\n> — Sam',
    '> "Yes — and no."', '> — Sam\n> said so.', '> Q.\n> — Sam\n> and more', '> *Q.\n> — Sam*', '> Q.\n> **— Bold**', '> Q.\n> —', '> Q.\n> \\-- Sam',
    '> Q.\n> — Sam\n>\n> More', '> One\n>\n> Two.\n> — Sam', '> [!NOTE]\n> Callout.\n> — Sam', 'Q.\n— Not quoted']) {
    assert.doesNotMatch(md.render(src), /markdown-attribution/, src);
  }
  const nested = md.render('> Outer\n>\n> > Inner\n> >\n> > — In\n>\n> — Out');
  assert.match(nested, /<p class="markdown-attribution">— In<\/p>\n<\/blockquote>\n<p class="markdown-attribution">— Out<\/p>/);
  assert.match(md.render('> Outer\n>\n> > Inner\n> >\n> > — In'), /<p>Outer<\/p>\n<blockquote>\n<p>Inner<\/p>\n<p class="markdown-attribution">— In<\/p>/);
});

test('another markdown-it on the page can\'t change md2pdf\'s task lists', async () => {
  const md = createRenderer({ hljs, html: false });
  await poisonHostPlugins();
  const html = md.render('- [ ] <img src=x onerror=alert(1)>');
  assert.equal(html, '<ul class="contains-task-list">\n<li class="task-list-item"><label><input class="task-list-item-checkbox" disabled="" ' +
    'type="checkbox"> &lt;img src=x onerror=alert(1)&gt;</label></li>\n</ul>\n');
});

test('with html: false, no token carries raw HTML and every markup-writing rule is known', async () => {
  const md = await untrustedRenderer();
  const raw = [];
  const walk = (tokens) => tokens.forEach((t) => {
    if (t.type === 'html_inline' || t.type === 'html_block') raw.push(t.content);
    if (t.children) walk(t.children);
  });
  for (const doc of [readFileSync(join(FIXTURES, 'sample.md'), 'utf8'), readFileSync(join(FIXTURES, 'callouts.md'), 'utf8'), SPACING_DOC]) {
    walk(md.parse(doc, {}));
  }
  assert.deepEqual(raw, []);
  // Each of these writes markup itself rather than through markdown-it's escaping renderer. A new one must
  // escape what it takes from the document, and be added here.
  assert.deepEqual(Object.keys(md.renderer.rules).sort(), [
    'callout_title_close', 'callout_title_open', 'code_block', 'code_inline', 'emoji', 'fence',
    'footnote_anchor', 'footnote_anchor_name', 'footnote_block_close', 'footnote_block_open', 'footnote_caption',
    'footnote_close', 'footnote_open', 'footnote_ref', 'hardbreak', 'html_block', 'html_inline', 'image',
    'math_block', 'math_block_eqno', 'math_inline', 'math_inline_double', 'softbreak', 'task_checkbox',
    'task_label_close', 'task_label_open', 'text', 'wikilink_embed',
  ]);
});

test('idPrefix starts every id and every link to one', () => {
  const md = createRenderer({ hljs, idPrefix: 'doc-' });
  const html = md.render('# Config\n\n# Config\n\nSee [[#Config]], [setup](#config), [top](#) and [site](https://example.com/#x).[^1] ^[Inline, [see](#config).]\n\n[^1]: Note.');
  assert.match(html, /<h1 id="doc-config" tabindex="-1">Config<\/h1>\n<h1 id="doc-config-1" tabindex="-1">Config<\/h1>/);
  assert.match(html, /<a href="#doc-config">Config<\/a>, <a href="#doc-config">setup<\/a>, <a href="#">top<\/a> and <a href="https:\/\/example.com\/#x">site<\/a>/);
  assert.match(html, /<sup class="footnote-ref"><a href="#doc-fn:1" id="doc-fnref:1">\[1\]<\/a><\/sup>/);
  assert.match(html, /<li id="doc-fn:1" class="footnote-item"><p>Note. <a href="#doc-fnref:1" class="footnote-backref">/);
  assert.match(html, /<li id="doc-fn:2" class="footnote-item"><p>Inline, <a href="#doc-config">see<\/a>\./);
  // A heading named after a footnote no longer shares its id.
  assert.match(createRenderer({ hljs, idPrefix: 'doc-' }).render('# fn1\n\nx[^1]\n\n[^1]: n'), /id="doc-fn1"[^]*id="doc-fn:1"/);

  // Two documents on one page share no id.
  const idsOf = (h) => [...h.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  const other = createRenderer({ hljs, idPrefix: 'other-' }).render('# Config\n\nx[^1]\n\n[^1]: n');
  assert.deepEqual(idsOf(html).filter((id) => idsOf(other).includes(id)), []);

  // Without it, ids are as they were.
  assert.match(createRenderer({ hljs }).render('# Config\n\nx[^1]\n\n[^1]: n'), /id="config"[^]*href="#fn1" id="fnref1"[^]*<li id="fn1"/);
  for (const bad of ['doc', '1doc-', 'a b-', '"x-', 'doc-"', 3]) {
    assert.throws(() => createRenderer({ hljs, idPrefix: bad }), TypeError, String(bad));
  }
});

test('identical headings are numbered as before', () => {
  assert.equal(render('# a\n# a\n# a-1\n# a\n# b'),
    '<h1 id="a" tabindex="-1">a</h1>\n<h1 id="a-1" tabindex="-1">a</h1>\n<h1 id="a-1-1" tabindex="-1">a-1</h1>\n' +
    '<h1 id="a-2" tabindex="-1">a</h1>\n<h1 id="b" tabindex="-1">b</h1>\n');
});

test('callout types named after Object.prototype members look like notes', () => {
  for (const type of ['__proto__', 'constructor', 'toString']) {
    assert.match(createRenderer({ hljs }).render(`> [!${type}]\n> x`), /^<div class="markdown-alert markdown-alert-note"[^]*<path d="M0 8a8/, type);
  }
});

test('a wikilink containing a line separator renders instead of throwing', () => {
  assert.equal(render('[[a\u2028b]] ![[c\u2029d]] [[e\u2028f|g]]'), '<p>a\u2028b <span class="markdown-embed">Embedded note: c\u2029d</span> g</p>\n');
});

test('math refuses macro definitions and very long formulas, and caps sizes', async () => {
  const md = await untrustedRenderer();
  assert.match(md.render('$\\def\\a{x}\\a$'), /<eq><span class="katex-error" title="Macro definitions aren&#039;t supported" style="color:#cc0000">\\def\\a\{x\}\\a<\/span><\/eq>/);
  assert.match(md.render('$$\\newcommand{\\b}{y}\\b$$'), /katex-error" title="Macro definitions/);
  assert.match(md.render('$\\\\\\let\\a b$'), /katex-error" title="Macro definitions/);
  // \verb\a\ ends at its second backslash, so the \def after it is a definition.
  assert.match(md.render('$\\verb\\a\\\\def\\x{QQ}\\x$'), /katex-error" title="Macro definitions/);
  assert.match(md.render(`$${'x'.repeat(8001)}$`), /katex-error" title="Formulas over 8000 characters aren&#039;t rendered"/);
  assert.doesNotMatch(md.render(`$${'x'.repeat(8000)}$`), /katex-error/);
  // A command that only starts like one isn't a definition.
  assert.doesNotMatch(md.render('$\\default$ $\\letter$'), /Macro definitions/);
  // The size, not counting the TeX that MathML's annotation carries.
  assert.doesNotMatch(md.render('$\\rule{100000em}{100000em}$').replace(/<annotation[^>]*>[^<]*<\/annotation>/g, ''), /100000em/);
  assert.doesNotMatch(md.render('$\\raisebox{60em}{x}$'), /-6\d(\.\d+)?em/);
  // An exception from KaTeX, such as nesting too deep for the stack, comes back as text.
  const throwing = createRenderer({ hljs, math: { katex: { renderToString() { throw new RangeError('too deep'); } } } });
  assert.equal(throwing.render('$x<y$'), '<p><eq>x&lt;y:too deep</eq></p>\n');
  assert.doesNotThrow(() => md.render(`$${'\\sqrt{'.repeat(1000)}x${'}'.repeat(1000)}$`));
  // KaTeX's output goes into the page as it is: $& and $$ in it aren't replacement patterns.
  assert.match(md.render('$\\text{\\$\\&}$'), /\$&amp;/);
  assert.doesNotMatch(md.render('$\\href{javascript:alert(1)}{x}$ $\\htmlId{x}{y}$'), /href="javascript|id="x"/);
});

test('math stops rendering once a document has made 10,000,000 characters of HTML', async () => {
  const md = await untrustedRenderer();
  // Without the budget, 120 KB of this is 15.9 MB of HTML.
  const source = '$x_y$ '.repeat(20000);
  const html = md.render(source);
  assert.ok(html.length < 11_000_000, `${html.length} characters`);
  assert.match(html, /^<p><eq><span class="katex">/);
  // Only the first formula past the budget says why.
  assert.equal((html.match(/<eq><span class="katex-error" title="The document&#039;s formulas reached their limit of 10,000,000 characters of HTML" style="color:#cc0000">x_y<\/span><\/eq>/g) ?? []).length, 1);
  assert.match(html, /<eq><span class="katex-error" style="color:#cc0000">x_y<\/span><\/eq><\/p>\n$/);

  // A host can change it. A formula whose HTML would take the document past it shows as its source too:
  // this matrix is over 4,000,000 characters of HTML.
  const { default: katex } = await import('katex');
  const matrix = `$$\\begin{smallmatrix}${'&'.repeat(7900)}\\end{smallmatrix}$$`;
  const capped = createRenderer({ hljs, math: { katex, maxHtml: 10_000 } });
  const small = capped.render(`$a$ $b$\n\n${matrix}\n\n$c$ $$d$$\n\n$$e$$ (1)`);
  assert.ok(small.length < 100_000, `${small.length} characters`);
  assert.equal((small.match(/class="katex"/g) ?? []).length, 2);
  assert.equal((small.match(/class="katex-error"/g) ?? []).length, 4);
  assert.equal((small.match(/reached their limit of 10,000 characters/g) ?? []).length, 1);
  // The budget starts again with each render, even when the env is reused or the tokens rendered twice.
  const env = {};
  capped.render(matrix, env);
  assert.doesNotMatch(capped.render('$x$', env), /katex-error/);
  const tokens = capped.parse(`${matrix}\n\n$x$`, {});
  for (let i = 0; i < 2; i++) assert.match(capped.renderer.render(tokens, capped.options), /^<section><eqn><span class="katex-error" title=/);
  const inline = capped.parseInline(`$x$ ${matrix} $y$`, {})[0].children;
  for (let i = 0; i < 2; i++) assert.match(capped.renderer.renderInline(inline, capped.options), /^<eq><span class="katex">[^]*title=[^]*>y<\/span><\/eq>$/);
  // A render a rule starts inside another spends the same budget.
  const nested = createRenderer({ hljs, math: { katex, maxHtml: 10_000 } });
  nested.renderer.rules.text = (tokens, idx) => {
    const { content } = tokens[idx];
    return content.includes('#') ? nested.renderInline(content.replace(/#/g, '$')) : content;
  };
  assert.match(nested.render(`${matrix}\n\n#z#`), /<p><eq><span class="katex-error" style="color:#cc0000">z<\/span><\/eq><\/p>/);
  // Past the budget, the HTML stays in proportion to the Markdown, as without math.
  const none = createRenderer({ hljs, math: { katex, maxHtml: 0 } });
  const short = '\\(x\\)'.repeat(100000);
  assert.ok(none.render(short).length < 15 * short.length);
  assert.match(none.render('$a$'), /katex-error/);
  assert.doesNotMatch(createRenderer({ hljs, math: { katex, maxHtml: Infinity } }).render(source), /katex-error/);
  for (const maxHtml of [-1, NaN, '100', null]) {
    assert.throws(() => createRenderer({ hljs, math: { katex, maxHtml } }), TypeError, String(maxHtml));
  }
});

test('math in a blockquote and with equation numbers renders as before', async () => {
  const md = await untrustedRenderer();
  const html = md.render('> $$\n> a\n> = b\n> $$\n\n$$c$$ (1)\n\n\\[d\\] (eq. 2)\n\n\\begin{aligned}e\\end{aligned}\n\nInline \\(f\\) and $g$, x$$h$$.');
  assert.equal((html.match(/<section><eqn>/g) ?? []).length, 3);
  assert.equal((html.match(/<section class="eqno"><eqn>/g) ?? []).length, 2);
  assert.match(html, /<span>\(1\)<\/span>[^]*<span>\(eq. 2\)<\/span>/);
  assert.equal((html.match(/<eq>/g) ?? []).length, 2);
  assert.doesNotMatch(html, /&gt;/);
  // A formula ends inside the quote it starts in.
  assert.match(md.render('> \\[x\n\nafter \\]'), /^<blockquote>\n<p>\[x<\/p>\n<\/blockquote>\n<p>after \]<\/p>/);
});

test('an equation number stands on the formula\'s last line; (a) on a later line stays text (#106)', async () => {
  const md = await untrustedRenderer();
  for (const [doc, text] of [
    ['$$\nx = 1\n$$\n\n(a) Show that x is one.', '<p>(a) Show that x is one.</p>'],
    ['$$x = 1$$\n\n(1) First item', '<p>(1) First item</p>'],
    ['\\[x = 1\\]\n\n(as Gauss showed) the rest', '<p>(as Gauss showed) the rest</p>'],
    ['$$\nx = 1\n$$\n(3)', '<p>(3)</p>'],
    ['\\[x = 1\\]\r\n(3) next line', '<p>(3) next line</p>'],
  ]) {
    const html = md.render(doc);
    assert.match(html, /^<section><eqn>/, doc);
    assert.ok(html.endsWith(`</eqn></section>${text}\n`), `${doc}: ${html.slice(-80)}`);
  }
  for (const [doc, number] of [
    ['$$E = mc^2$$ (1)', '(1)'],
    ['$$\nE = mc^2\n$$ (2)', '(2)'],
    ['$$E = mc^2$$\t(3)', '(3)'],
    ['\\[\nE = mc^2\n\\] (eq. 4)', '(eq. 4)'],
  ]) {
    assert.ok(md.render(doc).trimEnd().endsWith(`</eqn><span>${number}</span></section>`), doc);
  }
});

test('math parses as markdown-it-texmath did', async () => {
  const { default: katex } = await import('katex');
  const texmath = require('markdown-it-texmath');
  // md2pdf's math before #32: texmath with these options, and its $ rules again, taking a line break.
  const old = new MarkdownIt().use(texmath, {
    engine: katex, delimiters: ['brackets', 'dollars', 'beg_end'], outerSpace: true, katexOptions: { throwOnError: false, output: 'html' },
  });
  const pre = (src, _outerSpace, at) => at === 0 || /[\s(*_]/.test(src[at - 1]);
  const post = (src, _outerSpace, at) => at + 1 >= src.length || /[\s.,;:?!)*_]/.test(src[at + 1]);
  for (const rule of texmath.rules.dollars.inline) {
    old.inline.ruler.before('math_inline_double', `${rule.name}_wrapped`, texmath.inline({ ...rule, rex: new RegExp(rule.rex), pre, post }));
  }
  const now = new MarkdownIt().use(mathRules, { katex });
  const shape = (tokens) => tokens.map((t) => [t.type, t.tag, t.content, t.markup, t.info, t.map?.join(), t.nesting, t.children && shape(t.children)]);

  const pieces = ['$', '$', '$$', '\\(', '\\)', '\\[', '\\]', '\\begin{a}', '\\end{a}', '\\begin{ab}', '\\end{ab}', ' (1)', '(', ')',
    ' ', ' ', '\n', '\n', '\n\n', '> ', '\n> ', 'x', '1', '.', ',', '\\', '\\\\', '\t', String.fromCharCode(0x2028), '{', '}', '- ', '1. ',
    '[a](b)', '`', '*', '_', ':', '?', '!'];
  let seed = 32;
  // In 32-bit arithmetic, since a double product loses its low bits and the draw then repeats, and from the
  // high bits, which cycle slowest.
  const random = (n) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % n;
  const docs = [readFileSync(join(FIXTURES, 'sample.md'), 'utf8'), '> $$\n> a\n> $$', '$$x$$ (1)\n\n\\[y\\] (2)', 'x$$y$$ and 1$$2$$3',
    '$$\n1. a$$$$\nb$$', '\\begin{a}x\\end{a} (1)', '\\[x\\]\n (1)'];
  for (let i = 0; i < 20000; i++) docs.push(Array.from({ length: 1 + random(30) }, () => pieces[random(pieces.length)]).join(''));
  // The same tokens, except where texmath let a displayed formula that started in a quote run on past it.
  const formulaInQuote = (doc) => {
    let depth = 0;
    return old.parse(doc, {}).some((t) => {
      depth += t.type === 'blockquote_open' ? 1 : t.type === 'blockquote_close' ? -1 : 0;
      return depth > 0 && t.type.startsWith('math_block');
    });
  };
  // texmath's displayed formulas, each with the rest of the line after its own closing delimiter. That rest
  // may start with a $ or $$ (#128), so the closer is found from where the formula starts, not from the
  // line's end. An environment's content holds its own \begin and \end. A formula in a quote loses its >
  // markers from its content, but formulaInQuote has set those documents aside, and the pieces hold no \r.
  const delimiters = { '$$': ['$$', '$$'], '\\[': ['\\[', '\\]'] };
  const afterFormulas = (doc) =>
    old.parse(doc, {}).filter((t) => t.type.startsWith('math_block') && t.map).map((t) => {
      const [opener, closer] = delimiters[t.tag] ?? ['', ''];
      const formula = opener + t.content + closer;
      let line = 0;
      for (let i = 0; i < t.map[0]; i++) line = doc.indexOf('\n', line) + 1;
      const at = doc.indexOf(formula, line);
      assert.ok(at >= 0, `formula not found in ${JSON.stringify(doc)}`);
      const end = doc.indexOf('\n', at + formula.length);
      return { t, rest: doc.slice(at + formula.length, end < 0 ? undefined : end).trim() };
    });
  // Or where texmath took an equation number from a line after the formula's (#106).
  const numberBelow = (doc) =>
    afterFormulas(doc).some(({ t, rest }) => t.type === 'math_block_eqno' && !rest.startsWith(`(${t.info})`));
  // Or where texmath dropped the text after a displayed formula, or after its equation number (#52). Only an
  // eqno formula took the number: a (1) after an environment, or after a \[ formula holding a \[, was dropped.
  const textDropped = (doc) =>
    afterFormulas(doc).some(({ t, rest }) => (t.type === 'math_block_eqno' ? rest.slice(`(${t.info})`.length).trim() : rest) !== '');
  // Or where texmath's $ formula held a $ of its own (#94).
  const dollarInside = (doc) => {
    const holds = (tokens) =>
      tokens.some((t) => (t.type === 'math_inline' && t.markup === '$' && /(^|[^\\])\$/.test(t.content)) || (t.children && holds(t.children)));
    return holds(old.parse(doc, {}));
  };
  const differ = docs.filter((doc) => JSON.stringify(shape(old.parse(doc, {}))) !== JSON.stringify(shape(now.parse(doc, {}))));
  assert.deepEqual(differ.filter((doc) => !formulaInQuote(doc) && !numberBelow(doc) && !textDropped(doc) && !dollarInside(doc)), []);
  assert.ok(docs.length - differ.length > 19000, `${differ.length} of ${docs.length} differ`);
});

test('text after a displayed formula on its line stays in the output (#52)', async () => {
  const { default: katex } = await import('katex');
  const md = createRenderer({ hljs, math: { katex } });
  const words = (markdown) => md.render(markdown).replace(/<[^>]*>/g, ' ');
  for (const markdown of ['$$a$$$$b$$ and more text', '$$a$$ and more text', '\\[a\\] and more text', '\\begin{a}x\\end{a} and more text']) {
    assert.match(words(markdown), /and more text/, markdown);
  }
  // In a quote, after a formula that spans lines.
  assert.match(words('> $$\n> a\n> $$ and more text'), /and more text/);
  // A formula over several lines stays a block, in a quote or list or with a list-like line inside, and the
  // text after it follows as a paragraph.
  assert.match(md.render('$$\n- a\n$$ text\n'), /^<section><eqn>[^]*<\/section><p>text<\/p>\n$/);
  assert.match(md.render('$$\na\n\nb\n$$ text\n'), /^<section><eqn>[^]*<\/section><p>text<\/p>\n$/);
  assert.match(md.render('> $$\n> a\n> $$\n'), /^<blockquote>\n<section><eqn>/);
  assert.match(md.render('- $$\n  a\n  $$\n'), /<li>\n?<section><eqn>/);
  // Short tails, one ending in a backslash.
  assert.match(words('$$a$$ x'), / x\s*$/);
  assert.match(words('$$a$$ \\'), /\\\s*$/);
  // A formula alone on its line, or followed by an equation number, is still a displayed block.
  assert.match(md.render('$$a$$\n'), /^<section><eqn>/);
  assert.match(md.render('$$a$$ (1)\n'), /^<section class="eqno">/);
  assert.match(md.render('$$a$$   \n'), /^<section><eqn>/);
});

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

test('a formula can\'t draw outside an element that clips with contain: paint', async () => {
  const md = await untrustedRenderer();
  // Each reaches past the element's edge: left with a negative \kern, right, and a capped \rule. (A
  // raised box makes its line taller instead.)
  const formulas = md.render('$\\mathllap{\\kern{-10em}\\text{LEFT}}$\n\n$\\kern{25em}\\text{RIGHT}$\n\n$\\rule{100000em}{1em}$');
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = join(dir, 'clip.html');
    writeFileSync(html, `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(require.resolve('katex/dist/katex.min.css')).href}">
<style>body { margin: 0; } article { position: absolute; left: 200px; top: 300px; width: 400px; height: 450px; }</style>
</head><body><article class="markdown-body">${formulas}</article><script>
  // For each formula, the points outside the article where it's drawn.
  function hits() {
    const box = document.querySelector('article').getBoundingClientRect();
    const all = [...document.querySelectorAll('.katex')];
    const n = all.map(() => 0);
    for (let x = 4; x < innerWidth; x += 8) for (let y = 4; y < innerHeight; y += 8) {
      if (x >= box.left && x < box.right && y >= box.top && y < box.bottom) continue;
      const formula = document.elementFromPoint(x, y)?.closest('.katex');
      if (formula) n[all.indexOf(formula)]++;
    }
    return n;
  }
  const unclipped = hits();
  document.querySelector('article').style.contain = 'paint';
  window.probeOut = { unclipped, clipped: hits() };
</script></body></html>`);
    const { unclipped, clipped } = probeInChrome(html, dir);
    // Without the clip each formula reaches outside, so the check can see it.
    assert.equal(unclipped.length, 3);
    assert.ok(unclipped.every((n) => n > 0), `unclipped: ${unclipped}`);
    assert.deepEqual(clipped, [0, 0, 0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a callout marker line with a line separator stays a quote, as before', () => {
  assert.match(render(`> [!note] Title${String.fromCharCode(0x2028)}more\n> body`), /^<blockquote>/);
});

test('titleOf skips an empty title: line', () => {
  assert.equal(titleOf('---\ntitle:\ntitle: Foo\n---\nNo heading', 'stem'), 'Foo');
});

test('Markdown rendered as the README says gives the page no script, foreign ids or unsafe links', async () => {
  const md = await untrustedRenderer();
  await poisonHostPlugins();
  const attacks = [
    '- [ ] <img src=x onerror=alert(1)>',
    '<script>alert(1)</script> <img src=x onerror=alert(1)> <a href="javascript:alert(1)">x</a> <form><input name=y></form>',
    '[x](javascript:alert(1)) ![x](javascript:alert(1)) <javascript:alert(1)> [d](data:text/html,x) [v](vbscript:x)',
    '# config\n\n# name\n\n# location\n\nx[^1] ^[inline [y](#config)]\n\n[^1]: n',
    '> [!__proto__]\n> x\n\n> [!note]" onmouseover="x\n> y',
    '[[#<b>]] ![[a.png|1" onerror="x]] ![[x" onerror=".png]] ![[javascript:alert(1).png]]',
    '```"onx=1 name=z\ncode\n```',
    '$\\href{javascript:alert(1)}{x}$ $\\htmlId{x}{y}$ $\\includegraphics{x.png}$ $\\url{javascript:x}$ $$\\def\\a{b}\\a$$ $\\htmlStyle{color:red}{s}$',
    '$\\fcolorbox{red}{blue}{x} \\colorbox{x}{y} \\Huge\\raisebox{30em}{x}$ $\\text{</annotation><img src=x onerror=alert(1)>}$',
    '[top](#) [same](#config) :smile: | a |\n|---|\n| b |',
  ].map((doc) => md.render(doc)).join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = join(dir, 'attacks.html');
    writeFileSync(html, `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><article class="markdown-body"></article><script>
  const article = document.querySelector('article');
  article.innerHTML = ${JSON.stringify(attacks).replace(/</g, '\\u003c')};
  const TAGS = new Set(['A', 'BLOCKQUOTE', 'CODE', 'DIV', 'EM', 'EQ', 'EQN', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'IMG', 'INPUT', 'LABEL', 'LI', 'OL', 'P', 'PATH', 'PRE', 'SECTION', 'SPAN', 'STRONG', 'SUP', 'SVG', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL']);
  const MATHML = new Set(['ANNOTATION', 'MATH', 'MENCLOSE', 'MFRAC', 'MI', 'MLABELEDTR', 'MN', 'MO', 'MOVER', 'MPADDED', 'MPHANTOM', 'MROOT', 'MROW', 'MSPACE', 'MSQRT', 'MSTYLE', 'MSUB', 'MSUBSUP', 'MSUP', 'MTABLE', 'MTD', 'MTEXT', 'MTR', 'MUNDER', 'MUNDEROVER', 'SEMANTICS']);
  const problems = [];
  for (const el of article.querySelectorAll('*')) {
    const tag = el.tagName.toUpperCase();
    // KaTeX's MathML, hidden from sight in its own span.
    const mathml = el.namespaceURI === 'http://www.w3.org/1998/Math/MathML' && MATHML.has(tag) && el.closest('.katex > .katex-mathml');
    if (!TAGS.has(tag) && !mathml) problems.push('element ' + tag);
    for (const { name, value } of el.attributes) {
      if (/^on/i.test(name) || ['name', 'formaction', 'srcdoc'].includes(name)) problems.push(tag + ' ' + name);
      if (name === 'id' && !value.startsWith('doc-')) problems.push('id ' + value);
      if (name === 'style' && !el.closest('.katex, .katex-error')) problems.push('style on ' + tag);
      if (/^(xlink:)?href$/.test(name) && !/^(#$|#doc-|https?:|mailto:)/.test(value)) problems.push(name + ' ' + value);
      if (name === 'src' && /^\\s*(javascript|data|vbscript):/i.test(value)) problems.push('src ' + value);
    }
    if (tag === 'INPUT' && !(el.type === 'checkbox' && el.disabled)) problems.push('input ' + el.outerHTML);
  }
  window.probeOut = { problems, elements: article.querySelectorAll('*').length, globals: ['config', 'name', 'location'].filter((k) => window[k] instanceof Element) };
</script></body></html>`);
    const { problems, elements, globals } = probeInChrome(html, dir);
    assert.ok(elements > 50, `rendered ${elements} elements`);
    assert.deepEqual(problems, []);
    assert.deepEqual(globals, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cssString escapes what would end the string or the <style> element', () => {
  assert.equal(cssString('plain'), '"plain"');
  assert.equal(cssString('say "hi" \\ bye'), '"say \\"hi\\" \\\\ bye"');
  assert.equal(cssString('a</style>b'), '"a\\3c /style>b"');
  assert.equal(cssString('one\ntwo\rthree'), '"one\\a two\\d three"');
});

test('--list-styles marks github as the default when no config exists', () => {
  rmSync(CONFIG, { force: true });
  const r = run('--list-styles');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^\* github$/m);
  // Exactly STYLE_NAMES, so a new style can't miss the tests that run once per style.
  assert.deepEqual(r.stdout.match(/^. (\S+)$/gm).map((line) => line.slice(2)).sort(), [...STYLE_NAMES].sort());
});

test('--set-style changes the default used for conversions', () => {
  rmSync(CONFIG, { force: true });
  assert.equal(run('--set-style', 'classic').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG, 'utf8')), { style: 'classic' });
  assert.match(run('--list-styles').stdout, /^\* classic$/m);

  const dir = workspace();
  run('--html', join(dir, 'sample.md'));
  assert.match(readFileSync(join(dir, 'sample.html'), 'utf8'), /Iowan Old Style/);

  // An explicit -s still wins over the default.
  run('--html', '-s', 'github', join(dir, 'sample.md'));
  assert.doesNotMatch(readFileSync(join(dir, 'sample.html'), 'utf8'), /Iowan Old Style/);
  rmSync(CONFIG, { force: true });
});

test('--set-style rejects an unknown style and leaves the config alone', () => {
  rmSync(CONFIG, { force: true });
  const r = run('--set-style', 'bogus');
  assert.equal(r.status, 2);
  assert.ok(!existsSync(CONFIG));
});

test('--set-style rejects a name every object inherits (#103)', () => {
  rmSync(CONFIG, { force: true });
  const r = run('--set-style', 'toString');
  assert.equal(r.status, 2);
  assert.ok(!existsSync(CONFIG));
});

test('a config that names an inherited property, or isn\'t an object, falls back with a warning (#103)', () => {
  const dir = workspace();
  try {
    writeFileSync(CONFIG, '{"style":"constructor"}');
    let r = run(join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /config style "constructor" no longer exists; using github/);
    for (const json of ['null', '[]', '"classic"', '7']) {
      writeFileSync(CONFIG, json);
      r = run('--list-styles');
      assert.equal(r.status, 0, json);
      assert.match(r.stderr, /^md2pdf: ignoring unreadable config .*: not a JSON object\n$/);
      assert.match(r.stdout, /^\* github$/m);
    }
  } finally {
    rmSync(CONFIG, { force: true });
  }
});

// Runs the Quick Action's script with a stand-in md2pdf that prints `stderr`, then the path of a PDF if
// `ok`, and with stand-ins for open and osascript. Returns the arguments each of those was called with.
function quickAction({ stderr, ok }, files) {
  const home = mkdtempSync(join(tmpdir(), 'md2pdf-home-'));
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  const script = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  script('md2pdf', `printf '%s\\n' ${stderr.map((line) => `"${line}"`).join(' ')} >&2\n${ok ? 'echo "${1%.md}.pdf"' : 'exit 1'}`);
  for (const name of ['open', 'osascript']) script(name, `printf '%s\\n' "$@" >> "${home}/${name}.log"`);
  const r = spawnSync('/bin/zsh', [join(ROOT, 'quick-action', 'convert.sh'), ...files], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(r.status, 0, r.stderr);
  const log = (name) => (existsSync(join(home, `${name}.log`)) ? readFileSync(join(home, `${name}.log`), 'utf8') : '');
  return { opened: log('open'), notified: log('osascript') };
}

test('the Quick Action opens the PDF of a conversion that printed a warning (#104)', { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  const warning = 'md2pdf: config style $1 no longer exists; using github';
  let r = quickAction({ stderr: [warning], ok: true }, ['/docs/my note.md']);
  assert.equal(r.opened, '/docs/my note.pdf\n');
  assert.equal(r.notified, '');
  r = quickAction({ stderr: [warning], ok: true }, ['/docs/a.md', '/docs/b.md']);
  assert.equal(r.opened, '');
  assert.match(r.notified, /^Created 2 PDFs$/m);
});

test('the Quick Action shows the error of a failed conversion, not the warnings before it (#104)', { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  const r = quickAction({ stderr: ['md2pdf: a warning', 'md2pdf: $1: No such file: $1'], ok: false }, ['/docs/[gone]*.md']);
  assert.equal(r.opened, '');
  assert.match(r.notified, /^md2pdf: 1 failed$/m);
  assert.match(r.notified, /^\[gone\]\*\.md: No such file: \/docs\/\[gone\]\*\.md$/m);
  assert.doesNotMatch(r.notified, /a warning/);
});

test("the Quick Action shows only an error's first line, not the details below it (#121)", { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  const r = quickAction({
    stderr: [
      'md2pdf: $1: Chrome quit before printing (exit 1). It may be updating; try again in a moment.',
      '  If it keeps failing, set CHROME_PATH to a different Chrome-based browser.',
      '  Chrome: /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      "  Chrome's output:",
      '    [1129/120000.1:ERROR:something] boom',
    ],
    ok: false,
  }, ['/docs/note.md']);
  assert.match(r.notified, /^md2pdf: 1 failed\nnote\.md: Chrome quit before printing \(exit 1\)\. It may be updating; try again in a moment\.\n$/m);
  assert.doesNotMatch(r.notified, /CHROME_PATH|Chrome:|boom/);
});

// Runs md2pdf as if only `apps` (paths under /Applications or ~/Applications) were installed, with HOME set to
// `home`, which also holds the temp folders md2pdf leaves when it exits early. Instead of starting Chrome,
// md2pdf prints "chose <program>" and exits 3.
function chooseChrome(home, apps) {
  const hook =
    "import fs from 'node:fs'; import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module';" +
    `const apps = new Set(${JSON.stringify(apps)}); const real = fs.existsSync;` +
    `fs.existsSync = (p) => (/\\/Applications\\//.test(String(p)) ? apps.has(String(p)) : real(p));` +
    "cp.spawn = (program) => { process.stderr.write('chose ' + program + '\\n'); process.exit(3); };" +
    'syncBuiltinESMExports();';
  const env = { ...process.env, HOME: home, TMPDIR: home };
  delete env.CHROME_PATH;
  return spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(hook)}`, CLI, join(FIXTURES, 'sample.md')], {
    encoding: 'utf8',
    env,
  });
}

test('md2pdf finds a browser in ~/Applications, preferring /Applications only for the same browser (#146)', () => {
  const home = mkdtempSync(join(tmpdir(), 'md2pdf-home-'));
  const program = (folder, app) => join(folder, `${app}.app/Contents/MacOS/${app}`);
  const mine = (app) => program(join(home, 'Applications'), app);
  const chosen = (apps) => {
    const r = chooseChrome(home, apps);
    assert.equal(r.status, 3, r.stderr);
    return r.stderr.match(/^chose (.*)$/m)[1];
  };
  try {
    // Only in ~/Applications, for each browser md2pdf looks for.
    for (const app of ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome Canary']) {
      assert.equal(chosen([mine(app)]), mine(app));
    }
    // The same browser in both folders: /Applications wins.
    assert.equal(chosen([program('/Applications', 'Google Chrome'), mine('Google Chrome')]), program('/Applications', 'Google Chrome'));
    // A browser md2pdf prefers wins from ~/Applications over one it prefers less in /Applications.
    assert.equal(chosen([program('/Applications', 'Microsoft Edge'), mine('Google Chrome')]), mine('Google Chrome'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("with no Chrome, the first line says to install it, and only the details mention CHROME_PATH (#137)", { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  // Nothing in /Applications or ~/Applications, as on a Mac without Chrome.
  const home = mkdtempSync(join(tmpdir(), 'md2pdf-home-'));
  let cli;
  try {
    cli = chooseChrome(home, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  assert.equal(cli.status, 1);
  assert.equal(
    cli.stderr,
    "md2pdf: Couldn't find Chrome in Applications. Install Google Chrome there.\n" +
      '  md2pdf looks in /Applications and ~/Applications for Google Chrome, Chromium, Microsoft Edge, Brave Browser or Google Chrome Canary.\n' +
      '  To use a browser installed elsewhere, set CHROME_PATH to the program inside its app:\n' +
      '    CHROME_PATH="/path/to/Google Chrome.app/Contents/MacOS/Google Chrome" md2pdf notes.md\n',
  );
  const r = quickAction({ stderr: cli.stderr.trimEnd().split('\n'), ok: false }, ['/docs/note.md']);
  assert.match(r.notified, /^md2pdf: 1 failed\nnote\.md: Couldn't find Chrome in Applications\. Install Google Chrome there\.\n$/m);
  assert.doesNotMatch(r.notified, /CHROME_PATH/);
});

// install.sh's lines that point the workflow at convert.sh, run on a copy of the workflow as if md2pdf
// were in `root`. Returns the command the Quick Action would then run.
function installedCommand(root) {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-install-'));
  cpSync(join(ROOT, 'quick-action', 'Convert to PDF.workflow'), join(dir, 'w.workflow'), { recursive: true });
  const lines = readFileSync(join(ROOT, 'install.sh'), 'utf8').split('\n').filter((line) => /^script_path=|__CONVERT_SCRIPT__\|/.test(line));
  assert.ok(lines.length >= 2 && lines.at(-1).includes('sed'), lines.join('\n'));
  const r = spawnSync('/bin/zsh', ['-c', ['set -eu', ...lines].join('\n')], { encoding: 'utf8', env: { ...process.env, ROOT: root, WORKFLOW: join(dir, 'w.workflow') } });
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(join(dir, 'w.workflow', 'Contents', 'document.wflow'), 'utf8').match(/<string>(exec [^<]*)<\/string>/)[1];
}

test('install.sh points the Quick Action at convert.sh from a folder with & in its path (#104)', { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  assert.equal(installedCommand('/Users/x/md2pdf'), 'exec "/Users/x/md2pdf/quick-action/convert.sh" "$@"');
  assert.equal(installedCommand('/Users/x/R&D/md2pdf'), 'exec "/Users/x/R&amp;D/md2pdf/quick-action/convert.sh" "$@"');
  assert.equal(installedCommand('/Users/x/a\\b|c & d'), 'exec "/Users/x/a\\b|c &amp; d/quick-action/convert.sh" "$@"');
});


// A home folder for uninstall.sh, in the suite's temp folder and with a space in its name, holding what
// install.sh installs.
function uninstallHome() {
  const home = mkdtempSync(join(tmpdir(), 'md2pdf home '));
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'md2pdf'), '');
  mkdirSync(join(home, 'Library', 'Services', 'Convert to PDF.workflow', 'Contents'), { recursive: true });
  return home;
}
const saveStyle = (dir, name = 'config.json') => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), '{"style":"classic"}\n');
  return join(dir, name);
};
const PBS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>NSServicesStatus</key><dict>
<key>(null) - Convert to PDF - runWorkflowAsService</key><dict><key>key_equivalent</key><string>@~^p</string></dict>
<key>(null) - Other Service - runWorkflowAsService</key><dict/>
</dict></dict></plist>
`;

// Runs uninstall.sh with HOME set to `home`. The environment is built from scratch, never from process.env:
// an XDG_CONFIG_HOME or ZDOTDIR from the shell running the tests would point the script at the real config.
// The real `defaults` edits the real Services prefs whatever HOME says, so a stand-in comes first on PATH,
// and pbs, which the script runs by its absolute path, is swapped for a stand-in in a copy of the script.
function uninstall(home, env = {}, cwd = home, { exportFails = false } = {}) {
  for (const path of [home, cwd, ...Object.values(env)]) {
    if (path) assert.ok((path.startsWith('/') ? join(path) : join(cwd, path)).startsWith(`${SUITE_TMP}/`), path);
  }
  const stubs = mkdtempSync(join(tmpdir(), 'md2pdf-stubs-'));
  writeFileSync(join(stubs, 'pbs.plist'), PBS_PLIST);
  const stub = (name, body) => writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('defaults', `printf '%s\\n' "$*" >> '${stubs}/defaults.log'
case "$1 $2" in
  'export pbs') ${exportFails ? 'exit 1' : `cp '${stubs}/pbs.plist' "$3"`} ;;
  'import pbs') cp "$3" '${stubs}/imported.plist' ;;
  *) exit 1 ;;
esac`);
  stub('pbs', `printf '%s\\n' "$*" >> '${stubs}/pbs.log'`);
  const source = readFileSync(join(ROOT, 'uninstall.sh'), 'utf8');
  const script = source.replaceAll('/System/Library/CoreServices/pbs', join(stubs, 'pbs'));
  assert.notEqual(script, source);
  // A backstop: no path from the root in the script but these. It can't catch every way out of HOME.
  const allowed = [join(stubs, 'pbs'), '2>/dev/null', '${TMPDIR:-/tmp}/', '!= /*', '== /*', '== / ]]'];
  const rest = allowed.reduce((text, path) => text.replaceAll(path, ''), script.split('\n').slice(1).join('\n'));
  assert.doesNotMatch(rest, /(^|[^\w.$~])\//m);
  writeFileSync(join(stubs, 'uninstall.sh'), script);
  const childEnv = { HOME: home, PATH: `${stubs}:/usr/bin:/bin`, TMPDIR: SUITE_TMP, ...env };
  const which = spawnSync('/bin/zsh', ['-f', '-c', 'whence -p defaults'], { encoding: 'utf8', env: childEnv, cwd });
  assert.equal(which.stdout, `${join(stubs, 'defaults')}\n`);
  const r = spawnSync('/bin/zsh', ['-f', join(stubs, 'uninstall.sh')], { encoding: 'utf8', env: childEnv, cwd });
  const log = (name) => (existsSync(join(stubs, name)) ? readFileSync(join(stubs, name), 'utf8') : '');
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, defaults: log('defaults.log'), pbs: log('pbs.log'), imported: log('imported.plist') };
}
const zsh = { skip: !existsSync('/bin/zsh') && 'needs zsh' };

test('uninstall.sh removes the launcher, the Quick Action, its shortcut and the saved style (#104)', zsh, () => {
  const home = uninstallHome();
  const config = saveStyle(join(home, '.config', 'md2pdf'));
  const r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(join(home, '.local', 'bin', 'md2pdf')));
  assert.ok(!existsSync(join(home, 'Library', 'Services', 'Convert to PDF.workflow')));
  assert.ok(!existsSync(join(home, '.config', 'md2pdf')));
  assert.ok(existsSync(join(home, '.config')));
  assert.equal(r.stdout, `Removed ${config}\nmd2pdf uninstalled.\n`);
  assert.match(r.defaults, /^export pbs (.+)\nimport pbs \1\n$/);
  assert.ok(r.defaults.startsWith(`export pbs ${SUITE_TMP}/`), r.defaults);
  assert.doesNotMatch(r.imported, /Convert to PDF/);
  assert.match(r.imported, /Other Service/);
  assert.equal(r.pbs, '-update\n');
  assert.deepEqual(readdirSync(SUITE_TMP).filter((name) => name.startsWith('md2pdf-pbs')), []);

  const again = uninstall(home);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, 'md2pdf uninstalled.\n');
});

test('uninstall.sh removes only config.json, never anything else in its folder (#104)', zsh, () => {
  let home = uninstallHome();
  let dir = join(home, '.config', 'md2pdf');
  const config = saveStyle(dir);
  writeFileSync(join(dir, 'notes.txt'), 'mine');
  let r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(config));
  assert.equal(readFileSync(join(dir, 'notes.txt'), 'utf8'), 'mine');

  // A config.json that isn't a file is kept, with what's in it.
  home = uninstallHome();
  dir = join(home, '.config', 'md2pdf', 'config.json');
  saveStyle(dir, 'inside.json');
  r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, 'inside.json')));
  assert.equal(r.stdout, `Kept ${dir}: not a file\nmd2pdf uninstalled.\n`);

  // A config.json that is a link goes, and what it links to stays.
  home = uninstallHome();
  const target = saveStyle(join(home, 'dotfiles'), 'style.json');
  mkdirSync(join(home, '.config', 'md2pdf'), { recursive: true });
  symlinkSync(target, join(home, '.config', 'md2pdf', 'config.json'));
  r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(join(home, '.config', 'md2pdf')));
  assert.equal(readFileSync(target, 'utf8'), '{"style":"classic"}\n');

  // Through a linked md2pdf folder, only config.json goes; the link stays.
  home = uninstallHome();
  const linked = mkdtempSync(join(tmpdir(), 'md2pdf-linked-'));
  saveStyle(linked);
  mkdirSync(join(home, '.config'));
  symlinkSync(linked, join(home, '.config', 'md2pdf'));
  r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(linked), []);
  assert.deepEqual(readdirSync(join(home, '.config')), ['md2pdf']);

  // Through a linked ~/.config, as a dotfiles manager makes, only config.json goes.
  home = uninstallHome();
  const dotfiles = mkdtempSync(join(tmpdir(), 'md2pdf-dotfiles-'));
  saveStyle(join(dotfiles, 'md2pdf'));
  writeFileSync(join(dotfiles, 'other.conf'), 'mine');
  symlinkSync(dotfiles, join(home, '.config'));
  r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(dotfiles), ['other.conf']);
});

test('uninstall.sh removes the saved style from XDG_CONFIG_HOME and ~/.config (#104)', zsh, () => {
  let home = uninstallHome();
  const xdg = mkdtempSync(join(tmpdir(), 'md2pdf xdg '));
  const xdgConfig = saveStyle(join(xdg, 'md2pdf'));
  let config = saveStyle(join(home, '.config', 'md2pdf'));
  let r = uninstall(home, { XDG_CONFIG_HOME: xdg });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(xdg), []);
  assert.ok(!existsSync(config));
  assert.equal(r.stdout, `Removed ${xdgConfig}\nRemoved ${config}\nmd2pdf uninstalled.\n`);

  // Empty counts as unset, as in the CLI.
  config = saveStyle(join(home, '.config', 'md2pdf'));
  r = uninstall(home, { XDG_CONFIG_HOME: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Removed ${config}\nmd2pdf uninstalled.\n`);

  // ~/.config named twice, however it's spelled, is cleaned once.
  const kept = join(home, '.config', 'md2pdf', 'config.json');
  mkdirSync(kept, { recursive: true });
  r = uninstall(home, { XDG_CONFIG_HOME: `${home}/.config/` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Kept ${kept}: not a file\nmd2pdf uninstalled.\n`);

  // A relative XDG_CONFIG_HOME names no one folder, so it's skipped.
  home = uninstallHome();
  const cwd = mkdtempSync(join(tmpdir(), 'md2pdf-cwd-'));
  const relative = saveStyle(join(cwd, 'rel', 'md2pdf'));
  r = uninstall(home, { XDG_CONFIG_HOME: 'rel' }, cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(relative));
  assert.match(r.stdout, /^Skipped XDG_CONFIG_HOME \(rel\): not an absolute path$/m);
});

test('uninstall.sh keeps a config file named by MD2PDF_CONFIG, unless it is the standard one (#104)', zsh, () => {
  let home = uninstallHome();
  const mine = saveStyle(join(home, '.config', 'md2pdf'), 'mine.json');
  let config = saveStyle(join(home, '.config', 'md2pdf'));
  let r = uninstall(home, { MD2PDF_CONFIG: mine });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(mine));
  assert.equal(r.stdout, `Removed ${config}\nKept ${mine} (set by MD2PDF_CONFIG)\nmd2pdf uninstalled.\n`);

  home = uninstallHome();
  config = saveStyle(join(home, '.config', 'md2pdf'));
  r = uninstall(home, { MD2PDF_CONFIG: config });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Removed ${config}\nmd2pdf uninstalled.\n`);
});

test('uninstall.sh removes nothing when HOME is not an absolute path to a folder (#104)', zsh, () => {
  const cwd = mkdtempSync(join(tmpdir(), 'md2pdf-cwd-'));
  const config = saveStyle(join(cwd, 'home', '.config', 'md2pdf'));
  writeFileSync(join(cwd, 'file'), '');
  for (const home of ['home', join(cwd, 'file'), join(cwd, 'gone')]) {
    const r = uninstall(home, {}, cwd);
    assert.ok(existsSync(config), home);
    assert.equal(r.defaults, '', home);
    assert.equal(r.status, 1, home);
    assert.equal(r.stderr, `uninstall.sh: HOME (${home}) isn't a home folder; nothing removed.\n`);
  }
});

test('uninstall.sh says so when it can\'t read the shortcut (#104)', zsh, () => {
  const r = uninstall(uninstallHome(), {}, undefined, { exportFails: true });
  assert.match(r.defaults, /^export pbs .+\n$/);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "Kept the keyboard shortcut: couldn't read the Services preferences\nmd2pdf uninstalled, except what's listed above.\n");
});

test('uninstall.sh carries on past a file it can\'t remove, then says so (#104)', zsh, () => {
  const home = uninstallHome();
  const dir = join(home, '.config', 'md2pdf');
  const config = saveStyle(dir);
  chmodSync(dir, 0o555);
  try {
    const r = uninstall(home);
    assert.ok(existsSync(config));
    assert.ok(!existsSync(join(home, 'Library', 'Services', 'Convert to PDF.workflow')));
    assert.match(r.defaults, /^export pbs (.+)\nimport pbs \1\n$/);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /config\.json: Permission denied\n/);
    assert.match(r.stderr, /^md2pdf uninstalled, except what's listed above\.$/m);
    assert.equal(r.stdout, '');
  } finally {
    chmodSync(dir, 0o755);
  }
});
