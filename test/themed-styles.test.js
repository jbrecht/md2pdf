import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import hljs from 'highlight.js';
import { createRenderer } from '../lib/render.js';
import { options } from '../lib/styles.js';
import { FIXTURES, run, pageCount, pdfFonts, workspace, probeInChrome, screenCss, stylesheetWithFonts } from './helpers.js';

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

test('newspaper style prints a Mermaid diagram across both columns, and a list, quote or callout that holds one (#194)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const diagram = '```mermaid\nflowchart LR\n```';
    const quoted = diagram.replaceAll('\n', '\n> ');
    const html = createRenderer({ hljs }).render(`# The Paper\n\nVol. 1\n\nA story in its column.\n\n${diagram}\n\n- An item:\n\n  ${diagram.replaceAll('\n', '\n  ')}\n\n> ${quoted}\n\n> [!NOTE]\n> ${quoted}\n`);
    // md2pdf.me swaps each code block for the diagram Mermaid draws, an SVG as wide as its box allows, and
    // gives it this rule of its own.
    writeFileSync(join(dir, 'diagrams.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('newspaper')}
.markdown-body .mermaid-diagram svg { max-width: 100%; height: auto; }</style></head>
<body><article class="markdown-body">${html}</article>
<script>
  for (const code of document.querySelectorAll('pre > code.language-mermaid')) {
    const figure = document.createElement('figure');
    figure.className = 'mermaid-diagram';
    figure.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 700 100" style="max-width: 700px"><rect width="700" height="100" fill="#345"/></svg>';
    code.parentElement.replaceWith(figure);
  }
  const turnOn = (rules) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule && rule.media.mediaText === 'print') rule.media.mediaText = 'all';
      if (rule.cssRules) turnOn(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) turnOn(sheet.cssRules);
  window.probeOut = {
    columns: getComputedStyle(document.querySelector('.markdown-body')).columnCount,
    column: [...document.querySelectorAll('p')].find((p) => p.textContent === 'A story in its column.').getBoundingClientRect().width,
    diagrams: [...document.querySelectorAll('.mermaid-diagram svg')].map((svg) => ({
      in: svg.closest('.markdown-alert, li, blockquote')?.tagName.toLowerCase() ?? 'body',
      width: svg.getBoundingClientRect().width,
    })),
  };
</script></body></html>`);
    const out = probeInChrome(join(dir, 'diagrams.html'), dir);
    assert.equal(out.columns, '2', 'the print rules are on');
    assert.deepEqual(out.diagrams.map((d) => d.in), ['body', 'li', 'blockquote', 'div']);
    for (const d of out.diagrams) {
      assert.ok(d.width > 1.5 * out.column, `${d.in}: the diagram prints ${d.width}px wide, in a ${out.column}px column`);
    }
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

test('wanted style prints with its bundled fonts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Wanted\n\n*Dead or Alive*\n\n## $500 Reward\n\nPlain, **bold**, *italic* and `code` text.\n');
    const r = run('-s', 'wanted', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['HoltwoodOneSC-Regular', 'OldStandardTT-Regular', 'OldStandardTT-Bold', 'OldStandardTT-Italic', 'CourierPrime-Regular']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wanted style never fakes a bold in its one-weight wood type', () => {
  // Holtwood One SC has no bold; Safari fakes one by drawing the letters several times, repeating the PDF's text.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    writeFileSync(join(dir, 'bold.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('wanted')}</style></head>
<body><article class="markdown-body">${md.render([
      '# A **bold** title', '*Dead or **Alive***', '## A **bold** reward[^1]', '### A **bold** line',
      'Plain **bold** text.',
      '| **Name** |\n|---|\n| **x** |',
      '> [!note] Is it **done**?\n> Not yet.',
      '> # Notice\n>\n> *Seen **Tuesday** near the mill*',
      '[^1]: In gold.',
    ].join('\n\n'))}</article>
<script>
  const weight = (sel) => getComputedStyle(document.querySelector(sel)).fontWeight;
  window.probeOut = Object.fromEntries(Object.entries({
    h1: '.markdown-body > h1 strong', strap: '.markdown-italic-line strong', h2: 'h2 strong', mark: 'h2 .footnote-ref a', h3: 'h3 strong',
    th: 'th strong', title: '.markdown-alert-title strong', p: '.markdown-body > p:not(.markdown-italic-line) > strong', td: 'td strong',
    quoted: 'blockquote .markdown-italic-line strong',
  }).map(([what, sel]) => [what, weight(sel)]));
</script></body></html>`);
    const bold = probeInChrome(join(dir, 'bold.html'), dir);
    for (const what of ['h1', 'strap', 'h2', 'mark', 'h3', 'th', 'title']) assert.equal(bold[what], '400', what);
    // Text in Old Standard, which has a real bold, keeps it.
    for (const what of ['p', 'td', 'quoted']) assert.equal(bold[what], '700', what);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wanted style frames a picture that fails to load as an empty portrait (#205)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    copyFileSync(join(FIXTURES, 'images', 'bar.png'), join(dir, 'bar.png'));
    const md = createRenderer({ hljs });
    writeFileSync(join(dir, 'pictures.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('wanted')}</style></head>
<body><article class="markdown-body">${md.render([
      '![Portrait of Black Bart](missing.png)', '![](missing-too.png)', '![Bar](bar.png)', '![[bar.png|60]]', '![[missing-sized.png|60]]',
    ].join('\n\n'))}</article>
<script>
  window.probeOut = () => [...document.querySelectorAll('img')].map((img) => {
    const s = getComputedStyle(img);
    const box = img.getBoundingClientRect();
    const inner = (size, ...sides) => Math.round(size - sides.reduce((sum, side) => sum + parseFloat(s[side]), 0));
    return {
      width: inner(box.width, 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'),
      height: inner(box.height, 'paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'),
      naturalWidth: img.naturalWidth,
    };
  });
</script></body></html>`);
    const [missing, missingNoAlt, bar, sized, missingSized] = probeInChrome(join(dir, 'pictures.html'), dir, { afterLoad: true });
    // Not the full-width strip one line tall: a frame taller than it is wide, the size a loaded portrait gets.
    for (const [what, frame] of Object.entries({ missing, missingNoAlt })) {
      assert.equal(frame.naturalWidth, 0, `${what} loaded`);
      assert.ok(Math.abs(frame.width / frame.height - 3 / 4) < 0.02, `${what}: ${frame.width} x ${frame.height}`);
      assert.ok(frame.height > 200, `${what}: ${frame.width} x ${frame.height}`);
    }
    // A picture that loads keeps its own shape rather than being letterboxed into a portrait.
    assert.equal(bar.naturalWidth, 120);
    assert.deepEqual([bar.width, bar.height], [120, 40]);
    // A width attribute still sizes the picture, and a missing one's frame takes a portrait's shape at that width.
    assert.deepEqual([sized.width, sized.height], [60, 20]);
    assert.deepEqual([missingSized.naturalWidth, missingSized.width, missingSized.height], [0, 60, 80]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Each hand of the letter style, with the face Chrome embeds for it.
const LETTER_HANDS = { quill: 'Italianno-Regular', copperplate: 'PinyonScript', cursive: 'LaBelleAurore', round: 'DawningofaNewDay', scrawl: 'Zeyada', print: 'ReenieBeanie' };

test('letter style prints each hand with its bundled font, and only that hand', () => {
  assert.deepEqual(Object.keys(options.letter.hand.choices), Object.keys(LETTER_HANDS));
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# Dear Mira,\n\n*Harrowgate, the 14th*\n\nPlain, **bold**, *italic* and `code` text.\n\n## Edric\n\n### P.S.\n\nFeed the cat.\n');
    for (const [hand, face] of Object.entries(LETTER_HANDS)) {
      const r = run('-s', 'letter', '--option', `hand=${hand}`, '-o', join(dir, `${hand}.pdf`), join(dir, 'one.md'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
      const fonts = pdfFonts(join(dir, `${hand}.pdf`));
      assert.ok(fonts.some((f) => f.startsWith(face)), `${hand}: ${face} not in ${fonts}`);
      assert.ok(fonts.includes('CourierPrime-Regular'), `${hand}: CourierPrime-Regular not in ${fonts}`);
      const others = Object.values(LETTER_HANDS).filter((other) => other !== face && fonts.some((f) => f.startsWith(other)));
      assert.deepEqual(others, [], `${hand} also embeds another hand`);
    }
    // With no option, the default hand.
    const r = run('-s', 'letter', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.ok(pdfFonts(join(dir, 'one.pdf')).some((f) => f.startsWith(LETTER_HANDS.quill)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('letter style never fakes a bold or an italic in a hand', () => {
  // A hand has one weight and no italic; Safari fakes a bold by drawing the letters several times, repeating the PDF's text.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    writeFileSync(join(dir, 'bold.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('letter')}</style></head>
<body><article class="markdown-body">${md.render([
      '# Dear **Mira**,', '*Harrowgate, the **14th***', 'Plain **bold** and *italic* text[^1].',
      '- an **item** and *more*', '| **Name** |\n|---|\n| **x** *y* |',
      '> [!note] Is it **done**?\n> Not *yet*.', '> A **quoted** *line*.',
      '## **Edric**', '### **P.S.**', 'Feed the cat.', '#### A **small** heading',
      '[^1]: In **gold**.',
    ].join('\n\n'))}</article>
<script>
  const faces = (tag) => [...document.querySelectorAll('.markdown-body ' + tag)].map((el) => {
    const s = getComputedStyle(el);
    return (el.closest('h1, h2, h3, h4, th, td, li, blockquote, .markdown-alert-title, .markdown-alert, .footnotes, .markdown-italic-line, p')?.tagName ?? '?') + ' ' + s.fontWeight + ' ' + s.fontStyle;
  });
  const heads = [...document.querySelectorAll('.markdown-body :is(h1, h2, h3, h4, th, .markdown-alert-title, .footnote-ref a)')].map((el) => el.tagName + ' ' + getComputedStyle(el).fontWeight);
  window.probeOut = { marked: [...faces('strong'), ...faces('em')], heads };
</script></body></html>`);
    const { marked, heads } = probeInChrome(join(dir, 'bold.html'), dir);
    assert.ok(marked.length >= 16, `only ${marked.length} marked words found`);
    assert.deepEqual(marked.filter((face) => !face.endsWith(' 400 normal')), []);
    assert.deepEqual(heads.filter((head) => !head.endsWith(' 400')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Each lettering of the spellbook style, with the face Chrome embeds for it.
const SPELLBOOK_LETTERINGS = { printed: 'IM_FELL_English_SC', scribe: 'Kings', arcane: 'FantaisieArtistique' };

test('spellbook style prints each lettering with its bundled font, and only that lettering', () => {
  assert.deepEqual(Object.keys(options.spellbook.lettering.choices), Object.keys(SPELLBOOK_LETTERINGS));
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# The Book\n\n*A subtitle*\n\nPlain, **bold**, *italic* and ***both***.\n\n## A spell\n\n### A label\n\n> [!note]\n> Text.\n');
    for (const [lettering, face] of Object.entries(SPELLBOOK_LETTERINGS)) {
      const r = run('-s', 'spellbook', '--option', `lettering=${lettering}`, '-o', join(dir, `${lettering}.pdf`), join(dir, 'one.md'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
      const fonts = pdfFonts(join(dir, `${lettering}.pdf`));
      assert.ok(fonts.some((f) => f.startsWith(face)), `${lettering}: ${face} not in ${fonts}`);
      for (const shared of ['Alegreya-Regular', 'Alegreya-Bold', 'Alegreya-Italic', 'Alegreya-BoldItalic', 'AlegreyaSC-Medium', 'AlegreyaSC-Bold']) assert.ok(fonts.includes(shared), `${lettering}: ${shared} not in ${fonts}`);
      const others = Object.values(SPELLBOOK_LETTERINGS).filter((other) => other !== face && fonts.some((f) => f.startsWith(other)));
      assert.deepEqual(others, [], `${lettering} also embeds another lettering`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('spellbook style never fakes a bold or an italic in its one-weight lettering and labels', () => {
  // The heading faces have one weight; Safari fakes a bold by drawing the letters several times, repeating the PDF's text.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    writeFileSync(join(dir, 'bold.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('spellbook')}</style></head>
<body><article class="markdown-body">${md.render([
      '# A **bold** and *italic* title', '*A subtitle*', 'First **bold** paragraph.', '## A **bold** and *italic* spell[^1]', '### A **bold** and *italic* label',
      '| **Name** |\n|---|\n| **x** |',
      '> [!note] Is it **done** *yet*?\n> Not yet.',
      '[^1]: In gold.',
    ].join('\n\n'))}</article>
<script>
  const style = (sel) => getComputedStyle(document.querySelector(sel));
  const cap = getComputedStyle(document.querySelector('.markdown-italic-line + p'), '::first-letter');
  window.probeOut = {
    ...Object.fromEntries(Object.entries({ h1: 'h1 strong', h2: 'h2 strong', mark: 'h2 .footnote-ref a', h3: 'h3 strong', th: 'th strong', title: '.markdown-alert-title strong', p: '.markdown-body > p > strong', td: 'td strong' })
      .map(([what, sel]) => [what, style(sel).fontWeight])),
    ...Object.fromEntries(Object.entries({ h1Em: 'h1 em', h2Em: 'h2 em', h3Em: 'h3 em', titleEm: '.markdown-alert-title em', subtitle: '.markdown-italic-line em' })
      .map(([what, sel]) => [what, style(sel).fontStyle])),
    cap: [cap.fontWeight, cap.fontFamily.includes('IM Fell English SC'), document.querySelector('.markdown-italic-line').matches('p')],
  };
</script></body></html>`);
    const got = probeInChrome(join(dir, 'bold.html'), dir);
    for (const what of ['h1', 'h2', 'mark']) assert.equal(got[what], '400', what);
    for (const what of ['h3', 'th']) assert.equal(got[what], '500', what);
    // Alegreya and Alegreya SC have a real bold, so text and callout titles keep it.
    for (const what of ['title', 'p', 'td']) assert.equal(got[what], '700', what);
    for (const what of ['h1Em', 'h2Em', 'h3Em', 'titleEm']) assert.equal(got[what], 'normal', what);
    assert.equal(got.subtitle, 'italic');
    // The paragraph after the subtitle takes the drop capital, in the lettering.
    assert.deepEqual(got.cap, ['400', true, true]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Each lettering of the cipher style: the faces Chrome embeds for it, and the ones it must not.
const CIPHER_LETTERINGS = {
  typed: { has: ['CourierPrime-Regular', 'CourierPrime-Bold', 'CourierPrime-Italic', 'CourierPrime-BoldItalic', 'OldStandardTT-Regular'], not: ['ReenieBeanie', 'CoveredByYourGrace'] },
  // The page number is typewritten in every lettering, so the scrawl embeds Courier Prime's regular for it.
  scrawled: { has: ['ReenieBeanie', 'CourierPrime-Regular'], not: ['CourierPrime-Bold', 'CourierPrime-Italic', 'CourierPrime-BoldItalic', 'OldStandardTT-Regular', 'CoveredByYourGrace'] },
  'felt-tip': { has: ['CoveredByYourGrace', 'CourierPrime-Regular', 'CourierPrime-Bold', 'CourierPrime-Italic', 'CourierPrime-BoldItalic', 'OldStandardTT-Regular'], not: ['ReenieBeanie'] },
};

test('cipher style prints each lettering with its bundled fonts, and only that lettering', () => {
  assert.deepEqual(Object.keys(options.cipher.lettering.choices), Object.keys(CIPHER_LETTERINGS));
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# The Letter\n\nPlain, **bold**, *italic* and ***both***.\n\n## A demand\n\n> A clipping.\n\n```js\nconst a = 1; // note\n```\n\n> [!note]\n> Text.\n');
    for (const [lettering, faces] of Object.entries(CIPHER_LETTERINGS)) {
      const r = run('-s', 'cipher', '--option', `lettering=${lettering}`, '-o', join(dir, `${lettering}.pdf`), join(dir, 'one.md'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
      const fonts = pdfFonts(join(dir, `${lettering}.pdf`));
      for (const face of faces.has) assert.ok(fonts.includes(face), `${lettering}: ${face} not in ${fonts}`);
      for (const face of faces.not) assert.ok(!fonts.includes(face), `${lettering}: ${face} in ${fonts}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cipher style never fakes a bold or an italic in its one-weight letterings', () => {
  // Reenie Beanie and Covered By Your Grace have one weight and no italic; Safari fakes a bold by drawing the
  // letters several times, repeating the PDF's text.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    const body = md.render([
      '# A **bold** and *italic* title', 'Some **bold** and *italic* text.', '## A **bold** and *italic* demand[^1]', '### A **bold** and *italic* label',
      '| **Name** |\n|---|\n| **x** |',
      '> A **bold** and *italic* clipping.',
      '```js\nconst a = 1; // note\n```',
      '> [!note] Is it **done** *yet*?\n> Not yet.',
      '[^1]: In ink.',
    ].join('\n\n'));
    const article = (lettering) => `<article class="markdown-body" id="${lettering}"${lettering === 'typed' ? '' : ` data-md2pdf-option-lettering="${lettering}"`}>${body}</article>`;
    writeFileSync(join(dir, 'bold.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('cipher')}</style></head>
<body>${Object.keys(CIPHER_LETTERINGS).map(article).join('\n')}
<script>
  const weights = { h1: 'h1 strong', h2: 'h2 strong', mark: 'h2 .footnote-ref a', h3: 'h3 strong', th: 'th strong', title: '.markdown-alert-title strong', p: ':scope > p > strong', td: 'td strong', quote: 'blockquote strong', keyword: '.hljs-keyword' };
  const styles = { h1Em: 'h1 em', h2Em: 'h2 em', titleEm: '.markdown-alert-title em', p: ':scope > p > em', quote: 'blockquote em', comment: '.hljs-comment' };
  const read = (root, sels, prop) => Object.fromEntries(Object.entries(sels).map(([what, sel]) => [what, getComputedStyle(root.querySelector(sel))[prop]]));
  window.probeOut = Object.fromEntries([...document.querySelectorAll('article')].map((root) => [root.id, { weight: read(root, weights, 'fontWeight'), style: read(root, styles, 'fontStyle'),
    emLine: getComputedStyle(root.querySelector(':scope > p > em')).textDecorationLine, boldLine: getComputedStyle(root.querySelector(':scope > p > strong')).textDecorationLine }]));
</script></body></html>`);
    const got = probeInChrome(join(dir, 'bold.html'), dir);
    // Typed: Courier Prime has a real bold and italic, and the headings are bold already.
    for (const what of ['h1', 'h2', 'mark', 'h3', 'th', 'title', 'p', 'td', 'quote', 'keyword']) assert.equal(got.typed.weight[what], '700', `typed ${what}`);
    for (const what of ['h1Em', 'h2Em', 'titleEm']) assert.equal(got.typed.style[what], 'normal', `typed ${what}`);
    for (const what of ['p', 'quote', 'comment']) assert.equal(got.typed.style[what], 'italic', `typed ${what}`);
    assert.equal(got.typed.emLine, 'none');
    // Scrawled: nothing is bold or italic anywhere; emphasis is a line under the words.
    for (const [what, weight] of Object.entries(got.scrawled.weight)) assert.equal(weight, '400', `scrawled ${what}`);
    for (const [what, style] of Object.entries(got.scrawled.style)) assert.equal(style, 'normal', `scrawled ${what}`);
    assert.equal(got.scrawled.emLine, 'underline');
    // Felt-tip headings: the headings, table headings and callout labels have one weight; the typed text keeps its own.
    for (const what of ['h1', 'h2', 'mark', 'h3', 'th', 'title']) assert.equal(got['felt-tip'].weight[what], '400', `felt-tip ${what}`);
    for (const what of ['p', 'td', 'quote', 'keyword']) assert.equal(got['felt-tip'].weight[what], '700', `felt-tip ${what}`);
    for (const what of ['h1Em', 'h2Em', 'titleEm']) assert.equal(got['felt-tip'].style[what], 'normal', `felt-tip ${what}`);
    assert.equal(got['felt-tip'].style.p, 'italic');
    // Bold is underlined in every lettering: in the scrawl it is the only sign of it.
    for (const lettering of Object.keys(CIPHER_LETTERINGS)) assert.equal(got[lettering].boldLine, 'underline', lettering);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('case-files style prints with its bundled fonts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    writeFileSync(join(dir, 'one.md'), '# The Harbour Street File\n\n## Summary\n\nPlain, **bold**, *underlined* and `code` text.\n');
    const r = run('-s', 'case-files', join(dir, 'one.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    const fonts = pdfFonts(join(dir, 'one.pdf'));
    for (const face of ['SairaStencilOne-Regular', 'CourierPrime-Regular', 'CourierPrime-Bold']) assert.ok(fonts.includes(face), `${face} not in ${fonts}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('case-files style never fakes a bold in its one-weight stencil', () => {
  // Saira Stencil One has no bold; Safari fakes one by drawing the letters several times, repeating the PDF's text.
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const md = createRenderer({ hljs });
    writeFileSync(join(dir, 'bold.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('case-files')}</style></head>
<body><article class="markdown-body">${md.render(['# A **bold** title', '> [!note] Is it **done**?[^1]\n> Not yet.', 'Plain **bold** text.', '[^1]: Yes.'].join('\n\n'))}</article>
<script>
  const style = (sel, pseudo) => getComputedStyle(document.querySelector(sel), pseudo);
  window.probeOut = {
    tab: style('h1', '::before').fontWeight, stamp: style('h1', '::after').fontWeight,
    label: style('.markdown-alert-title').fontWeight, labelBold: style('.markdown-alert-title strong').fontWeight,
    labelMark: style('.markdown-alert-title .footnote-ref a').fontWeight,
    p: style('.markdown-body > p > strong').fontWeight,
  };
</script></body></html>`);
    const bold = probeInChrome(join(dir, 'bold.html'), dir);
    for (const what of ['tab', 'stamp', 'label', 'labelBold', 'labelMark']) assert.equal(bold[what], '400', what);
    // Typed text, in Courier Prime, which has a real bold, keeps it.
    assert.equal(bold.p, '700');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("case-files style numbers only the document's own ## and ### sections", () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = createRenderer({ hljs }).render('# Title\n\n## One\n\n### One A\n\n> ## Quoted\n\n> [!note]\n> ### In a callout\n\n## Two\n\n### Two A\n');
    writeFileSync(join(dir, 'sections.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('case-files')}</style></head>
<body><article class="markdown-body">${html}</article>
<script>
  window.probeOut = [...document.querySelectorAll('h2, h3')].map((h) => ({
    text: h.textContent.trim(),
    counts: getComputedStyle(h).counterIncrement,
    label: getComputedStyle(h, '::before').content,
  }));
</script></body></html>`);
    const [one, oneA, quoted, callout, two, twoA] = probeInChrome(join(dir, 'sections.html'), dir);
    for (const section of [one, two]) {
      assert.match(section.counts, /case-section/, `${section.text} isn't counted`);
      assert.match(section.label, /counter\(case-section\)/, `${section.text} has no number`);
    }
    for (const sub of [oneA, twoA]) {
      assert.match(sub.counts, /case-subsection/, `${sub.text} isn't counted`);
      assert.match(sub.label, /counter\(case-section\).*counter\(case-subsection\)/, `${sub.text} has no number`);
    }
    for (const nested of [quoted, callout]) {
      assert.equal(nested.counts, 'none', `${nested.text} counts as a section`);
      assert.equal(nested.label, 'none', `${nested.text} has a section number`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('case-files style stamps the title with the chosen marking, and its print file heads each page with it', () => {
  const words = { confidential: 'Confidential', secret: 'Secret', 'top-secret': 'Top Secret', none: null };
  assert.deepEqual(Object.keys(options['case-files'].marking.choices), Object.keys(words));
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const html = createRenderer({ hljs }).render('# Title\n\nText.\n');
    const articles = Object.keys(words).map((choice) => `<article class="markdown-body" data-md2pdf-option-marking="${choice}">${html}</article>`).join('');
    writeFileSync(join(dir, 'marking.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('case-files')}</style></head>
<body>${articles.replace('data-md2pdf-option-marking="confidential"', '')}
<script>
  window.probeOut = [...document.querySelectorAll('h1')].map((h) => {
    const s = getComputedStyle(h, '::after');
    return { content: s.content, display: s.display };
  });
</script></body></html>`);
    const stamps = probeInChrome(join(dir, 'marking.html'), dir);
    Object.values(words).forEach((word, i) => {
      if (word) assert.deepEqual(stamps[i], { content: `"${word}"`, display: 'block' }, word);
      else assert.equal(stamps[i].display, 'none', 'no marking still stamps the title');
    });
    // Margin boxes can't see the document's attribute, so each choice but the default names its word in a print file of its own.
    const head = (file) => readFileSync(join(import.meta.dirname, '..', 'styles', file), 'utf8').match(/@top-center\s*{\s*content:\s*([^;]+);/)[1];
    assert.equal(head('print/case-files.css'), '"CONFIDENTIAL"');
    for (const [choice, word] of Object.entries(words).slice(1)) {
      assert.equal(head(options['case-files'].marking.choices[choice].printCss), word ? `"${word.toUpperCase()}"` : 'none', choice);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('case-files style draws a clipped picture that fails to load as an empty print (#208)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    copyFileSync(join(FIXTURES, 'images', 'bar.png'), join(dir, 'bar.png'));
    const md = createRenderer({ hljs });
    writeFileSync(join(dir, 'prints.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${screenCss('case-files')}</style></head>
<body><article class="markdown-body">${md.render([
      '![Polaroid of the station wagon](missing.webp) Exhibit 1.', '![](missing-too.png) Exhibit 2.', '![Bar](bar.png) Exhibit 3.',
    ].join('\n\n'))}</article>
<script>
  window.probeOut = () => [...document.querySelectorAll('img')].map((img) => {
    const s = getComputedStyle(img);
    const box = img.getBoundingClientRect();
    const inner = (size, ...sides) => Math.round(size - sides.reduce((sum, side) => sum + parseFloat(s[side]), 0));
    return {
      width: inner(box.width, 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'),
      height: inner(box.height, 'paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'),
      naturalWidth: img.naturalWidth,
      fontSize: s.fontSize,
      padding: parseFloat(s.paddingTop),
      marginBottom: parseFloat(s.marginBottom),
      paragraphEm: parseFloat(getComputedStyle(img.parentElement).fontSize),
    };
  });
</script></body></html>`);
    const [missing, missingNoAlt, bar] = probeInChrome(join(dir, 'prints.html'), dir, { afterLoad: true });
    // Not a box one or two lines tall with the clip over its words: an empty frame in a print's shape.
    for (const [what, frame] of Object.entries({ missing, missingNoAlt })) {
      assert.equal(frame.naturalWidth, 0, `${what} loaded`);
      assert.ok(Math.abs(frame.width / frame.height - 4 / 3) < 0.02, `${what}: ${frame.width} x ${frame.height}`);
      assert.equal(frame.fontSize, '0px', `${what}'s alt text is drawn`);
    }
    // A picture that loads keeps its own shape, and its white border and the gap under it are still in the caption's em.
    assert.equal(bar.naturalWidth, 120);
    assert.ok(Math.abs(bar.width / bar.height - 3) < 0.05, `bar: ${bar.width} x ${bar.height}`);
    assert.ok(Math.abs(bar.padding - bar.paragraphEm / 2) < 0.01, `padding ${bar.padding}, em ${bar.paragraphEm}`);
    assert.ok(Math.abs(bar.marginBottom - 0.4 * bar.paragraphEm) < 0.01, `margin ${bar.marginBottom}, em ${bar.paragraphEm}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
