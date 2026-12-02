// Markdown → HTML rendering shared by the CLI and the md2pdf.me website.

import { decodeHTML } from 'entities';
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { full as emoji } from 'markdown-it-emoji';
import callouts from './callouts.js';
import footnotes from './footnotes.js';
import ids, { ID_PREFIX } from './ids.js';
import { describe } from './describe.js';
import mathRules from './math.js';
import { PAPER, isPageSize } from './page-size.js';
import { isOptionName } from './styles.js';
import taskLists from './tasklists.js';
import italicLines from './italic-lines.js';
import addressLinks from './address-links.js';
import attributions from './attributions.js';
import typography from './typography.js';
import wikilinks from './wikilinks.js';

// YAML front matter: a `---` line at the very start of the document, closed by another `---` line.
const FRONT_MATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
// A YAML property, `key: value`.
const YAML_KEY = /^[^\s#:-][^:]*:(?:[ \t]|$)/;
// Any other line properties can have: a `- item`, an indented continuation or a # comment.
const YAML_OTHER = /^(?:-(?:[ \t]|$)|[ \t]+\S|#)/;

// Windows editors start a file with U+FEFF, which isn't whitespace to markdown-it: left in, the first line
// is no longer a heading or the start of front matter.
const withoutByteOrderMark = (s) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

function byteOrderMark(md) {
  md.core.ruler.before('normalize', 'byte_order_mark', (state) => {
    state.src = withoutByteOrderMark(state.src);
  });
}

// The front matter block at the start of `markdown` and the YAML inside it, or null. A `---…---` block
// that isn't YAML properties is Markdown after a divider, as AI answers write it. A # line could be a
// comment or a heading, and a - line a list, so the first other line must be a property.
function frontMatterOf(markdown) {
  const [block, yaml = ''] = markdown.match(FRONT_MATTER) ?? [];
  if (!block) return null;
  const lines = yaml.split(/\r?\n/).filter((line) => line.trim());
  const first = lines.find((line) => !line.trimStart().startsWith('#'));
  const yamlShaped = lines.every((line) => YAML_KEY.test(line) || YAML_OTHER.test(line));
  if (lines.length && !(yamlShaped && first && YAML_KEY.test(first))) return null;
  return { block, yaml };
}

// Leaves front matter (Obsidian, Jekyll, Hugo) out of the output instead of rendering it as a rule and a heading.
function frontMatter(md) {
  md.block.ruler.before('table', 'front_matter', (state, startLine, endLine, silent) => {
    if (startLine !== 0) return false;
    const block = frontMatterOf(state.src)?.block;
    if (!block) return false;
    if (!silent) state.line = block.replace(/\n$/, '').split('\n').length;
    return true;
  });
}

// Heading ids, which [[#Heading]] links must match.
const slugify = (s) => s.trim().toLowerCase().replace(/[^\w\- ]+/g, '').replace(/\s/g, '-');

export const escapeHtml = (s) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// highlight.js takes time that grows with the square of the length on some code, so under a budget a
// longer block is highlighted in pieces of this many characters.
const PIECE = 4096;

// `code` in pieces of at most PIECE characters, each ending at a line break where there is one, and
// never between the halves of a surrogate pair.
function pieces(code) {
  const out = [];
  for (let start = 0; start < code.length; ) {
    let end = Math.min(start + PIECE, code.length);
    if (end < code.length) {
      const lineEnd = code.lastIndexOf('\n', end - 1);
      if (lineEnd >= start) end = lineEnd + 1;
      else if (/[\uD800-\uDBFF]/.test(code[end - 1])) end--;
    }
    out.push(code.slice(start, end));
    start = end;
  }
  return out;
}

// `hljs` is passed in so the CLI can use every language while the website
// ships the smaller common-languages bundle. `math` ({ katex, maxHtml? }) is optional:
// the website loads it on demand when a document contains formulas. `html: false` escapes raw HTML in
// the Markdown instead of passing it through, and `idPrefix` (letters, digits, _ and -, starting with a
// letter and ending in -) starts every id the document gives an element, and every link to one; use both for Markdown you didn't
// write. `highlightBudget` is the milliseconds each render may spend highlighting code, after which code
// is escaped without colour: 100 with `html: false`, otherwise unlimited.
export function createRenderer({ hljs, math, html = true, idPrefix = '', highlightBudget = html ? Infinity : 100 }) {
  if (idPrefix !== '' && !(typeof idPrefix === 'string' && ID_PREFIX.test(idPrefix))) {
    throw new TypeError(`idPrefix must be letters, digits, _ and -, starting with a letter and ending in -: ${JSON.stringify(idPrefix)}`);
  }
  if (!(typeof highlightBudget === 'number' && highlightBudget >= 0)) {
    throw new TypeError(`highlightBudget must be a number of milliseconds, 0 or more: ${String(highlightBudget)}`);
  }
  let spent = 0;
  const highlight = (code, language) => {
    if (spent >= highlightBudget) return escapeHtml(code);
    const start = performance.now();
    const { value } = hljs.highlight(code, { language, ignoreIllegals: true });
    spent += performance.now() - start;
    return value;
  };
  const md = new MarkdownIt({
    html,
    linkify: true,
    typographer: true,
    highlight(code, lang) {
      code = code.replace(/\n$/, '');
      const body = !(lang && hljs.getLanguage(lang))
        ? escapeHtml(code)
        : highlightBudget === Infinity
          ? highlight(code, lang)
          : pieces(code).map((piece) => highlight(piece, lang)).join('');
      return `<pre><code class="hljs${lang ? ` language-${escapeHtml(lang)}` : ''}">${body}</code></pre>`;
    },
  });
  // The budget is for each render.
  const render = md.renderer.render;
  md.renderer.render = function (...args) {
    spent = 0;
    return render.apply(this, args);
  };
  md.use(ids, { slugify, idPrefix })
    .use(footnote)
    .use(footnotes, { idPrefix })
    .use(taskLists)
    .use(italicLines)
    .use(addressLinks)
    .use(attributions)
    .use(typography)
    .use(emoji)
    .use(callouts)
    .use(wikilinks, { slugify })
    .use(frontMatter)
    .use(byteOrderMark);
  if (math) md.use(mathRules, { katex: math.katex, maxHtml: math.maxHtml });
  return md;
}

let titleParser;

// `s` without the spaces and tabs at either end. A regex would take quadratic time on a long run of them.
function trimSpaceTab(s) {
  let start = 0;
  let end = s.length;
  while (start < end && (s[start] === ' ' || s[start] === '\t')) start++;
  while (end > start && (s[end - 1] === ' ' || s[end - 1] === '\t')) end--;
  return s.slice(start, end);
}

// A block scalar's header: > or |, with its chomping and indentation indicators.
const BLOCK_SCALAR = /^[>|][+-]?\d?[+-]?(?:[ \t]+#[^]*)?$/;

// The first `title:` in front matter's YAML that has a value, or ''. A lowercase key only, as YAML's keys
// are case-sensitive. A `>` or `|` block reads as one line, and a quoted value loses its quotes.
function yamlTitle(yaml) {
  const lines = yaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^title:(?:[ \t]|$)/.test(lines[i])) continue;
    let value = trimSpaceTab(lines[i].slice('title:'.length));
    // [^]* and not .*, here and below: a line can hold a lone \r or a line separator, which . stops at, and
    // the search would then run again from every #.
    const quoted = value.match(/^(["'])(.*?)\1[ \t]*(?:#[^]*)?$/);
    if (BLOCK_SCALAR.test(value)) {
      const text = [];
      for (let j = i + 1; j < lines.length && (/^[ \t]/.test(lines[j]) || !lines[j].trim()); j++) text.push(lines[j].trim());
      value = text.filter(Boolean).join(' ');
    } else if (quoted) {
      value = quoted[2];
    } else {
      // A # after a space starts a comment.
      value = value.startsWith('#') ? '' : value.replace(/[ \t]#[^]*$/, '');
    }
    if (value.trim()) return value.trim();
  }
  return '';
}

// Whether a block token is raw HTML, or holds some, whose text matches `pattern`.
const rawHtml = (token, pattern = /^/) =>
  token.type === 'html_block'
    ? pattern.test(token.content)
    : token.type === 'inline' && token.children.some((t) => t.type === 'html_inline' && pattern.test(t.content));

// The document title: the text of the first level-one heading, Markdown or raw HTML, as headingText finds it
// in a render with raw HTML on; else the front matter's `title:`, else the fallback.
export function titleOf(markdown, fallback) {
  if (!titleParser) {
    // Code renders unhighlighted and callouts without icons, with the same text. Each render call starts
    // the icon cap again, so the pieces below would otherwise draw every icon.
    titleParser = createRenderer({ hljs: { getLanguage: () => undefined } });
    titleParser.renderer.rules.callout_title_open = () => '<p class="markdown-alert-title">';
  }
  const env = {};
  const tokens = titleParser.parse(markdown, env);
  // Before the first h1 or raw HTML, a render has no h1 and leaves no tag open, so it can't change what
  // headingText finds: start there. Render in pieces, each ending at a token that may close an h1. No token
  // that ends a piece looks at the next, and none that starts one looks back, so the pieces' text joins as
  // one render's would. Look for the h1 again only once the HTML has doubled, so a document full of </h1 in
  // comments takes linear time; a longer render finds the same first h1.
  const start = tokens.findIndex((t) => (t.type === 'heading_open' && t.tag === 'h1') || rawHtml(t));
  let heading;
  let html = '';
  let scanned = -1;
  for (let from = start, end = start; start >= 0 && end < tokens.length && heading === undefined; end++) {
    const t = tokens[end];
    const last = end === tokens.length - 1;
    if (!last && !(t.type === 'heading_close' && t.tag === 'h1') && !rawHtml(t, /<\/h1/i)) continue;
    html += titleParser.renderer.render(tokens.slice(from, end + 1), titleParser.options, env);
    from = end + 1;
    if (last || html.length >= 2 * scanned) {
      scanned = html.length;
      heading = firstHeading(html);
    }
  }
  return heading || yamlTitle(frontMatterOf(withoutByteOrderMark(markdown))?.yaml ?? '') || fallback;
}

// A quoted CSS string, safe inside a <style> element.
export const cssString = (s) =>
  `"${s.replace(/[\\"]/g, '\\$&').replace(/[\0-\x1f\x7f<]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;

const TEX = /<annotation encoding="application\/x-tex">([^<]*)<\/annotation>/;

// `html` with each formula in <eq> or <eqn> as its TeX between $ or $$, taken from KaTeX's MathML. A
// formula without it, such as one that failed to render, is left as it is.
function formulasAsTex(html) {
  for (const [tag, dollars] of [['eq', '$'], ['eqn', '$$']]) {
    const parts = html.split(`</${tag}>`);
    html = parts
      .map((part, i) => {
        if (i === parts.length - 1) return part;
        const at = part.lastIndexOf(`<${tag}>`);
        const tex = at < 0 ? undefined : part.slice(at).match(TEX)?.[1];
        return tex === undefined ? `${part}</${tag}>` : `${part.slice(0, at)}${dollars}${tex}${dollars}`;
      })
      .join('');
  }
  return html;
}

// A comment, or a tag whose > may sit in a quoted attribute value; a quote opens a value only after =. Every
// alternative matches once it starts, so a scan never backs up, and an unclosed comment, tag or quote runs
// to the end, as in a browser.
const TAG = /<!--(?:-?>|[\s\S]*?(?:-->|$))|<[a-zA-Z/!?](?:[^>=]|=[\t\n\f\r ]*(?:"[^"]*(?:"|$)|'[^']*(?:'|$))?)*>?/g;
const H1_OPEN = /^<h1[\t\n\f\r />]/i;
const H1_CLOSE = /^<\/h1[\t\n\f\r />]/i;

// The text of the first <h1> in rendered HTML, as a browser shows it, or undefined if no <h1> is closed. Raw
// HTML can write the h1 in any case, inside a comment or with entities. A formula in it shows as its TeX.
function firstHeading(html) {
  let start = -1;
  TAG.lastIndex = 0;
  for (let tag; (tag = TAG.exec(html)); ) {
    if (start < 0) {
      if (H1_OPEN.test(tag[0])) start = TAG.lastIndex;
    } else if (H1_CLOSE.test(tag[0])) {
      return decodeHTML(formulasAsTex(html.slice(start, tag.index)).replace(TAG, '')).trim();
    }
  }
  return undefined;
}

// The text of the first <h1> in rendered HTML, as a browser shows it, or '' if there is none.
export function headingText(html) {
  return firstHeading(html) ?? '';
}

export { isPageSize };

// A complete printable HTML document. `css` is the style's on-screen stylesheet followed by its print
// stylesheet, written as given but for a \ before the / of each </style, in any case: the same in CSS, and
// it can't end the element. `head` and `bodyHtml` are written as given. `pageSize` must pass isPageSize, or this throws.
// `options` is the style's choices for this document, { option: choice }, as resolveOptions returns them: each
// becomes a data-md2pdf-option-<option> attribute on the article. A name or choice that isn't lowercase
// letters, digits and hyphens throws, since it is written into the page.
// Styles can show the first heading in a running header with `content: var(--document-title)`.
export function buildDocument({ bodyHtml, title, css, pageSize = 'Letter', head = '', options = {} }) {
  if (!isPageSize(pageSize)) {
    throw new TypeError(
      `buildDocument: pageSize ${describe(pageSize)} isn't a page size. Use auto, portrait or landscape, a paper name (${PAPER.join(', ')}) alone or with portrait or landscape, or one or two lengths such as "5in 8in"`,
    );
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`buildDocument: options must be an object of option names and choices, not ${Array.isArray(options) ? 'an array' : describe(options)}`);
  }
  const attributes = Object.entries(options).map(([name, choice]) => {
    if (!isOptionName(name) || !isOptionName(choice)) {
      throw new TypeError(
        `buildDocument: option ${describe(name)} with choice ${describe(choice)} isn't a style option. Names and choices are lowercase letters, digits and hyphens`,
      );
    }
    return ` data-md2pdf-option-${name}="${choice}"`;
  });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
${head}
<style>
${String(css).replace(/<\/(style)/gi, '<\\/$1')}
@page { size: ${pageSize}; }
:root { --document-title: ${cssString(headingText(bodyHtml))}; }
</style>
</head>
<body>
<article class="markdown-body"${attributes.join('')}>
${bodyHtml}
</article>
</body>
</html>`;
}
