import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, existsSync, copyFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import hljs from 'highlight.js';
import { ROOT, CLI, retryLostFramework, run, runHtml, printsLikeRunHtml, pdfFonts, workspace, probeInChrome, STYLE_NAMES } from './helpers.js';

test('the CLI renders math with KaTeX and embeds its fonts', () => {
  const dir = workspace();
  const r = run('--html', join(dir, 'sample.md'));
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(dir, 'sample.html'), 'utf8');
  assert.equal(html.match(/<span class="katex">/g)?.length, 8);
  assert.doesNotMatch(html, /katex-error/);
  // GitHub's $`…`$ and ```math block (#17).
  assert.match(html, /<eq><span class="katex">(?:(?!<\/eq>)[^])*?<annotation encoding="application\/x-tex">\\sqrt\{2\} \\approx 1\.414<\/annotation>/);
  assert.match(html, /<section><eqn><span class="katex-display">(?:(?!<\/eqn>)[^])*?<annotation encoding="application\/x-tex">\\frac\{d\}\{dx\} \\int/);
  assert.doesNotMatch(html, /language-math/);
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

test('Newspaper prints formulas too wide for their column through Chrome, and runHtml writes the page a real print does (#115)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'f.md'), FIT_DOC);
    printsLikeRunHtml(join(dir, 'f.md'), '-s', 'newspaper');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a displayed formula wider than its column shrinks to fit it, in every style (#115)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'f.md'), FIT_DOC);
    for (const style of STYLE_NAMES) {
      const r = runHtml('-s', style, '-o', join(dir, `${style}.pdf`), join(dir, 'f.md'));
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
