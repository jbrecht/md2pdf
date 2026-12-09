# Browser print faults, and the fixes that worked

Each of these cost a review round or a reprint when it was found. They are faults in the browsers, not in any one style, so they apply to every style that uses the same CSS. They are grouped by CSS feature; the browser is named in each. Where a number is given it is the issue or PR that found it.

When you find a new one, add it under its feature, in the same PR as the style that found it.

## Fonts and text

- **Safari copies ligatures as the wrong characters** ("The" pastes as "!e") from its PDFs. Every on-screen file ends with the rule that turns them off for Safari's print, and a test enforces it (#72). Setting `font-feature-settings` or the `font` shorthand on any descendant undoes it.
- **Safari fakes a missing bold** by drawing the letters several times, and the copied text repeats the word. A body face needs a real bold; a one-weight display face needs `font-weight: inherit` on bold wherever it is set (Wanted, #182).
- **Chrome embeds a variable font as unhinted Type 3**, so hairlines vanish on screen, and the test helper that reads `/BaseFont` doesn't see the font at all. Bundle a static instance (Newspaper, #69).
- **A print dialog loads only the faces the document uses.** A page-margin box in a weight or style the body never uses prints in a fallback from Chrome's dialog, while the CLI, which preloads every face, prints it correctly (Fiendish, #70).
- **Chrome ignores `lining-nums` in a page-margin box.** Old-style figures sink among capitals; use a face with lining figures there.
- **Safari ignores `text-transform` on `::first-line`.** Use `font-variant-caps: all-small-caps`.
- **Safari prints about 6% larger** than Chrome and Firefox, so a page that is just full in Chrome spills in Safari.

## Lists and footnotes

- **Safari ignores `content` on `::marker`** and prints plain "1.". Set the numbering with `list-style-type` as well (`lower-roman`, then `lower-alpha` for nested lists), and `decimal` on `.footnotes ol` so footnotes don't inherit it.
- **Safari clips footnote numbers at the text area's edge**: WebKit leaves its own gap of about 6–8px after an outside marker. Indent the list at least `2em` and check two-digit numbers (`<ol class="footnotes-list" start="88">`), not only 1–9: Sandwake's indent cleared 1–9 and clipped 10 and up (#64). Aim for at least 2pt of clearance.
- Keep footnote numbers upright and large enough to see; an italic old-style "1" disappears at footnote size.

## Drop caps

- `initial-letter: 3` works in Chrome and Safari. **Chrome ignores `margin-right` on the sunk letter**: set the gap with `padding-right`.
- Give the paragraph `display: flow-root`, or a short first paragraph lets the next block wrap around the letter.
- **Firefox has no `initial-letter`**: give it a fallback inside `@supports not`, such as a raised initial.
- **A link, code or key that opens the paragraph** takes the cap, and a link's underline then runs under it. Exclude those paragraphs: `p:not(:has(> a:first-child)):not(:has(> code:first-child)):not(:has(> kbd:first-child)):not(:has(> :first-child > code:first-child)):not(:has(> :first-child > kbd:first-child))`. Don't remove the link's underline instead: `> a:first-child` also matches a link in mid-sentence.

## Links and code

- **A link's underline runs through an inline code box.** Use `a > code { display: inline-block; max-width: 100%; overflow-wrap: anywhere }` with its border in `currentColor`. Not `a:has(> code) { text-decoration: none }`, which strips the underline from the link's other words.
- Copy an existing style's block that resets `.hljs` and its token classes before applying the style's own colours, so a host page's highlight.js theme can't override them.

## Tables

- **Smaller table headings drift out of their columns**, because `em` padding shrinks with the font size. Scale the side padding back to the cells' size, for example `calc(0.7em / 0.76)` for headings at `0.76em`.
- **One element wider than the page makes Chrome shrink the whole document** to fit. Every page then differs a little from a print without it, which reads as a fault everywhere. Look for an overflow before suspecting anything else (#157).

## Frames, borders and ornaments

- **Anything drawn outside its box prints in the wrong place.** In Chrome, an `outline` with a positive offset, or an outer shadow, prints its top edge at the foot of the previous page when the block moves to the next one. In Firefox, an inset `box-shadow` prints unevenly. For a double frame use a `border` plus an `outline` with a negative `outline-offset`, as Elvish's callouts do.
- **Safari prints a thin `double` border as one thick bar** at ordinary zoom: a 3pt double leaves a 1pt gap that fills in. Draw the second line as a solid `linear-gradient(c, c)` layer inside the box, with the gap you want (Cipher's quote, #203).
- **Chrome prints a solid block beside an element with a CSS mask.** Use SVG data-URL backgrounds.
- **Firefox splits an `hr` ornament across pages** without `break-inside: avoid`.
- **Safari prints a gradient's `transparent` stops black**, and drops the horizontal lines of a gradient grid. Draw segmented bars as separate solid layers, `linear-gradient(c, c)` with a position and size each, and grids as an SVG tile in a solid colour. No alpha (Cyberpunk, #71).
- **An ornament on a floated picture travels with it only if it belongs to the float.** Case Files clips a picture to the side of the page: the paragraph holding the picture is the float, and the paperclip is that paragraph's `::before`, so a page break that moves the picture moves the clip too. Blocks with a border or a fill (headings, quotes, callouts, code, tables, rules) `clear` the float, or their box runs under the picture (#206).
- **A slanted edge drawn as a hard-stop diagonal gradient** (`linear-gradient(to top right, c1 50%, c2 50%)`, two solid colours) printed from the CLI as a plain rectangle, with a seam beside the layer next to it; the cause wasn't pinned down (Case Files' folder tab, #206). `clip-path: polygon(…)` on the box itself, filled with one solid colour, printed in Chrome and through WebKit; it clips only the box's own painting.
- **A framed picture that fails or is still loading stretches its frame across the page** in Chrome and Firefox, one line tall, with the alt text in it, so it reads as a caption plate; Safari shrinks it to the alt text. `display: table` with `aspect-ratio: auto 3 / 4` on the picture draws an empty portrait frame in Chrome and Firefox instead, and holds that space while the picture loads; Safari keeps its alt-text box, or with no alt text draws a squarer empty frame. A loaded picture's size, set by a `width` or `height` attribute or not, is untouched in all three. `width: fit-content` gives the frame in Chrome but letterboxes a picture taller than its `max-height` in Safari, and overrides a `width` attribute (Wanted, #205).
- **Safari draws a picture that fails with alt text as a box one line tall, its text at the top left**, ignoring the picture's `aspect-ratio`; `text-indent`, `text-align` and `line-height` don't move the text, and `min-height` only makes the box taller, so an ornament drawn over a print's top edge covers the words; Chrome and Firefox follow `aspect-ratio: auto <ratio>` and the indent. `font-size: 0` on the picture hides the alt text in all three; Safari then draws an empty frame, square where the picture has alt text and in the ratio where it has none, and Chrome and Firefox draw both in the ratio. A loaded picture is untouched, but its `em` is now zero, so write its padding and margins in the parent's size (Case Files, #208).
- Draw task-list boxes with `appearance: none`; the border and the ticked fill need at least 3:1 contrast against the page.

## Headings, counters and containers

- **Attach counters and `counter-set` to top-level headings only** (`.markdown-body > h1`, `> h2`). A `#` inside a quote or callout otherwise breaks the numbering.
- **Don't reset a section counter on `.markdown-body` when a later `#` resets it too.** Chrome then ignores the later reset and the numbering runs on. Let the first `#` or `##` create the counter (Fiendish, #70).
- **A `#` or `##` at the top of a quote or callout** stacks its ornament and top margin under the container's. Zero the first child's top margin, and hide a heading ornament that repeats the container's.

## Page breaks

- **A full page followed by a forced break leaves a blank page.** Wanted starts a new page at `<div class="page-break">`; the bottom margin of the block before it pushed the empty div onto a page of its own. Zero that margin with `.markdown-body > :has(+ .page-break)` (#182).
- **A callout or framed block pushed to a new page** must leave nothing at the foot of the page before. Check with a tall spacer in front of it.

## Columns

Newspaper is the only style with CSS columns, and columns print badly. Don't add them to another style without John's say-so. If you must work on them:

- **Safari can't print them.** WebKit's print slices multi-column content through lines, and `margin-trim` doesn't reach inside columns, so the blank-last-page test fails. Turn columns off for Safari's print (`@supports (font: -apple-system-body)`).
- **Chrome ignores `break-after: avoid` on a heading that spans the columns**, so headlines strand at a page foot. What worked: `break-inside: avoid` on the heading, `padding-bottom` of the gap plus three lines and `margin-bottom` of minus three lines, zero top margin on the next block (a following heading or rule keeps its margin less the gap), and `break-after: auto` on any block before a heading, or Chrome splits a heading from its `::after` rule.
- **Chrome clips the last pixel of a spanning box**, losing its right border. Give it `margin-right: 1px`.

## How to look

- **Render at 300 dpi before trusting what you see** (`kit:pdf-check`, `pages --dpi 300 --pages N`). A missing border looked fine at 90 dpi, and a border reported missing from a Firefox print was there all along.
- **To measure an overhang in Safari's print**, draw a 1px guide at the element's edge (a solid `linear-gradient` layer), print through `test/webkit-print.swift`, and look for ink beyond the guide.
- **Before blaming one style, print the same document in two others.** A table reduced to one letter per line looked like Newspaper's fault and was shared (#116).
