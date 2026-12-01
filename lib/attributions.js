// The last paragraph of a quote, when it starts with a dash and a name (`— The Treasurer`; typography has
// already turned `---` and `--` into an em and an en dash) and isn't the quote's only block, gets
// class="markdown-attribution", so a style can set it apart: Newspaper keeps a quote of one block and its
// attribution a pull quote. CSS alone can't tell an attribution from a second paragraph, since it can't
// see the text.

const DASH = /^\s*[—―–]/;
const NAMED = /^\s*[—―–]\s*\S/;

export default function attributions(md) {
  md.core.ruler.push('attributions', (state) => {
    const quotes = [];
    for (const token of state.tokens) {
      if (token.type === 'blockquote_close') {
        const { open, blocks, last, text } = quotes.pop();
        // A callout is a blockquote retagged as a div.
        if (open.tag === 'blockquote' && blocks > 1 && last.type === 'paragraph_open' && NAMED.test(text)) {
          last.attrJoin('class', 'markdown-attribution');
        }
        continue;
      }
      const quote = quotes.at(-1);
      if (quote && token.level === quote.open.level + 1 && token.nesting !== -1) {
        quote.blocks++;
        quote.last = token;
        quote.text = '';
      } else if (quote && token.type === 'inline' && token.level === quote.open.level + 2) {
        // The dash must be plain text, not bold or linked; the name after it may be italic.
        const first = token.children[0];
        quote.text = first?.type === 'text' && DASH.test(first.content) ? token.children.map((child) => child.content).join('') : '';
      }
      if (token.type === 'blockquote_open') quotes.push({ open: token, blocks: 0, last: null, text: '' });
    }
  });
}
