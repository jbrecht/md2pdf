// A quote's attribution, a dash and a name at its end (`— The Treasurer`; typography has already turned
// `---` and `--` into an em and an en dash), gets class="markdown-attribution", so a style can set it
// apart: Newspaper keeps a quote of one block and its attribution a pull quote. When it's the quote's last
// paragraph, after a blank `>` line, the paragraph gets the class. When it's the last line of the quote's
// only paragraph, that line is wrapped in a span with the class, so the paragraph stays one and a style
// that ignores the class lays it out as before. CSS alone can't tell an attribution from other text, since
// it can't see the text.

const DASH = /^\s*[—―–]/;
const NAMED = /^\s*[—―–]\s*\S/;
// The end of a sentence or of a quotation: a line that follows one isn't the rest of its sentence.
const ENDED = /[.!?…”’"'»]\s*$/;

// The dash must be plain text, not bold or linked; the name after it may be italic.
function named(children) {
  const first = children[0];
  return first?.type === 'text' && DASH.test(first.content) && NAMED.test(children.map((child) => child.content).join(''));
}

// Wraps the paragraph's last line in a span when it's an attribution. A last line that starts with a dash
// is often something else, so the text before it must end a sentence or a quotation (`for an hour` /
// `— and then I laughed` is one sentence) and must not itself start with a dash (dialogue). The line break
// before it must be outside any Markdown emphasis or link, or the span would open inside an <em> and close
// outside it.
function markLastLine(state, children) {
  let at = -1;
  let depth = 0;
  let depthAt = 0;
  children.forEach((child, i) => {
    depth += child.nesting;
    if (child.type === 'softbreak' || child.type === 'hardbreak') {
      at = i;
      depthAt = depth;
    }
  });
  if (at === -1 || depthAt !== 0 || !named(children.slice(at + 1))) return;
  const before = children.slice(0, at);
  if (!ENDED.test(before.map((child) => child.content).join('')) || (before[0].type === 'text' && DASH.test(before[0].content))) return;
  const open = new state.Token('span_open', 'span', 1);
  open.attrSet('class', 'markdown-attribution');
  children.splice(at + 1, 0, open);
  children.push(new state.Token('span_close', 'span', -1));
}

export default function attributions(md) {
  md.core.ruler.push('attributions', (state) => {
    const quotes = [];
    for (const token of state.tokens) {
      if (token.type === 'blockquote_close') {
        const { open, blocks, last, inline } = quotes.pop();
        // A callout is a blockquote retagged as a div.
        if (open.tag !== 'blockquote' || last?.type !== 'paragraph_open' || !inline) continue;
        // A paragraph that starts with a dash is an attribution only after another block: alone, it's the quote.
        if (blocks === 1) markLastLine(state, inline.children);
        else if (named(inline.children)) last.attrJoin('class', 'markdown-attribution');
        continue;
      }
      const quote = quotes.at(-1);
      if (quote && token.level === quote.open.level + 1 && token.nesting !== -1) {
        quote.blocks++;
        quote.last = token;
        quote.inline = null;
      } else if (quote && token.type === 'inline' && token.level === quote.open.level + 2) {
        quote.inline = token;
      }
      if (token.type === 'blockquote_open') quotes.push({ open: token, blocks: 0, last: null, inline: null });
    }
  });
}
