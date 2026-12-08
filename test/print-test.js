// Serves print-ready test pages for each style, to print from Chrome's, Safari's and Firefox's own print
// dialogs, as md2pdf.me's readers do.
//
//   npm run print-test -- [style]
//
// Each page links the style's screen and print CSS, so its fonts resolve as they do on md2pdf.me, sets the
// running header's title the way buildDocument does, and is built when it's requested: nothing is written
// to disk, and an edited style or fixture shows on the next reload. A style's options go in the address,
// /cipher/sample.html?lettering=scrawled&paper=themed, and its index links each choice. Serves on
// 127.0.0.1:3901 only.

import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import hljs from 'highlight.js';
import katex from 'katex';
import { buildDocument, createRenderer, escapeHtml, titleOf } from '../lib/render.js';
import { optionFiles, options, resolveOptions } from '../lib/styles.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
export const PORT = 3901;
const HOST = '127.0.0.1';

// The documents each style prints, from test/fixtures.
export const DOCUMENTS = ['sample', 'callouts', 'edge-cases', 'untitled'];

// The styles the CLI lists, so a newly registered style is served without a change here.
const listed = spawnSync(process.execPath, [join(ROOT, 'bin', 'md2pdf.js'), '--list-styles'], {
  encoding: 'utf8',
  // A config file that doesn't exist, so a broken default style can't stop the list.
  env: { ...process.env, MD2PDF_CONFIG: join(ROOT, '.no-config.json') },
});
if (listed.status !== 0) throw new Error(`print-test: md2pdf --list-styles failed: ${listed.stderr}`);
// A style's line is a marker, a space and its name; the lines under it list its options.
export const STYLES = listed.stdout
  .split('\n')
  .filter((line) => /^. \S+$/.test(line))
  .map((line) => line.slice(2));

// The only folders served, each under its URL path.
const SERVED = {
  '/styles/': join(ROOT, 'styles'),
  '/test/fixtures/': join(ROOT, 'test', 'fixtures'),
  '/katex/': dirname(require.resolve('katex/dist/katex.min.css')),
  '/github-markdown-css/': dirname(require.resolve('github-markdown-css/github-markdown-light.css')),
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.md': 'text/plain; charset=utf-8',
};

const isStyle = (name) => STYLES.includes(name);

// The CLI's EQUATION_NUMBERS (bin/md2pdf.js), which md2pdf.me adds too: a $$ … $$ (1) number at the right
// margin, and a displayed formula kept on one page.
const EQUATION_NUMBERS = `
.markdown-body eqn { display: block; break-inside: avoid; }
.markdown-body section.eqno { display: flex; align-items: center; }
.markdown-body section.eqno > eqn { flex: 1; margin-left: 3em; }
.markdown-body section.eqno > span { width: 3em; text-align: right; }`;

// One style's page for one document, as an HTML string. `chosen` is the style's options for it,
// { <option>: <choice> }; one the style doesn't offer throws a RangeError.
export function page(style, name, chosen = {}) {
  if (!isStyle(style)) throw new Error(`print-test: no style named ${JSON.stringify(style)}`);
  if (!DOCUMENTS.includes(name)) throw new Error(`print-test: no document named ${JSON.stringify(name)}`);
  const markdown = readFileSync(join(ROOT, 'test', 'fixtures', `${name}.md`), 'utf8');
  const resolved = resolveOptions(style, chosen);
  const files = optionFiles(style, resolved);
  // The order buildDocument's callers use: the style, a choice's own sheets, the print file, the choice's.
  const sheets = [
    ...(style === 'github' ? ['/github-markdown-css/github-markdown-light.css'] : []),
    `/styles/${style}.css`,
    ...files.css.map((file) => `/styles/${file}`),
    `/styles/print/${style}.css`,
    ...files.printCss.map((file) => `/styles/${file}`),
    '/katex/katex.min.css',
  ];
  const bodyHtml = createRenderer({ hljs, math: { katex } }).render(markdown);
  return buildDocument({
    bodyHtml,
    title: titleOf(markdown, name),
    options: resolved,
    css: /<eqn?>/.test(bodyHtml) ? EQUATION_NUMBERS : '',
    // The page's own links and the fixtures' images resolve against test/fixtures, as the CLI resolves them
    // against the Markdown file's folder.
    head: [
      '<base href="/test/fixtures/">',
      ...sheets.map((href) => `<link rel="stylesheet" href="${href}">`),
    ].join('\n'),
  });
}

// A list of pages: one style's, or every style's.
export function index(style) {
  const styles = style ? [style] : STYLES;
  const row = (s, label, query) =>
    `<tr><th>${label}</th>${DOCUMENTS.map((d) => `<td><a href="/${s}/${d}.html${query}">${d}</a></td>`).join('')}</tr>`;
  // A style's own index adds a row for each choice of each of its options, but the defaults.
  const choices = (s) =>
    Object.entries(options[s] ?? {}).flatMap(([name, option]) =>
      Object.keys(option.choices)
        .filter((choice) => choice !== option.default)
        .map((choice) => row(s, `${name}=${choice}`, `?${name}=${choice}`)),
    );
  const rows = styles.flatMap((s) => [row(s, s, ''), ...(style ? choices(s) : [])]).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${style ? `${escapeHtml(style)}: print test` : 'Print test'}</title>
<style>
body { font: 15px/1.5 system-ui, sans-serif; margin: 2em; }
th { text-align: left; padding-right: 1.5em; }
td { padding-right: 1.5em; }
</style>
</head>
<body>
<h1>${style ? `${escapeHtml(style)}: print test` : 'Print test: every style'}</h1>
<p>Open a page and print it from the browser's print dialog.${style ? ' <a href="/">Every style</a>' : ''}</p>
<table>
${rows}
</table>
</body>
</html>`;
}

// The response to a GET of `path`: { status, type, body }. `search` is the address's query, which names a
// page's options.
export function respond(path, search = '') {
  if (path === '/') return { status: 200, type: TYPES['.html'], body: index() };
  const pageMatch = /^\/([a-z0-9-]+)\/(?:([a-z-]+)\.html)?$/.exec(path);
  if (pageMatch && isStyle(pageMatch[1])) {
    const [, style, name] = pageMatch;
    if (!name) return { status: 200, type: TYPES['.html'], body: index(style) };
    if (DOCUMENTS.includes(name)) {
      const chosen = Object.fromEntries(new URLSearchParams(search));
      try {
        resolveOptions(style, chosen);
      } catch (err) {
        // An option or choice the style doesn't offer; the message names the ones it does.
        if (err instanceof RangeError) return { status: 404, type: 'text/plain; charset=utf-8', body: `${err.message}\n` };
        throw err;
      }
      return { status: 200, type: TYPES['.html'], body: page(style, name, chosen) };
    }
  }
  for (const [prefix, dir] of Object.entries(SERVED)) {
    if (!path.startsWith(prefix)) continue;
    const file = normalize(join(dir, path.slice(prefix.length)));
    if (!file.startsWith(dir + sep)) break;
    try {
      if (!statSync(file).isFile()) break;
      return { status: 200, type: TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', body: readFileSync(file) };
    } catch {
      break;
    }
  }
  return { status: 404, type: 'text/plain; charset=utf-8', body: `Not found: ${path}\n` };
}

// Whether a server already answers on the port at `host`.
const answers = (host) =>
  new Promise((resolve) => {
    const req = request({ host, port: PORT, path: '/', method: 'HEAD', timeout: 1000 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', (err) => resolve(!['ECONNREFUSED', 'EADDRNOTAVAIL', 'ENETUNREACH', 'EAFNOSUPPORT'].includes(err.code)));
    req.end();
  });

async function serve(style) {
  if (style !== undefined && !isStyle(style)) {
    console.error(`print-test: no style named ${JSON.stringify(style)}. The styles: ${STYLES.join(', ')}`);
    process.exit(2);
  }
  for (const host of ['127.0.0.1', '::1']) {
    if (await answers(host)) {
      console.error(`print-test: something already answers on port ${PORT} at ${host}; stop it first.`);
      process.exit(1);
    }
  }
  const server = createServer((req, res) => {
    let path;
    let search = '';
    try {
      const url = new URL(req.url, 'http://x');
      path = decodeURIComponent(url.pathname);
      search = url.search;
    } catch {
      path = '';
    }
    let reply;
    try {
      reply = respond(path, search);
    } catch (err) {
      reply = { status: 500, type: 'text/plain; charset=utf-8', body: `${err.stack}\n` };
      console.error(err);
    }
    res.writeHead(reply.status, { 'Content-Type': reply.type, 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : reply.body);
  });
  server.on('error', (err) => {
    console.error(`print-test: can't serve on ${HOST}:${PORT}: ${err.message}`);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log(`Print test pages: http://${HOST}:${PORT}/${style ? `${style}/` : ''}`);
    console.log('Press Control + C to stop.');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await serve(process.argv[2]);
}
