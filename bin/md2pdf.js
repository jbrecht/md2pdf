#!/usr/bin/env node
// md2pdf: convert Markdown files to PDF using headless Chrome.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';

import hljs from 'highlight.js';
import { buildDocument, createRenderer, titleOf } from '../lib/render.js';
import { fitFormulas, fitTables } from '../lib/fit.js';
import { rewriteUrls, splitImports } from '../lib/css.js';
import { PAPER, isPageSize } from '../lib/page-size.js';
import { optionFiles, resolveOptions } from '../lib/styles.js';
import { describeChosen, optionLines, parsePairs, rememberOptions, storedOptions } from '../lib/cli-options.js';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Each style is a list of CSS files inlined into the page, in order: its on-screen styles, then its
// print rules. To add a style, add both files, register it here and add its page margin to lib/styles.js;
// set-style.sh picks it up.
const styleFiles = (name, ...before) => [...before, join(ROOT, 'styles', `${name}.css`), join(ROOT, 'styles', 'print', `${name}.css`)];
const STYLES = {
  github: styleFiles('github', require.resolve('github-markdown-css/github-markdown-light.css')),
  classic: styleFiles('classic'),
  academic: styleFiles('academic'),
  modern: styleFiles('modern'),
  report: styleFiles('report'),
  resume: styleFiles('resume'),
  worksheet: styleFiles('worksheet'),
  gothic: styleFiles('gothic'),
  sandwake: styleFiles('sandwake'),
  elvish: styleFiles('elvish'),
  cyberpunk: styleFiles('cyberpunk'),
  newspaper: styleFiles('newspaper'),
  fiendish: styleFiles('fiendish'),
  wanted: styleFiles('wanted'),
  letter: styleFiles('letter'),
  spellbook: styleFiles('spellbook'),
  cipher: styleFiles('cipher'),
  'case-files': styleFiles('case-files'),
};
const FALLBACK_STYLE = 'github';
// Not STYLES[name], which is truthy for names every object inherits, such as toString.
const isStyle = (name) => typeof name === 'string' && Object.hasOwn(STYLES, name);
// A checkout installed before KaTeX was a dependency has none until install.sh runs again; it still converts.
const katex = await import('katex').then(
  (m) => m.default,
  (err) => {
    if (err.code === 'ERR_MODULE_NOT_FOUND') return null;
    throw err;
  },
);
// Added after the style only when the document has a formula, so a document without math prints as before.
// The rules after KaTeX's keep a displayed formula on one page and put a $$ … $$ (1) equation number at the
// right margin, as md2pdf.me does.
const MATH_CSS = katex && require.resolve('katex/dist/katex.min.css');
const EQUATION_NUMBERS = `
.markdown-body eqn { display: block; break-inside: avoid; }
.markdown-body section.eqno { display: flex; align-items: center; }
.markdown-body section.eqno > eqn { flex: 1; margin-left: 3em; }
.markdown-body section.eqno > span { width: 3em; text-align: right; }`;

// Settings shared by the CLI, Finder Quick Action and keyboard shortcut.
const CONFIG_PATH =
  process.env.MD2PDF_CONFIG ??
  join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'md2pdf', 'config.json');

// In the order md2pdf prefers them. Each app's program has the app's name.
const CHROME_APPS = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome Canary'];

const usage = (defaultStyle) => `Usage: md2pdf [options] <file.md>...
       md2pdf --set-style <name> [--option <name>=<choice>]...
       md2pdf --list-styles

Converts each Markdown file to a PDF saved next to it.

Options:
  -o, --output <file>    Output path (only with a single input file)
  -s, --style <name>     Style to use (${Object.keys(STYLES).join(', ')}; default: ${defaultStyle})
      --option <name>=<choice>
                         One of the style's own choices (--list-styles shows them); repeatable
      --css <file>       Extra CSS file applied after the style
  -p, --page-size <size> Letter, A4, Legal, "A4 landscape", "5in 8in", ... (default: Letter)
      --open             Open the PDF when done
      --html             Also write the intermediate .html (for debugging styles)
      --set-style <name> Make <name> the default style (also used by the Finder Quick Action);
                         with --option, also remember those choices for that style
      --list-styles      List styles and their options, marking the default
  -h, --help             Show this help

Environment:
  CHROME_PATH            Path to a Chrome/Chromium binary to use
  MD2PDF_CONFIG          Config file (default: ${CONFIG_PATH})
  MD2PDF_CHROME_TIMEOUT  Seconds Chrome gets to print each document (default: 60)`;

function readConfig() {
  if (!existsSync(CONFIG_PATH)) return {};
  try {
    const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new Error('not a JSON object');
    return config;
  } catch (err) {
    console.error(`md2pdf: ignoring unreadable config ${CONFIG_PATH}: ${err.message}`);
    return {};
  }
}

function writeConfig(config) {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
}

function unknownStyle(name) {
  console.error(`md2pdf: unknown style "${name}". Available: ${Object.keys(STYLES).join(', ')}`);
  process.exit(2);
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  // A browser in /Applications wins over the same browser in ~/Applications, but not over a browser md2pdf prefers.
  const folders = ['/Applications', join(homedir(), 'Applications')];
  const programs = CHROME_APPS.flatMap((app) => folders.map((folder) => join(folder, `${app}.app/Contents/MacOS/${app}`)));
  const found = programs.find((p) => existsSync(p));
  if (found) return found;
  // The Quick Action's notification shows only the first line, and a Quick Action can't see CHROME_PATH.
  throw new Error(
    [
      "Couldn't find Chrome in Applications. Install Google Chrome there.",
      `  md2pdf looks in /Applications and ~/Applications for ${CHROME_APPS.slice(0, -1).join(', ')} or ${CHROME_APPS.at(-1)}.`,
      '  To use a browser installed elsewhere, set CHROME_PATH to the program inside its app:',
      '    CHROME_PATH="/path/to/Google Chrome.app/Contents/MacOS/Google Chrome" md2pdf notes.md',
    ].join('\n'),
  );
}

// A stylesheet's text, with its relative url()s and @imports (a style's bundled fonts, say) made absolute:
// inlined into the page, they would otherwise resolve against the Markdown file's folder. Warns once about
// each file they name that doesn't exist.
const warned = new Set();
function readCss(file) {
  return rewriteUrls(readFileSync(file, 'utf8'), (ref) => {
    const url = new URL(ref, pathToFileURL(file));
    let missing = false;
    try {
      missing = !existsSync(fileURLToPath(url));
    } catch {
      // Not a path this system can name, such as one with an encoded slash; let Chrome try it.
    }
    const warning = `md2pdf: ${file}: no such file: ${ref}`;
    if (missing && !warned.has(warning)) {
      warned.add(warning);
      console.error(warning);
    }
    return url.href;
  });
}

function buildHtml({ markdown, title, baseDir, style, styleOptions, extraCss, pageSize }) {
  const bodyHtml = createRenderer({ hljs, ...(katex && { math: { katex } }) }).render(markdown);
  const math = /<eqn?>/.test(bodyHtml) ? [readCss(MATH_CSS) + EQUATION_NUMBERS] : [];
  // An @import counts only before every other rule, so the --css file's @imports lead the page's CSS: the
  // style then wins ties with the rules they import, while the file's own rules still follow the style.
  const extra = extraCss ? splitImports(readCss(extraCss)) : null;
  // A chosen option's own stylesheets follow the style file of their kind: the on-screen ones go before the
  // style's print file, which is the last of its files, and the print ones after it. A page that embeds the
  // style without its print file then has the same rules in the same order.
  const chosenFiles = optionFiles(style, styleOptions);
  const own = (files) => files.map((file) => join(ROOT, 'styles', file));
  const styleCss = [...STYLES[style].slice(0, -1), ...own(chosenFiles.css), STYLES[style].at(-1), ...own(chosenFiles.printCss)];
  const css = [...(extra ? extra.head : []), ...styleCss.map(readCss), ...math, ...(extra ? [extra.rest] : [])].join('\n');
  const loadFonts = `() => document.fonts.forEach((f) => f.load().catch(() => {}))`;
  // Once its fonts have loaded, a displayed formula wider than the column shrinks to fit. It fits whatever
  // column it ends up in, so the printed page needs no second run. Then a table wider than the printed page
  // fits it, measured at that page's width; it goes second, since fitFormulas resets a formula in a cell.
  const fits = [...(/<eqn>/.test(bodyHtml) ? [fitFormulas] : []), ...(/<table[\s>]/i.test(bodyHtml) ? [fitTables] : [])];
  return buildDocument({
    bodyHtml,
    title,
    css,
    pageSize,
    options: styleOptions,
    // <base> makes relative image/link paths resolve against the Markdown file's folder.
    // Chrome loads a font used only in a page header or footer too late for the PDF, so start every
    // declared font loading now; the PDF waits for those loads with the rest of the page. An imported
    // stylesheet's fonts may not be declared until the page has loaded, so they start then.
    head: `<base href="${pathToFileURL(baseDir + '/').href}">
<script>document.addEventListener('DOMContentLoaded', ${loadFonts});</script>${extra?.head.length ? `
<script>addEventListener('load', ${loadFonts});</script>` : ''}${
      // The print stylesheet shows a collapsed section's content, but can't reach the closed arrow the
      // browser draws for one without a <summary>. Opening each section turns that arrow too. Opening one
      // section of a named group closes the rest, so each leaves its group first.
      /<details[\s/>]/i.test(bodyHtml)
        ? `
<script>document.addEventListener('DOMContentLoaded', () => {
  for (const section of document.querySelectorAll('details')) {
    section.removeAttribute('name');
    section.open = true;
  }
});</script>`
        : ''
    }${fits.length
        ? `
<script>${fits.join('\n')}
addEventListener('load', () => document.fonts.ready.then(() => { ${fits.map((fit) => `${fit.name}();`).join(' ')} }));</script>`
        : ''
    }`,
  });
}

// The temp folders that exist right now, and the Chrome printing, so an interrupt can clean up.
const tempDirs = new Set();
let chromeProc = null;

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

function removeTempDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  tempDirs.delete(dir);
}

// On an interrupt, stop Chrome, wait for it to let go of its profile, remove the temp folders, then
// die of the same signal so the shell sees it. Chrome gets SIGKILL: a Control + C reaches it too, and
// headless Chrome that has had a SIGINT hangs and ignores SIGTERM, outliving md2pdf.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    const die = () => {
      for (const dir of tempDirs) {
        try {
          removeTempDir(dir);
        } catch {
          // Leave a folder that can't be removed rather than miss the others or the signal.
        }
      }
      process.kill(process.pid, signal);
    };
    if (!chromeProc) return die();
    chromeProc.once('close', die);
    chromeProc.kill('SIGKILL');
    setTimeout(die, 5000).unref();
  });
}

// What went wrong and what to do on the first line, the only one the Quick Action's notification shows,
// so it never suggests setting CHROME_PATH, which a Quick Action can't see. The Chrome that ran and its
// own output go below.
function chromeFailed(chrome, first, { output = '', suggestChromePath = true, hint } = {}) {
  const lines = [first];
  if (hint) lines.push(`  ${hint}`);
  if (suggestChromePath) lines.push('  If it keeps failing, set CHROME_PATH to a different Chrome-based browser.');
  lines.push(`  Chrome: ${chrome}`);
  if (output.trim()) lines.push("  Chrome's output:", ...output.trim().split('\n').map((l) => `    ${l}`));
  return new Error(lines.join('\n'));
}

const TRY_AGAIN = 'It may be updating; try again in a moment.';

const MAX_CHROME_TIMEOUT_SECONDS = 86400;
// How long Chrome gets to print one document before md2pdf stops it: far longer than a real print takes.
const CHROME_TIMEOUT_SECONDS = (() => {
  const seconds = Number(process.env.MD2PDF_CHROME_TIMEOUT);
  return seconds > 0 && seconds <= MAX_CHROME_TIMEOUT_SECONDS ? seconds : 60;
})();
// The limit the timeout message suggests trying next.
const longerTimeout = (seconds) => Math.min(Math.ceil(Math.max(seconds * 5, 300)), MAX_CHROME_TIMEOUT_SECONDS);

function cantStart(chrome, err) {
  if (!process.env.CHROME_PATH) return chromeFailed(chrome, `Chrome couldn't start (${err.code ?? err.message}). ${TRY_AGAIN}`);
  let folder = false;
  try {
    folder = statSync(chrome).isDirectory();
  } catch {
    // Missing, or in a folder md2pdf can't read: not a folder it can name.
  }
  if (folder) {
    return chromeFailed(
      chrome,
      `Chrome couldn't start: CHROME_PATH names a folder (${err.code ?? err.message}). ` +
        'For an app, give the program inside it, such as /Applications/Google Chrome.app/Contents/MacOS/Google Chrome.',
      { suggestChromePath: false },
    );
  }
  const why = {
    ENOENT: "there's no file at CHROME_PATH",
    ENOTDIR: "there's no file at CHROME_PATH",
    EACCES: "the file at CHROME_PATH can't be run",
  }[err.code] ?? "the file at CHROME_PATH didn't run";
  return chromeFailed(chrome, `Chrome couldn't start: ${why} (${err.code ?? err.message}). Check that it names a Chrome-based browser.`, {
    suggestChromePath: false,
  });
}

function runChrome(chrome, htmlPath, pdfPath) {
  // A throwaway profile keeps headless Chrome separate from any Chrome you have open.
  const profile = makeTempDir('md2pdf-chrome-');
  const args = [
    '--headless',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--allow-file-access-from-files',
    `--user-data-dir=${profile}`,
    '--no-pdf-header-footer',
    '--virtual-time-budget=10000',
    `--print-to-pdf=${pdfPath}`,
    pathToFileURL(htmlPath).href,
  ];
  return new Promise((resolvePromise, reject) => {
    let proc;
    try {
      proc = chromeProc = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      // Most failures to start arrive as 'error' below; some (ENOTDIR, say) are thrown here.
      removeTempDir(profile);
      reject(cantStart(chrome, err));
      return;
    }
    let stderr = '';
    proc.stderr.on('data', (d) => (stderr += d));
    let timedOut = false;
    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      if (chromeProc === proc) chromeProc = null;
      removeTempDir(profile);
      return true;
    };
    const noResponse = () => {
      if (!settle()) return;
      reject(
        chromeFailed(chrome, `Chrome didn't respond within ${CHROME_TIMEOUT_SECONDS} second${CHROME_TIMEOUT_SECONDS === 1 ? '' : 's'}, so md2pdf stopped it. ${TRY_AGAIN}`, {
          output: stderr,
          hint: CHROME_TIMEOUT_SECONDS < MAX_CHROME_TIMEOUT_SECONDS && `If the document is just slow to print, give Chrome longer: MD2PDF_CHROME_TIMEOUT=${longerTimeout(CHROME_TIMEOUT_SECONDS)} md2pdf notes.md`,
        }),
      );
    };
    // A Chrome that stalls, as it can while it updates itself, never exits on its own. SIGKILL, as for
    // an interrupt; 'close' also waits for Chrome's helpers to let go of stderr, so don't wait on it forever.
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
      setTimeout(noResponse, 5000).unref();
    }, CHROME_TIMEOUT_SECONDS * 1000);
    // A Chrome that fails to start emits 'error' first, and main() may exit before its 'close' arrives.
    proc.on('error', (err) => {
      if (!settle()) return;
      reject(cantStart(chrome, err));
    });
    proc.on('close', (code, signal) => {
      if (timedOut) return noResponse();
      if (!settle()) return;
      if (code === 0 && existsSync(pdfPath)) resolvePromise();
      else if (code === 0) reject(chromeFailed(chrome, `Chrome quit without printing. ${TRY_AGAIN}`, { output: stderr }));
      else {
        const how = signal ? `stopped by ${signal}` : `exit ${code}`;
        reject(chromeFailed(chrome, `Chrome quit before printing (${how}). ${TRY_AGAIN}`, { output: stderr }));
      }
    });
  });
}

// A file's identity, whatever name reaches it: names can differ by case, a symlink or a hard link.
const fileId = (stat) => `${stat.dev}:${stat.ino}`;

// `written` maps each PDF this run has written, by fileId, to the input it came from;
// `inputs` maps each of this run's inputs, by fileId, to its name.
async function convert(input, opts, chrome, written, inputs) {
  const inputPath = resolve(input);
  if (!existsSync(inputPath)) throw new Error(`No such file: ${input}`);
  const source = fileId(statSync(inputPath));
  const stem = basename(inputPath, extname(inputPath));
  const pdfPath = resolve(opts.output ?? join(dirname(inputPath), `${stem}.pdf`));
  const target = statSync(pdfPath, { throwIfNoEntry: false });
  if (target && fileId(target) === source) {
    throw new Error('The PDF would replace the file it is made from; give another path with --output');
  }
  const htmlPath = opts.html && pdfPath.replace(/\.pdf$/i, '') + '.html';
  const htmlTarget = htmlPath && statSync(htmlPath, { throwIfNoEntry: false });
  if (htmlTarget && fileId(htmlTarget) === source) {
    throw new Error('The HTML would replace the file it is made from; give another path with --output');
  }
  if (htmlTarget && inputs.has(fileId(htmlTarget))) {
    throw new Error(`The HTML would replace ${inputs.get(fileId(htmlTarget))}, another input; convert it alone with --output`);
  }
  if (target && written.has(fileId(target))) {
    throw new Error(`${pdfPath} was already written from ${written.get(fileId(target))}; convert it alone with --output`);
  }
  if (!existsSync(dirname(pdfPath))) throw new Error(`No such folder: ${dirname(pdfPath)}`);
  const markdown = readFileSync(inputPath, 'utf8');
  const title = titleOf(markdown, stem);

  const html = buildHtml({
    markdown,
    title,
    baseDir: dirname(inputPath),
    style: opts.style,
    styleOptions: opts.styleOptions,
    extraCss: opts.css && resolve(opts.css),
    pageSize: opts['page-size'],
  });

  const workDir = makeTempDir('md2pdf-');
  try {
    const page = join(workDir, `${stem}.html`);
    writeFileSync(page, html);
    if (htmlPath) writeFileSync(htmlPath, html);
    // Chrome prints into the temp folder: printing over a PDF it can't replace, it reports success.
    const printed = join(workDir, 'print.pdf');
    await runChrome(chrome, page, printed);
    try {
      writeFileSync(pdfPath, readFileSync(printed));
    } catch (err) {
      throw new Error(`Could not write ${pdfPath}: ${err.message.split(',')[0]}`);
    }
  } finally {
    removeTempDir(workDir);
  }
  written.set(fileId(statSync(pdfPath)), input);
  return pdfPath;
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        output: { type: 'string', short: 'o' },
        style: { type: 'string', short: 's' },
        option: { type: 'string', multiple: true },
        css: { type: 'string' },
        'page-size': { type: 'string', short: 'p', default: 'Letter' },
        open: { type: 'boolean' },
        html: { type: 'boolean' },
        'set-style': { type: 'string' },
        'list-styles': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (err) {
    console.error(`md2pdf: ${err.message}\n\nRun md2pdf --help for usage.`);
    process.exit(2);
  }
  const { values: opts, positionals: files } = parsed;
  const config = readConfig();
  const defaultStyle = isStyle(config.style) ? config.style : FALLBACK_STYLE;

  // An --option the style doesn't offer ends the run; one the config remembers only warns, as a style does.
  const badOption = (err) => {
    console.error(`md2pdf: ${err.message}`);
    process.exit(2);
  };
  let chosen;
  try {
    chosen = parsePairs(opts.option ?? []);
  } catch (err) {
    badOption(err);
  }

  if (opts['set-style'] !== undefined) {
    const style = opts['set-style'];
    if (!isStyle(style)) unknownStyle(style);
    let next;
    try {
      next = rememberOptions({ ...config, style }, style, chosen);
    } catch (err) {
      badOption(err);
    }
    writeConfig(next);
    const remembered = describeChosen(storedOptions(next, style).chosen);
    console.log(`Default style is now "${style}"${remembered ? ` (${remembered})` : ''}.`);
    process.exit(0);
  }
  if (opts['list-styles']) {
    for (const name of Object.keys(STYLES)) {
      console.log(`${name === defaultStyle ? '*' : ' '} ${name}`);
      for (const line of optionLines(name, config)) console.log(line);
    }
    process.exit(0);
  }
  if (opts.help || files.length === 0) {
    console.log(usage(defaultStyle));
    process.exit(opts.help ? 0 : 2);
  }
  if (config.style && !isStyle(config.style)) {
    console.error(`md2pdf: config style "${config.style}" no longer exists; using ${FALLBACK_STYLE}`);
  }
  opts.style ??= defaultStyle;
  if (!isStyle(opts.style)) unknownStyle(opts.style);
  const stored = storedOptions(config, opts.style);
  for (const warning of stored.warnings) console.error(`md2pdf: ${warning}`);
  try {
    opts.styleOptions = resolveOptions(opts.style, { ...stored.chosen, ...chosen });
  } catch (err) {
    badOption(err);
  }
  if (!isPageSize(opts['page-size'])) {
    console.error(`md2pdf: unknown page size "${opts['page-size']}". Use one of ${PAPER.join(', ')}, alone or with "landscape", or a width and height such as "5in 8in"`);
    process.exit(2);
  }
  if (opts.output && files.length > 1) {
    console.error('md2pdf: --output can only be used with a single input file');
    process.exit(2);
  }

  let chrome;
  try {
    chrome = findChrome();
  } catch (err) {
    console.error(`md2pdf: ${err.message}`);
    process.exit(1);
  }
  if (!katex) console.error(`md2pdf: KaTeX isn't installed, so formulas print as their source; run ${join(ROOT, 'install.sh')} again`);
  let failed = 0;
  const written = new Map();
  const inputs = new Map();
  for (const file of files) {
    const stat = statSync(resolve(file), { throwIfNoEntry: false });
    if (stat) inputs.set(fileId(stat), file);
  }
  for (const file of files) {
    try {
      const pdf = await convert(file, opts, chrome, written, inputs);
      console.log(pdf);
      if (opts.open) spawn('open', [pdf], { stdio: 'ignore', detached: true }).unref();
    } catch (err) {
      failed++;
      console.error(`md2pdf: ${file}: ${err.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

main();
