import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, existsSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { relativeUrls } from '../lib/css.js';
import { ROOT, CLI, FIXTURES, run, runAsync, pdfFonts, workspace, probeInChrome, STYLE_NAMES, stylesheetWithFonts } from './helpers.js';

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
  ['im-fell-english-sc', "as im-fell-english: its file's 2007 copyright reserves \"IM FELL English SC\", but Google Fonts' 2010 OFL.txt reserves none (#37's decision, applied in #200)"],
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
    "fonts/im-fell-english-sc: im-fell-english-sc-latin-400-normal.woff2 reserves a font name; bundle upstream's files unchanged and list the family in RESERVED_NAME_FONTS, or pick another font",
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
