// Shrinks each displayed formula under `root` that is wider than its column until it fits, on screen and
// in print. KaTeX draws a displayed formula as one line that never wraps, so a long one runs off the page.
//
// Runs in the browser, once the page is rendered and its fonts have loaded. It measures each formula's
// width in proportion to its font size, which doesn't depend on the column, and sizes it with container
// query units. So the browser fits it to whatever column it ends up in, including the printed page's,
// which a script can't measure: when printing starts, the page is still laid out at screen width. A
// formula that fits keeps its size. Running it again is harmless.
//
// Self-contained, so the CLI can put its source in the page. md2pdf.me fits formulas its own way, with
// the page's width, which its preview knows.
export function fitFormulas(root = document) {
  for (const formula of root.querySelectorAll('eqn > .katex-display > .katex')) {
    const display = formula.parentElement;
    const section = display.parentElement.parentElement;
    if (!section) continue;
    formula.style.fontSize = '';
    display.style.containerType = '';
    display.style.width = 'max-content';
    // A \tag number sits at the column's edge, outside the formula's own width. The formula is centred,
    // so clearing the number takes its width on both sides.
    const tag = formula.querySelector('.katex-html > .katex-tag');
    const width = formula.getBoundingClientRect().width + 2 * (tag?.getBoundingClientRect().width ?? 0);
    display.style.width = '';
    const size = parseFloat(getComputedStyle(formula).fontSize);
    const parentSize = parseFloat(getComputedStyle(display).fontSize);
    if (!(width > 0 && size > 0 && parentSize > 0)) continue;
    // The container is the formula's own block, whose margins collapse with the text around it as before:
    // a container's children's margins don't. A container sizes without its content, so one in a box that
    // sizes to its content, such as a table cell, would collapse it. Leave such a formula as it was.
    const before = section.getBoundingClientRect().width;
    display.style.containerType = 'inline-size';
    if (section.getBoundingClientRect().width !== before) {
      display.style.containerType = '';
      continue;
    }
    // Only the formula's own text scales, so the space above and below it stays the style's. Glyphs land on
    // rounded positions, so a formula's width doesn't scale exactly with its size: 99% of the column leaves room.
    formula.style.fontSize = `min(${size / parentSize}em, calc(99cqi * ${size / width}))`;
  }
}

// Fits each table under `root` that runs past its box on the printed page, so every column prints. KaTeX's
// formulas never wrap, and a cell can't be narrower than its longest word, so a table of long words or a
// long formula can be wider than the page.
//
// Runs in the browser after fitFormulas, which resets every displayed formula's size, once the page is
// rendered and its fonts have loaded. A table's width depends on the column it ends up in, so it lays the
// page out at the printed column's width, read from the page's @page rules, while it measures. Then, for a
// table that runs past its box, working on the columns whose longest word is longer than 8 characters,
// widest column first, measuring after each, until it fits:
//   1. The code and links in their body cells, then in their headers, may break after a slash; if that
//      isn't enough, before a dot or an underscore too. A break that doesn't narrow its column is taken back.
//   2. If that isn't enough, a formula in one of its cells shrinks, down to half size.
//   3. If that isn't enough, those columns' body cells break their words anywhere, still at a slash, a dot
//      or an underscore where they can. A break that doesn't narrow its column is taken back. If the table
//      still doesn't fit, those columns' headers break too, all at once, so the broken columns share the
//      width; then every cell.
//   4. Its formulas then grow back as large as fits, or shrink further if they must. Code or a link no
//      wider than its column's longest unbroken piece is kept whole, unless its cell breaks anywhere.
// A table that fits isn't written to, so it prints as it did. If the printed width can't be read, nothing
// changes. Running it again is harmless.
//
// A style that prints in columns fits its tables to the page's width all the same, and runs a list, quote
// or other block that holds one across the columns. It names its columns in --md2pdf-print-columns and
// --md2pdf-print-column-gap on .markdown-body, since its print rules aren't on while this runs. Then each
// of the document's own blocks whose tables all fit one printed column as they are, with no word broken,
// is marked data-md2pdf-in-column, for the style to leave in its column.
//
// Self-contained, so the CLI can put its source in the page.
export function fitTables(root = document) {
  const FIT = 'data-md2pdf-fit';
  // Puts back an element's style attribute as it was. Chrome keeps an empty one after a script has
  // written its style, even through removeAttribute, unless the attribute is set first.
  const restore = (el, style) => {
    el.setAttribute('style', style ?? '');
    if (style === null) el.removeAttribute('style');
  };
  const unset = (el, ...properties) => {
    for (const property of properties) el.style.removeProperty(property);
    restore(el, el.getAttribute('style') || null);
    el.removeAttribute(FIT);
  };
  for (const wbr of root.querySelectorAll(`wbr[${FIT}]`)) {
    const parent = wbr.parentNode;
    wbr.remove();
    parent.normalize();
  }
  for (const el of root.querySelectorAll(`[${FIT}]`)) unset(el, 'overflow-wrap', 'font-size');
  const IN_COLUMN = 'data-md2pdf-in-column';
  for (const el of root.querySelectorAll(`[${IN_COLUMN}]`)) el.removeAttribute(IN_COLUMN);
  const tables = [...root.querySelectorAll('table')];
  if (!tables.length) return;

  // The printed page's width and side margins: the last rule without a page selector that sets each.
  const page = {};
  const read = (rules) => {
    for (const rule of rules) {
      if (rule instanceof CSSPageRule) {
        if (rule.selectorText) continue;
        for (const name of ['size', 'margin-left', 'margin-right']) {
          const value = rule.style.getPropertyValue(name);
          if (value) page[name] = value;
        }
      } else if (rule instanceof CSSImportRule) {
        if (!rule.media.length || [...rule.media].some((m) => /\b(all|print)\b/i.test(m) && !/\bnot\b/i.test(m))) {
          try {
            read(rule.styleSheet.cssRules);
          } catch {
            // A stylesheet from another origin can't be read.
          }
        }
      } else if (rule instanceof CSSMediaRule) {
        if ([...rule.media].some((m) => /\b(all|print)\b/i.test(m) && !/\bnot\b/i.test(m))) read(rule.cssRules);
      } else if (rule.cssRules && !(rule instanceof CSSStyleRule)) {
        read(rule.cssRules);
      }
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      read(sheet.cssRules);
    } catch {
      // As above.
    }
  }
  const html = document.documentElement;
  const box = document.createElement('div');
  box.style.cssText = 'position: absolute; visibility: hidden; height: 0; padding: 0; border: 0';
  const probe = box.cloneNode();
  box.append(probe);
  html.append(box);
  const px = (length) => {
    if (!length || /v(w|h|min|max)$/i.test(length)) return NaN;
    probe.style.width = '';
    probe.style.width = length;
    return probe.style.width ? probe.getBoundingClientRect().width : NaN;
  };
  const PAPER = {
    a5: ['148mm', '210mm'], a4: ['210mm', '297mm'], a3: ['297mm', '420mm'], b5: ['176mm', '250mm'],
    b4: ['250mm', '353mm'], 'jis-b5': ['182mm', '257mm'], 'jis-b4': ['257mm', '364mm'],
    letter: ['8.5in', '11in'], legal: ['8.5in', '14in'], ledger: ['11in', '17in'],
  };
  // Chrome prints `auto`, or an orientation alone, on Letter paper.
  const words = (page.size || 'auto').trim().toLowerCase().split(/\s+/);
  const paper = PAPER[words.find((word) => PAPER[word]) ?? 'letter'];
  const width = /^[\d.+]/.test(words[0]) ? px(words[0]) : px(words.includes('landscape') ? paper[1] : paper[0]);
  // A margin in % is a share of the page's width.
  box.style.width = `${width}px`;
  const column = width - px(page['margin-left']) - px(page['margin-right']);
  box.remove();
  if (!(column > 0)) return;

  // How far a table reaches past its box.
  const reach = (table) => {
    const parent = table.parentElement;
    const s = getComputedStyle(parent);
    const edge = parent.getBoundingClientRect().right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight);
    let right = table.getBoundingClientRect().right;
    for (const row of table.rows) right = Math.max(right, row.getBoundingClientRect().right);
    return right - edge;
  };

  // Marks the blocks that can stay in a printed column. Runs before any table is fitted, so each is
  // measured as it is.
  const markInColumn = (body) => {
    const blocks = [...body.children].filter((block) => block.localName !== 'table' && block.querySelector('table'));
    if (!blocks.length || !getComputedStyle(body).getPropertyValue('--md2pdf-print-columns').trim()) return;
    // The browser works out the column's width, which depends on how many fit the page.
    const columns = document.createElement('div');
    columns.style.cssText =
      'visibility: hidden; height: 0; margin: 0; padding: 0; border: 0; columns: var(--md2pdf-print-columns); column-gap: var(--md2pdf-print-column-gap, normal)';
    const one = columns.appendChild(document.createElement('div'));
    body.append(columns);
    const [all, width] = [columns, one].map((el) => el.getBoundingClientRect().width);
    columns.remove();
    // One column is the page's width, where a block that spans it prints the same.
    if (!(width > 0 && width < all - 1)) return;
    const before = body.getAttribute('style');
    body.style.boxSizing = 'content-box';
    // 2px narrower than the column, so a rounding difference from the printed column's width can't push
    // a table that just fits here past its column there: one past the page's edge shrinks every page.
    body.style.width = `${width - 2}px`;
    try {
      const fitting = blocks.filter((block) =>
        [...block.querySelectorAll('table')].every((table) => table.getClientRects().length && table.parentElement && !(reach(table) > 1)),
      );
      for (const block of fitting) block.setAttribute(IN_COLUMN, '');
    } finally {
      restore(body, before);
    }
  };

  const style = html.getAttribute('style');
  html.style.width = `${column}px`;
  try {
    for (const body of new Set(tables.map((table) => table.closest('.markdown-body')))) if (body) markInColumn(body);
    for (const table of tables) fit(table);
  } finally {
    restore(html, style);
  }

  function fit(table) {
    const past = () => reach(table);
    // A table is fitted when it runs past its box by more than a pixel: less only reaches into the page
    // margin, and the slack keeps a rounding difference from the printed page's width from changing a table
    // that fits. Fitted, it stays inside its box.
    if (!table.parentElement || !(past() > 1)) return;
    const fits = () => past() <= 0;

    // The table's own cells, by column. A cell that spans columns is broken only with every cell (step 3).
    const columns = [];
    const taken = [];
    [...table.rows].forEach((row, r) => {
      let c = 0;
      for (const cell of row.cells) {
        while (taken[r]?.[c]) c++;
        for (let i = 0; i < (cell.rowSpan || 1); i++) {
          for (let j = 0; j < cell.colSpan; j++) (taken[r + i] ??= [])[c + j] = true;
        }
        if (cell.colSpan === 1) (columns[c] ??= []).push(cell);
        c += cell.colSpan;
      }
    });
    // Each column's width with every cell at its narrowest, as wide as its longest word or formula.
    const narrowest = () => {
      const before = table.getAttribute('style');
      table.style.width = 'min-content';
      const widths = columns.map((cells) => {
        if (!cells?.length) return 0;
        const s = getComputedStyle(cells[0]);
        const edges = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, p) => sum + parseFloat(s[p]), 0);
        return cells[0].getBoundingClientRect().width - edges;
      });
      restore(table, before);
      return widths;
    };
    const eight = (cell) => {
      const span = document.createElement('span');
      span.style.cssText = 'position: absolute; visibility: hidden; width: 8ch; padding: 0; border: 0';
      cell.append(span);
      const width = span.getBoundingClientRect().width;
      span.remove();
      return width;
    };
    // The code and links in a cell, each with its text: the outermost of each, and none in a formula or in
    // a table inside the cell.
    const spans = (cell) =>
      [...cell.querySelectorAll('code, a')].filter(
        (el) => el.closest('td, th') === cell && !el.parentElement.closest('code, a, .katex') && !el.closest('.katex'),
      );
    // Lets `el`'s text break after a slash, and with `dots`, before a dot or an underscore, with a <wbr>,
    // which prints nothing. Never inside the characters its text starts or ends with (`@scope`, `.hidden`,
    // `~/`, `../`, `__init__`, `etc.`), within a run (`//`, `...`), or at a dot between digits (`2.5.0`).
    // Returns the <wbr>s it adds.
    const LEAD = /^[@.~/_]*/;
    const soften = (el, dots) => {
      const texts = [];
      const have = new Set();
      let text = '';
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === Node.TEXT_NODE) {
            texts.push([child, text.length]);
            text += child.data;
          } else if (child.localName === 'wbr') {
            have.add(text.length);
          } else if (child.nodeType === Node.ELEMENT_NODE && !child.classList.contains('katex')) {
            walk(child);
          }
        }
      };
      walk(el);
      const start = LEAD.exec(text)[0].length;
      const end = text.search(/[._]*$/);
      const at = [];
      for (let i = start + 1; i < end; i++) {
        const [before, here] = [text[i - 1], text[i]];
        if (before === '/' && here !== '/' && !/\s/.test(here)) at.push(i);
        else if (dots && /[._]/.test(here) && !/[._/\s]/.test(before)) {
          const next = text.slice(i).match(/^[._]+(.)/)?.[1];
          if (next && !/\s/.test(next) && !(here === '.' && /\d/.test(before) && /\d/.test(next))) at.push(i);
        }
      }
      const added = [];
      for (const i of at.reverse()) {
        if (have.has(i)) continue;
        const [node, offset] = texts.findLast(([, offset]) => offset < i) ?? [];
        if (!node || i > offset + node.data.length) continue;
        const wbr = document.createElement('wbr');
        wbr.setAttribute(FIT, '');
        if (i < offset + node.data.length) node.splitText(i - offset);
        node.after(wbr);
        added.push(wbr);
      }
      return added;
    };
    const softenAll = (cells, dots) => cells.flatMap((cell) => spans(cell).flatMap((el) => soften(el, dots)));
    // Takes back <wbr>s, keeping where each went, so they can be put back.
    const removed = [];
    const takeBack = (wbrs) => {
      for (const wbr of wbrs) {
        removed.push(wbr.parentNode);
        wbr.remove();
      }
    };
    const mark = (cell) => {
      cell.style.overflowWrap = 'anywhere';
      cell.setAttribute(FIT, '');
      return softenAll([cell], true);
    };
    const long = (widths, c) => columns[c]?.length && widths[c] > eight(columns[c][0]);
    const body = (c) => columns[c].filter((cell) => cell.localName === 'td');
    const head = (c) => columns[c].filter((cell) => cell.localName === 'th');
    // Applies `step` to some of the cells of the long columns, widest first, until the table fits. `step`
    // returns a function that takes it back, which runs if it doesn't narrow its column. Returns whether
    // the table fits.
    const widestFirst = (cellsOf, step) => {
      const tried = new Set();
      while (!fits()) {
        const widths = narrowest();
        let best = -1;
        widths.forEach((w, c) => {
          if (!tried.has(c) && long(widths, c) && cellsOf(c).length && (best < 0 || w > widths[best])) best = c;
        });
        if (best < 0) return false;
        tried.add(best);
        const undo = step(cellsOf(best));
        if (undo && narrowest()[best] >= widths[best] - 0.5) undo();
      }
      return true;
    };
    // Breaks the code and links of the long columns at slashes, then at dots and underscores too: body
    // cells, then headers. Returns whether the table fits.
    const breakNaturally = () =>
      columns.some((cells) => cells?.some((cell) => spans(cell).length)) &&
      [false, true].some((dots) =>
        [body, head].some((cellsOf) =>
          widestFirst(cellsOf, (cells) => {
            const wbrs = softenAll(cells, dots);
            return wbrs.length && (() => takeBack(wbrs));
          }),
        ),
      );
    // Breaks the body cells of the long columns anywhere. Returns whether the table fits.
    const breakBodies = () =>
      widestFirst(body, (cells) => {
        const wbrs = cells.flatMap(mark);
        return () => {
          takeBack(wbrs);
          for (const cell of cells) unset(cell, 'overflow-wrap');
        };
      });
    // Keeps whole, one at a time, the code and links whose break points don't narrow their column at its
    // narrowest: those no wider than its longest unbroken piece. A <wbr> doesn't change a column's widest
    // either, so no column's width changes. A cell that breaks anywhere keeps its break points, which it
    // breaks at first.
    const keepWhole = () => {
      const widths = narrowest();
      const softened = new Map();
      for (const wbr of table.querySelectorAll(`wbr[${FIT}]`)) {
        const cell = wbr.closest('td, th');
        if (cell.closest('table') !== table || cell.hasAttribute(FIT)) continue;
        const c = columns.findIndex((cells) => cells?.includes(cell));
        if (c >= 0) softened.set(spans(cell).find((el) => el.contains(wbr)), c);
      }
      for (const [el, c] of softened) {
        const wbrs = [...el.querySelectorAll(`wbr[${FIT}]`)];
        const places = wbrs.map((wbr) => wbr.previousSibling);
        takeBack(wbrs);
        if (narrowest()[c] > widths[c] + 0.5) {
          wbrs.forEach((wbr, i) => places[i].after(wbr));
          removed.splice(removed.length - wbrs.length);
        }
      }
    };

    // Its formulas: displayed ones, and inline ones with a part longer than 8 characters that can't wrap.
    const formulas = [...table.querySelectorAll(':is(td, th) .katex')]
      .filter((formula) => formula.closest('table') === table)
      .filter((formula) => {
        if (formula.parentElement.classList.contains('katex-display')) return true;
        const parts = [...formula.querySelectorAll(':scope > .katex-html > .base')];
        return parts.some((part) => part.getBoundingClientRect().width > eight(formula.closest('td, th')));
      })
      .map((formula) => [formula, parseFloat(getComputedStyle(formula).fontSize) / parseFloat(getComputedStyle(formula.parentElement).fontSize)]);
    const scale = (factor) => {
      for (const [formula, size] of formulas) {
        formula.style.fontSize = `${size * factor}em`;
        formula.setAttribute(FIT, '');
      }
    };
    // The largest size from `small`, at which the table fits, up to `large`. At full size, they're left as
    // they were.
    const largest = (small, large) => {
      scale(large);
      if (fits()) {
        if (large === 1) for (const [formula] of formulas) unset(formula, 'font-size');
        return;
      }
      while (large - small > 0.01) {
        const middle = (small + large) / 2;
        scale(middle);
        if (!fits()) large = middle;
        else small = middle;
      }
      scale(small);
    };

    const sizeFormulas = () => {
      if (!formulas.length) return;
      if (fits()) return largest(0.5, 1);
      scale(0.05);
      if (!fits()) scale(0.5);
      else largest(0.05, 0.5);
    };
    const place = () => {
      if (breakNaturally()) return;
      if (formulas.length) {
        scale(0.5);
        if (fits()) return largest(0.5, 1);
      }
      if (!breakBodies()) {
        const widths = narrowest();
        columns.forEach((cells, c) => long(widths, c) && cells.forEach(mark));
        if (!fits()) for (const row of table.rows) for (const cell of row.cells) mark(cell);
      }
      sizeFormulas();
    };
    place();
    keepWhole();
    for (const parent of new Set(removed)) parent.normalize();
  }
}
