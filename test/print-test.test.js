// The print-test pages (npm run print-test), built without starting the server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES, STYLE_NAMES } from './helpers.js';
import { DOCUMENTS, STYLES, page, respond } from './print-test.js';

const title = (html) => /:root \{ --document-title: (.*); \}/.exec(html)?.[1];
const links = (html) => [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);

test('print-test serves every style the CLI lists', () => {
  assert.deepEqual([...STYLES].sort(), [...STYLE_NAMES].sort());
});

test("a print-test page links its style's screen and print CSS and KaTeX's, each of which is served", () => {
  for (const style of STYLES) {
    const html = page(style, 'sample');
    const sheets = links(html);
    assert.deepEqual(
      sheets.filter((href) => href.startsWith('/styles/')),
      [`/styles/${style}.css`, `/styles/print/${style}.css`],
      style,
    );
    assert.ok(sheets.includes('/katex/katex.min.css'), style);
    assert.equal(sheets.some((href) => href.includes('github-markdown')), style === 'github', style);
    for (const href of sheets) assert.equal(respond(href).status, 200, `${style}: ${href}`);
    const base = html.indexOf('<base href="/test/fixtures/">');
    assert.ok(base >= 0 && base < html.indexOf('<link'), `${style}: <base> comes before the stylesheets`);
  }
});

test("a print-test page's images load from test/fixtures", () => {
  const html = page('classic', 'sample');
  const src = /<img src="([^"]+)"/.exec(html)[1];
  assert.ok(!src.startsWith('/'), src);
  const served = respond(`/test/fixtures/${src}`);
  assert.equal(served.status, 200);
  assert.equal(served.type, 'image/png');
});

test('a print-test page sets the running header title, and leaves it empty for the untitled document', () => {
  assert.equal(title(page('elvish', 'sample')), '"md2pdf Sample Document"');
  assert.match(title(page('elvish', 'edge-cases')), /^"A Deliberately Long Document Title/);
  assert.equal(title(page('elvish', 'untitled')), '""');
  assert.match(page('elvish', 'untitled'), /<title>untitled<\/title>/);
});

test('a print-test page with math puts equation numbers at the margin, as the CLI does', () => {
  const html = page('classic', 'sample');
  assert.match(html, /<section class="eqno">/);
  assert.match(html, /<style>[^<]*\.markdown-body section\.eqno \{ display: flex;/);
  assert.match(html, /<style>[^<]*\.markdown-body eqn \{ display: block; break-inside: avoid; \}/);
  assert.doesNotMatch(page('classic', 'callouts'), /section\.eqno/);
});

test('the edge-case document renders its math and its headings inside a quote and a callout', () => {
  const html = page('classic', 'edge-cases');
  assert.match(html, /<eqn>/);
  assert.match(html, /<blockquote>\s*<h1[^>]*>A first-level heading inside a quote/);
  assert.match(html, /markdown-alert-note[\s\S]*?<h1[^>]*>A first-level heading inside a callout/);
  assert.match(html, /<a href="https:\/\/github.com\/jbrecht\/md2pdf"><code>createRenderer<\/code><\/a>/);
});

test('print-test serves an index of every style and one per style', () => {
  const all = respond('/');
  assert.equal(all.status, 200);
  for (const style of STYLES) for (const doc of DOCUMENTS) assert.ok(all.body.includes(`href="/${style}/${doc}.html"`), `${style}/${doc}`);
  const one = respond('/elvish/');
  assert.equal(one.status, 200);
  assert.ok(one.body.includes('href="/elvish/untitled.html"'));
  assert.ok(!one.body.includes('href="/classic/'));
  assert.equal(respond('/elvish/untitled.html').status, 200);
  // Every style's own index and pages, a hyphenated name included.
  for (const style of STYLES) for (const path of [`/${style}/`, `/${style}/sample.html`]) assert.equal(respond(path).status, 200, path);
});

test('print-test refuses unknown styles and documents, and paths outside what it serves', () => {
  assert.throws(() => page('toString', 'sample'), /no style named "toString"/);
  assert.throws(() => page('elvish', 'wide-tables'), /no document named "wide-tables"/);
  for (const path of [
    '/toString/',
    '/elvish/wide-tables.html',
    '/styles/../package.json',
    '/test/fixtures/../print-test.js',
    '/test/fixtures/images',
    '/package.json',
    '/katex/../../../package.json',
  ]) {
    assert.equal(respond(path).status, 404, path);
  }
  assert.equal(respond('/test/fixtures/sample.md').body.toString(), readFileSync(join(FIXTURES, 'sample.md'), 'utf8'));
});

test("a print-test page takes its style's options from the address, and the style's index links each choice", () => {
  const plain = respond('/cipher/sample.html').body;
  assert.ok(!plain.includes('data-md2pdf-option-'));
  assert.ok(!plain.includes('/styles/paper/'));
  const chosen = respond('/cipher/sample.html', '?lettering=scrawled&paper=themed');
  assert.equal(chosen.status, 200);
  assert.match(chosen.body, /<article[^>]* data-md2pdf-option-lettering="scrawled"/);
  // The paper's sheets come after the style's own, each of which is served.
  const sheets = [...chosen.body.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(sheets, ['/styles/cipher.css', '/styles/paper/cipher.css', '/styles/print/cipher.css', '/styles/paper/print/cipher.css', '/katex/katex.min.css']);
  for (const href of sheets) assert.equal(respond(href).status, 200, href);
  // A default choice is the page as it is without it.
  assert.equal(respond('/cipher/sample.html', '?lettering=typed&paper=white').body, plain);
  // What the style doesn't offer is refused, with the choices it has.
  for (const search of ['?lettering=crayon', '?hand=quill']) {
    const refused = respond('/cipher/sample.html', search);
    assert.equal(refused.status, 404, search);
    assert.match(refused.body, /lettering/, search);
  }
  assert.equal(respond('/classic/sample.html', '?paper=themed').status, 404);
  const one = respond('/cipher/').body;
  for (const query of ['?lettering=scrawled', '?lettering=felt-tip', '?paper=themed']) assert.ok(one.includes(`href="/cipher/sample.html${query}"`), query);
  assert.ok(!one.includes('?lettering=typed'));
  assert.ok(!respond('/').body.includes('?lettering='));
});
