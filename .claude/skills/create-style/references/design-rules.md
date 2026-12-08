# What a design must do to embed and print

The same CSS shows the document inside other people's pages, prints through Chrome's, Safari's and Firefox's print dialogs, and prints through headless Chrome in the CLI. A design has to hold in all of them, not only in the CLI's PDF. These rules came from designs that didn't; the style named with each is where it was learned.

The README's "Adding a style" section has the mechanics (file layout, `@font-face` rules, options, papers, the variables rule). This file is about the design.

## Paper and backgrounds

- **Nothing reaches the edge of the sheet by default.** Root backgrounds, `@page` backgrounds, zero margins with padding, fixed layers and margin-box fills each fail in at least one browser's print dialog at default settings.
- **No margin-box fills.** Chrome's dialog drops them unless "Background graphics" is ticked, Safari and Firefox don't draw margin boxes at all, and they leave hairline seams in Preview.
- **White paper is the default.** A style's own paper colour is its `paper` option (Sandwake, Elvish and Cyberpunk have one; the README says how it is built), never the style as it first appears. Only Chrome paints a paper to the sheet's edges.
- **Dark designs** go in a dark paper option, flagged as one to read on screen. Dark panels inside a white page, such as dark code blocks, use a lot of ink: offer them as an option, not the default.

## It must embed cleanly

- Scope every rule to `.markdown-body`. No `:root`, `html`, `body` or `@page` in the on-screen file.
- No `@counter-style` either: its name is global to the page, so the isolation test refuses it. A list numbered `(1)` can't be had in Safari, which ignores `content` on `::marker`; use a built-in `list-style-type` (Case Files, #206).
- **Never rely on `.markdown-body`'s own padding or margins.** Host pages override them; the demo sets `padding: 32px 40px`. Sandwake's first draft made a gutter from the document's padding and pulled wide blocks back across it with negative margins. Once the host's padding replaced the gutter, those blocks overshot by about 96px and covered the editor pane.
- No hanging gutters, no negative-margin "reach back", no absolutely positioned art outside the document box. Numbers and labels go inline.
- It must hold in a narrow pane (check at 360px). Anything made `inline-block` can't shrink below its longest word: give it `max-width: 100%` and `overflow-wrap: anywhere`.

## Decoration

- **No cover art or large illustrations.** John rejected Sandwake's title art and Elvish's 1.6in bough; Elvish has a sprig about one line high above its title. The character comes from type, colour and one or two small ornaments.
- **Draw ornaments as SVG data-URL backgrounds with the colour baked in.** A CSS mask would follow the accent colour, but Chrome prints a solid block beside a masked element.
- **Keep every shape inside the SVG's viewBox**, or it is clipped flat. Elvish's draft cut the end leaves off its sprig this way.
- Don't count on ornament glyphs: the latin subsets we bundle rarely have them, not even †.
- **Nothing draws outside its own box**, frames included (`print-faults.md`, "Frames").

## Fonts

- **SIL Open Font License only, and check for a Reserved Font Name** in the copyright lines of upstream's `OFL.txt`. A subset counts as a modified font and can't carry a reserved name. Krona One reserves "Krona" and was replaced with Michroma; Orbitron and Audiowide reserve theirs. The README says what to do when a font with a reserved name is still wanted.
- **The body face needs a real bold and a real italic**, and a bold italic if upstream has one. Without them Safari fakes bold by drawing the letters several times, and text copied from the PDF repeats each bold word.
- **A display face with one weight** must never be asked for bold: give bold `font-weight: inherit` wherever that face is set, footnote marks (`.footnote-ref a`) included, and test the computed weight as Gothic's and Wanted's tests do.
- **No variable fonts.** Chrome embeds them in a PDF as unhinted Type 3 and hairlines vanish on screen. Bundle a static instance (fontTools' `instancer`).
- Small faces such as Cormorant need a larger default size; say so in the variables comment.
- **A running header in capitals needs a face with lining figures.** Chrome won't apply `font-variant-numeric: lining-nums` inside a page-margin box, so old-style figures sink: "md2pdf" reads as "md₂pdf".
- **Set page-margin boxes in a face and weight the body or headings always use.** A print dialog loads only the faces the document uses, so a page number in a weight nothing else uses prints in a fallback font. The CLI preloads every face, so its PDFs don't show this.
- **When an option changes the body face, a page-margin box can't follow it**: it sees neither the document's variables nor its attributes. Letter prints no header for that reason. Cipher names its typewriter first and the computer's own Courier New and Courier after it, so the choice that loads no typewriter still prints a typewritten page number (#203).
- **An option's choices name their `fonts` only when each face belongs to one choice.** Cipher's typewriter is the body of two of its three letterings, so its choices name none and a host loads every face (#203).
- **Drive a font choice with variables, not only the font**: a weight for bold, a style for emphasis and a size for each heading, set by each choice. A one-weight hand then never asks for bold or italic anywhere, code tokens included, and one test of the computed weights covers it (Cipher, #203).
- Don't add ligatures or ornamental alternates on top of a font's defaults, and never set `font-feature-settings` or the `font` shorthand on an element inside `.markdown-body`: either undoes the rule that turns ligatures off for Safari's print. Use `font-variant-*`.

## The shared variables

- Use the `--md2pdf-*` variables for every size, gap, colour and font they name. Every vertical gap scales with `--md2pdf-space` and every line height with `--md2pdf-leading`; a single fixed `0.7em` margin fails a test.
- **The variables comment must match the code exactly.** List every place a variable reaches, or say plainly that the list is examples. Name every hard-coded colour that does a variable's job (a heading or frame colour of its own) with its hex: md2pdf.me builds each style's Mermaid theme from these, and Elvish's defining green is in no variable.
- Keep a code block's line height near the other styles', about twice the code size. A `pre` that inherits a large body line height reads as double-spaced.

## The print file

- Report the `@page` margin so it goes in `pageMargins`.
- **Only Chrome draws page-margin boxes.** Safari and Firefox print their own header and footer. Put nothing essential there.
- **Plan for a long title and for none.** `--document-title` can wrap onto two lines, or be empty when the document has no `#` heading. Say what the header shows in both cases.
- **Safari prints about 6% larger than Chrome and Firefox.** A design meant to fill exactly one page in Chrome spills in Safari. John accepted that for Wanted instead of shrinking the design; raise it when a design depends on fitting a page.

## Layout

- **No CSS columns** unless John asks for them knowing the cost. Safari can't print them and Chrome needs workarounds for headings that span them (`print-faults.md`, "Columns"). Newspaper, the one style with columns, took many sessions and a long run of follow-up issues (#149 to #169).
- **Nothing that infers meaning from the content**, such as treating the line after a quote as its attribution. That needs renderer work and guesses wrong on ordinary documents.

## A guide to taste

What John kept and cut in the first themed styles:

- **Sandwake:** kept a distinctive heading face, a small-caps label face, numbered sections and "Liber II" book labels, one small ornament and a strong accent colour. Cut the cover art, the gutter, the margin fill, dark code panels and a font with a reserved name.
- **Elvish:** kept unicase headings, leaf bullets, verse-like quotes between stars, double-ruled callouts and Roman numerals. Cut the large title illustration for a one-line sprig.
