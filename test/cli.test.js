import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, existsSync, copyFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import hljs from 'highlight.js';
import { buildDocument, isPageSize } from '../lib/render.js';
import { CLI, FIXTURES, CONFIG, run, pageCount, workspace, probeInChrome, STYLE_NAMES } from './helpers.js';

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
