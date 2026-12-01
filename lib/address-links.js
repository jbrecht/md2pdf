// A link of more than 12 characters whose text is its own address, such as https://example.org/tickets,
// <secretary@example.org> or [example.org/tickets](https://example.org/tickets), gets
// class="markdown-address", so a justified style can let it break anywhere: unhyphenated (#149), it would
// otherwise drop whole to the next line and leave wide gaps in the line before. CSS alone can't tell it from
// a link with words for text, such as [page two](#two), which must never break mid-word. A shorter address
// stays whole: dropping it leaves a gap no wider than a long word does. Links in tables aren't marked:
// lib/fit.js breaks those at slashes and dots when the table needs it.

const LONGEST_WHOLE = 12;

// The address as it would be written out: no mailto:, no scheme, no slash at the end.
const bare = (href) => href.replace(/^mailto:/i, '').replace(/^[a-z][a-z\d+.-]*:\/\//i, '').replace(/\/$/, '');

export default function addressLinks(md) {
  md.core.ruler.push('address_links', (state) => {
    let cells = 0;
    for (const block of state.tokens) {
      if (block.type === 'td_open' || block.type === 'th_open') cells++;
      if (block.type === 'td_close' || block.type === 'th_close') cells--;
      if (block.type !== 'inline' || cells > 0) continue;
      const children = block.children;
      for (let i = 0; i < children.length; i++) {
        if (children[i].type !== 'link_open') continue;
        const link = children[i];
        let close = i + 1;
        while (close < children.length && children[close].type !== 'link_close') close++;
        const inside = children.slice(i + 1, close);
        i = close;
        const href = link.attrGet('href') ?? '';
        // A link within the document is no address, and idPrefix may already have changed it.
        if (!inside.length || inside.some((t) => t.type !== 'text') || href.startsWith('#')) continue;
        const text = inside.map((t) => t.content).join('');
        const auto = link.markup === 'linkify' || link.markup === 'autolink';
        if (Array.from(text).length > LONGEST_WHOLE && (auto || bare(text) === bare(href))) link.attrJoin('class', 'markdown-address');
      }
    }
  });
}
