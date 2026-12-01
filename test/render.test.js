import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';
import { buildDocument, createRenderer, cssString, headingText, titleOf } from '../lib/render.js';
import { pageMargins } from '../lib/styles.js';
import { relativeUrls, rewriteUrls, splitImports } from '../lib/css.js';
import mathRules from '../lib/math.js';
import { require, ROOT, CLI, FIXTURES, run, workspace, SPACING_DOC, probeInChrome, STYLE_NAMES, untrustedRenderer } from './helpers.js';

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

test("GitHub's ```math blocks and inline $`…`$ render as formulas (#17)", async () => {
  const { default: katex } = await import('katex');
  const md = createRenderer({ hljs, math: { katex } });
  const tex = (src) => [...md.render(src).matchAll(/<(eqn?)>[^]*?x-tex">([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(tex('```math\n\\frac{a}{b}\n```'), ['eqn \\frac{a}{b}']);
  assert.match(md.render('```math\nx\n```'), /^<section><eqn><span class="katex-display">/);
  // In a list and a quote, and with more words after math in the info string.
  assert.deepEqual(tex('- ```math\n  x^2\n  ```\n\n> ```math\n> y\n> ```\n\n```math label\nz\n```'), ['eqn x^2', 'eqn y', 'eqn z']);
  // Another language stays code.
  assert.match(md.render('```mathematica\nx\n```'), /<pre><code class="hljs language-mathematica">/);
  assert.deepEqual(tex('Inline $`\\sqrt{2}`$ here.'), ['eq \\sqrt{2}']);
  // As a code span: a longer run of backticks may hold a backtick, one space each side is dropped, and a line
  // break is a space.
  assert.deepEqual(tex('Two $``a`b``$ and $` x `$, $`a\nb`$.'), ['eq a`b', 'eq x', 'eq a b']);
  // Unclosed, or a code span not followed by $, it isn't one; $ formulas after it still are.
  assert.deepEqual(tex('Open $`x and $y$ here.'), ['eq y']);
  assert.deepEqual(tex('$`x` and'), []);
  assert.deepEqual(tex('a `$x$` code'), []);
  // A code span holding $`x`$ stays code.
  assert.match(md.render('`` $`x`$ ``'), /<code>\$`x`\$<\/code>/);
  // Without math, both stay as they were.
  const plain = createRenderer({ hljs });
  assert.match(plain.render('```math\nx\n```'), /<pre><code class="hljs language-math">x<\/code><\/pre>/);
  assert.match(plain.render('$`x`$'), /<p>\$<code>x<\/code>\$<\/p>/);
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
  // The sample without GitHub's $`…`$ and ```math (#17), which texmath didn't take, so the rest of it is compared.
  const sample = readFileSync(join(FIXTURES, 'sample.md'), 'utf8').replace(/ as does GitHub's \$`[^`]*`\$,/, '').replace(/```math\n[^`]*```\n/, '');
  assert.ok(!sample.includes('$`') && !sample.includes('```math'));
  const docs = [sample, '> $$\n> a\n> $$', '$$x$$ (1)\n\n\\[y\\] (2)', 'x$$y$$ and 1$$2$$3',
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
  // Or where it holds GitHub's $`…`$ (#17).
  const backtickDollar = (doc) => {
    const holds = (tokens) => tokens.some((t) => (t.type === 'math_inline' && t.markup === '$`') || (t.children && holds(t.children)));
    return holds(now.parse(doc, {}));
  };
  const differ = docs.filter((doc) => JSON.stringify(shape(old.parse(doc, {}))) !== JSON.stringify(shape(now.parse(doc, {}))));
  assert.deepEqual(differ.filter((doc) => !formulaInQuote(doc) && !numberBelow(doc) && !textDropped(doc) && !dollarInside(doc) && !backtickDollar(doc)), []);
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
