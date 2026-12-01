// A paragraph that is italic from start to end, such as `*Third disappearance since August*`, gets
// class="markdown-italic-line", so a style can set it apart: Newspaper makes one under a ## headline its
// deck. CSS alone can't tell it from a paragraph that only begins with an italic word, since it can't see
// the plain text beside the italic.

export default function italicLines(md) {
  md.core.ruler.push('italic_lines', (state) => {
    const tokens = state.tokens;
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i].type !== 'inline' || tokens[i - 1].type !== 'paragraph_open') continue;
      const children = tokens[i].children;
      if (children.length < 3 || children[0].type !== 'em_open' || children.at(-1).type !== 'em_close') continue;
      // The first italic run must close only at the end: `*one* and *two*` starts and ends in italic but
      // has plain text between.
      let depth = 0;
      let whole = true;
      for (let k = 0; k < children.length - 1; k++) {
        if (children[k].type === 'em_open') depth++;
        else if (children[k].type === 'em_close' && --depth === 0) {
          whole = false;
          break;
        }
      }
      if (whole) tokens[i - 1].attrJoin('class', 'markdown-italic-line');
    }
  });
}
