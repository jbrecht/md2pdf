import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import hljs from 'highlight.js';
import { createRenderer } from '../lib/render.js';
import { run, pageCount, probeInChrome, STYLE_NAMES, screenCss } from './helpers.js';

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
