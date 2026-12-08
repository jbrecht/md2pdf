// What the end-to-end tests share: the CLI and Chrome runners, temp folders, documents and probes.
// Each test/*.test.js file imports what it uses; test/run.js runs the files.

import { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, existsSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import hljs from 'highlight.js';
import { createRenderer } from '../lib/render.js';
import { rewriteUrls } from '../lib/css.js';
import { retrySummary } from './retry-summary.js';

export { retrySummary };

export const require = createRequire(import.meta.url);

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = join(ROOT, 'bin', 'md2pdf.js');
export const FIXTURES = join(ROOT, 'test', 'fixtures');

// Every temp folder a test file and the processes it starts make goes in one folder of the file's own,
// removed when the file's process exits, pass or fail, so a test that forgets its own leaves nothing behind.
export const SUITE_TMP = mkdtempSync(join(tmpdir(), 'md2pdf-suite-'));
process.env.TMPDIR = SUITE_TMP;
process.on('exit', () => rmSync(SUITE_TMP, { recursive: true, force: true, maxRetries: 3 }));

// Point every run at a throwaway config so tests never touch the real default style.
export const CONFIG = join(mkdtempSync(join(tmpdir(), 'md2pdf-config-')), 'config.json');
process.env.MD2PDF_CONFIG = CONFIG;

// Longer than the CLI gives Chrome for one document, so a run() that hangs fails its test instead of
// stalling the suite. SIGTERM lets the CLI stop its Chrome and remove its temp folders.
const CLI_TIMEOUT = 120_000;

// A Chrome launch sometimes aborts mid-suite with dyld unable to load Chrome's framework, which says
// nothing about the change under test. Such a run is tried once more, and the suite ends by naming the
// tests it happened in. Only that signature is retried: a Chrome that quits for any other reason fails
// its test at once.
export const retried = [];
let currentTest = '';
beforeEach((t) => {
  currentTest = t.name;
});
// True for a result of the CLI or of Chrome itself, as spawnSync returns it.
const lostFramework = (r) =>
  (r.signal === 'SIGABRT' || /Chrome quit before printing \(stopped by SIGABRT\)/.test(r.stderr ?? '')) &&
  /Library not loaded: .*Framework/.test(r.stderr ?? '');
const RETRY_PAUSE = 2000;
// Under test/run.js, which runs the files at once, each hands its list to the runner, which prints one
// summary for them all.
process.on('exit', () => {
  if (!process.env.MD2PDF_TEST_RETRIED) process.stdout.write(retrySummary(retried));
  else if (retried.length) appendFileSync(process.env.MD2PDF_TEST_RETRIED, retried.map((name) => `${name}\n`).join(''));
});
export function retryLostFramework(attempt) {
  const r = attempt();
  if (!lostFramework(r)) return r;
  retried.push(currentTest);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_PAUSE);
  return attempt();
}
export const run = (...args) => retryLostFramework(() => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: CLI_TIMEOUT }));
// run() with --html, for a test that reads only the page --html writes and never the PDF. The CLI writes
// that page before it starts Chrome, so a stand-in that prints an empty PDF leaves it as it was, and saves
// a Chrome launch.
let noPrintChrome;
export const runHtml = (...args) => {
  if (!noPrintChrome) {
    noPrintChrome = join(mkdtempSync(join(tmpdir(), 'md2pdf-test-')), 'chrome');
    writeFileSync(noPrintChrome, `#!/bin/sh\nfor a; do case "$a" in --print-to-pdf=*) printf '%%PDF-1.4\\n' > "\${a#--print-to-pdf=}" ;; esac; done\n`, { mode: 0o755 });
  }
  return spawnSync(process.execPath, [CLI, '--html', ...args], { encoding: 'utf8', timeout: CLI_TIMEOUT, env: { ...process.env, CHROME_PATH: noPrintChrome } });
};
// Prints `input` through Chrome and checks the PDF has a page, then checks runHtml writes the page a real
// print writes, as the tests that use runHtml take on trust.
export function printsLikeRunHtml(input, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const page = (runner, sub) => {
      mkdirSync(join(dir, sub));
      const r = runner(...args, '-o', join(dir, sub, 'doc.pdf'), input);
      assert.equal(r.status, 0, r.stderr);
      return readFileSync(join(dir, sub, 'doc.html'), 'utf8');
    };
    const printed = page((...a) => run('--html', ...a), 'chrome');
    assert.ok(pageCount(join(dir, 'chrome', 'doc.pdf')) >= 1, `${input}: no page`);
    assert.equal(page(runHtml, 'stand-in'), printed, `${input}: runHtml wrote another page`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
// run() for a test that must keep answering while the CLI runs, as one serving it files does.
export async function runAsync(...args) {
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
export function contrast(a, b) {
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
export const pageCount = (pdf) => readFileSync(pdf, 'latin1').match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
// The PostScript names of the fonts a PDF embeds, without their subset prefix (AAAAAA+).
export const pdfFonts = (pdf) => [...new Set([...readFileSync(pdf, 'latin1').matchAll(/\/BaseFont\s*\/(?:[A-Z]{6}\+)?([^\s/<>[\]()]+)/g)].map((m) => m[1]))];

export function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  copyFileSync(join(FIXTURES, 'sample.md'), join(dir, 'sample.md'));
  mkdirSync(join(dir, 'images'));
  copyFileSync(join(FIXTURES, 'images', 'bar.png'), join(dir, 'images', 'bar.png'));
  return dir;
}

// A document with every kind of block whose spacing a style sets.
export const SPACING_DOC = `# Title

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
export function probeInChrome(htmlFile, dir, { afterLoad = false } = {}) {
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
export function computedSpacing(htmlFile, dir) {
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

export const STYLE_NAMES = ['github', 'classic', 'academic', 'modern', 'report', 'resume', 'worksheet', 'gothic', 'sandwake', 'elvish', 'cyberpunk', 'newspaper', 'fiendish', 'wanted', 'letter', 'spellbook', 'cipher', 'case-files'];

// The CSS a page loads to show a style on screen, without its print rules.
export const screenCss = (style) =>
  [...(style === 'github' ? [require.resolve('github-markdown-css/github-markdown-light.css')] : []), join(ROOT, 'styles', `${style}.css`)]
    .map((f) => rewriteUrls(readFileSync(f, 'utf8'), (ref) => new URL(ref, pathToFileURL(f)).href))
    .join('\n');

// Rendered HTML with every element and class the styles target: code with highlighting, callouts,
// footnotes, task lists, tables, headings of every level.
export const allFeaturesHtml = () => {
  const md = createRenderer({ hljs });
  return [readFileSync(join(FIXTURES, 'sample.md'), 'utf8'), readFileSync(join(FIXTURES, 'callouts.md'), 'utf8'), SPACING_DOC]
    .map((doc) => md.render(doc))
    .join('\n');
};

// Every computed property of an element and its pseudo-elements, one per line, leaving out the
// properties in `skip`. Of the custom properties, only those in `vars`: an overridden variable is
// inherited by every element under it, so listing them all would show a change even if no rule used it.
// Runs in the page.
export const SIGNATURE_JS = `
  function signature(el, vars, skip = []) {
    return [null, '::before', '::after', '::marker'].flatMap((pseudo) => {
      const s = getComputedStyle(el, pseudo);
      return [...[...s].filter((name) => !name.startsWith('--')), ...vars]
        .filter((name) => !skip.includes(name))
        .map((name) => (pseudo ?? '') + ' ' + name + ': ' + s.getPropertyValue(name));
    }).join('\\n');
  }`;


// The printed column's width in px: the paper's width less the style's side margins, or `margins`'.
const PAPER_WIDTH = { Letter: 8.5 * 96, A4: (210 / 25.4) * 96 };
export const printedColumn = (size, margins) => {
  const [, right = margins.split(' ')[0], , left = right] = margins.split(' ');
  return PAPER_WIDTH[size] - (parseFloat(left) + parseFloat(right)) * 96;
};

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
export const DETAILS_DOC = `<details><summary>Show the proof</summary>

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
export const DETAILS_SPACING = `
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

// A stylesheet in a folder of its own, away from the Markdown, with the test fonts in fonts/ beside it.
export function stylesheetWithFonts(css) {
  const dir = join(mkdtempSync(join(tmpdir(), 'md2pdf-css-')), 'My Styles é');
  cpSync(join(FIXTURES, 'fonts'), join(dir, 'fonts'), { recursive: true });
  writeFileSync(join(dir, 'style.css'), css);
  return join(dir, 'style.css');
}

// Markdown someone else wrote, rendered the way the README tells a host page to: html: false, an id
// prefix and math. md2pdf.me also passes texmath, which the renderer no longer uses.
export async function untrustedRenderer() {
  const { default: katex } = await import('katex');
  return createRenderer({ hljs, html: false, idPrefix: 'doc-', math: { katex, texmath: require('markdown-it-texmath') } });
}
