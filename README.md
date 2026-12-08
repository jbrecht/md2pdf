# md2pdf

Convert Markdown to beautifully styled PDFs. This is the rendering engine and macOS command-line tool behind **[md2pdf.me](https://md2pdf.me)**, the free online converter.

- **Just want a PDF?** Use [md2pdf.me](https://md2pdf.me): nothing to install, and your text never leaves your browser.
- **On a Mac and comfortable with a terminal?** Install the command-line tool below. It adds a Finder right-click action and a keyboard shortcut.
- **Building something?** Use the renderer and styles as a dependency, to make PDFs ([Using the renderer](#using-the-renderer)) or to show Markdown in your own pages ([Embedding in a web page](#embedding-in-a-web-page)).

Supports GitHub-flavored Markdown: tables, task lists, footnotes, emoji shortcodes, syntax-highlighted code, raw HTML, GitHub alerts and Obsidian callouts (`> [!NOTE]`, `> [!tip] Custom title`), Obsidian wikilinks and embeds (`[[Note|alias]]` prints as plain text, `![[image.png]]` as an image, and an embedded note as a placeholder naming it), YAML front matter (a leading `---` block of `key: value` properties, left out of the PDF; its `title:` names the document when there is no level-one heading, `#` or `<h1>`. A leading `---` block of ordinary Markdown prints as Markdown after a divider), and page breaks (`<div class="page-break"></div>`). Collapsed `<details>` sections print open. Typed `--`, `---`, `...` and `+-` print as –, —, … and ±, and straight quotes as curly ones; `(c)`, `(r)` and `(tm)` print as typed (before 2.5 they became ©, ® and ™, so type the symbol or `&copy;`, `&reg;`, `&trade;` where you want one). Eighteen print styles are included: `github`, `classic`, `academic`, `modern`, `report`, `resume`, `worksheet`, `gothic`, `sandwake`, `elvish`, `cyberpunk`, `newspaper`, `fiendish`, `wanted`, `letter`, `spellbook`, `cipher` and `case-files`.

# Command-line tool (macOS)

Markdown is rendered to HTML with [markdown-it](https://github.com/markdown-it/markdown-it) and printed to PDF by headless Chrome. Formulas (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`, environments such as `\begin{aligned}…\end{aligned}` or `\begin{align*}…\end{align*}` that start a block, and GitHub's inline ``$`…`$`` and ```` ```math ```` blocks) are drawn with [KaTeX](https://katex.org), as on md2pdf.me; the HTML that `--html` writes also carries MathML for screen readers, which the PDF doesn't. Prices such as $5 and $10 stay text, even beside a formula. A displayed formula wider than the page shrinks until it fits, so a very long one prints small; split it over lines with `aligned` to keep it full size. A table wider than the page fits by letting the inline code and links in its widest columns break after a slash, then before a dot or an underscore too, so `@threepenny/md2pdf/render` can break after `@threepenny/`. If that isn't enough, a formula in one of its cells shrinks, to as little as half size. If it still doesn't fit, the long words in those columns break mid-word, without a hyphen, then their headers, then every cell as a last resort; a formula shrinks further only if the table still doesn't fit. A table that fits prints as written.

## Install

Requires Node.js and Google Chrome in `/Applications` or `~/Applications` (Chromium, Edge, Brave or Chrome Canary also work; see [Usage](#usage) to use one installed elsewhere).

```sh
./install.sh
```

This installs:

- `~/.local/bin/md2pdf` — the command-line tool
- **Convert to PDF** Quick Action — right-click any `.md` file in Finder → **Quick Actions → Convert to PDF**
- **⌃⌥⌘P** keyboard shortcut — select `.md` files in Finder and press it

Re-run `install.sh` if you move this folder, remove the Node version it was installed with, or pull a version that adds a dependency (md2pdf says so when KaTeX, which draws formulas, is missing). `./uninstall.sh` removes all of it, and your saved default style (below).

To use a different shortcut, pass it when installing (`@` ⌘, `~` ⌥, `^` ⌃, `$` ⇧), or set it to empty to skip:

```sh
MD2PDF_SHORTCUT='@$p' ./install.sh   # ⇧⌘P
MD2PDF_SHORTCUT= ./install.sh        # no shortcut
```

You can also change it later in **System Settings → Keyboard → Keyboard Shortcuts → Services → Files and Folders → Convert to PDF**.

## Usage

```sh
md2pdf notes.md                 # → notes.pdf next to notes.md
md2pdf *.md                     # convert several at once
md2pdf notes.md -o ~/out.pdf    # choose the output path
md2pdf notes.md -p A4           # page size (default: Letter)
md2pdf notes.md --open          # open the PDF when done
md2pdf notes.md -s classic      # use a specific style
md2pdf notes.md --css my.css    # layer extra CSS on top of the style (its url()s resolve against my.css)
md2pdf notes.md --html          # also write the intermediate HTML (for tweaking CSS)
```

A `--css` file's `@import`s resolve against it too. The rules they import come before the style, so where they and the style set the same thing equally specifically, the style wins; rules written in the file itself win.

From Finder, a single file opens in Preview when done; multiple files show a notification.

md2pdf prints with the first of these it finds in `/Applications` or `~/Applications`: Google Chrome, Chromium, Microsoft Edge, Brave Browser, Google Chrome Canary. When the same browser is in both folders, md2pdf uses the one in `/Applications`. To use another Chrome-based browser, or one installed somewhere else, set `CHROME_PATH` to the program inside its app:

```sh
CHROME_PATH="/path/to/Google Chrome.app/Contents/MacOS/Google Chrome" md2pdf notes.md
```

The Quick Action and the keyboard shortcut don't load your shell profile, so they don't see a `CHROME_PATH` set there: from Finder, md2pdf looks for a browser only in `/Applications` and `~/Applications`. If yours is one of the browsers above but is installed somewhere else, move it into either folder.

A Chrome that stops responding, as it can while it updates itself, would otherwise leave a conversion waiting forever. md2pdf gives Chrome 60 seconds to print each document, then stops it and reports that it didn't respond. For a document that really takes longer, set `MD2PDF_CHROME_TIMEOUT` to a number of seconds, as the message shows. Like `CHROME_PATH`, it reaches only the `md2pdf` command, not the Quick Action or the shortcut.

## Styles

| Style     | Look |
| --------- | ---- |
| `github`  | GitHub's Markdown rendering: sans-serif, boxed tables, GitHub syntax colors |
| `classic` | Book-like: Iowan Old Style serif (bundled Literata on computers without it), justified text, small-caps headings, ruled tables, page numbers |
| `academic` | Journal article: Palatino, numbered sections (1, 1.1, 1.1.1), booktabs tables, journal-style footnotes |
| `modern`  | Clean sans-serif: Avenir Next (bundled Nunito Sans on computers without it), generous whitespace, one blue accent |
| `report`  | Business or technical report: title block from the first heading, running header with the title, "Page N of M" footers, gridded tables |
| `resume`  | Compact and one-page friendly: the first heading is your name, the paragraph after it your contact line, `##` headings are ruled section dividers |
| `worksheet` | For worksheets, stories and class handouts: Andika body text and rounded Fredoka headings (both bundled), larger type, bright headings that change color each section, outlined rounded boxes and big tick boxes for task lists |
| `gothic` | An old book of dread: blackletter Grenze Gotisch headings and IM Fell English body text (both bundled), oxblood red titles, main headings, bold text and table rules, a drop cap after the title, leaf ornaments for rules, page numbers between dashes |
| `sandwake` | A space-opera codex: wide Michroma capitals for titles and sections, Spectral text and Space Mono labels (all bundled), rust section numbers and drop cap, later titles numbered as books ("Liber II"), a setting-sun rule, outlined code and callouts, a running title and folio numbers |
| `elvish` | A quiet manuscript from under the trees: Cormorant Unicase titles and sections and Cormorant Garamond text (both bundled) at a larger size, a gold star between leafed sprigs above the title, leaves for bullets and beside `##` headings, a drop cap after each `#` heading, verse-like quotes between stars, double-ruled callouts, italic Roman numerals for lists and page numbers |
| `cyberpunk` | A job file leaked off somebody's terminal: squared Chakra Petch text and JetBrains Mono labels (both bundled), teal and hot magenta on white, the title in a gridded panel with corner brackets and a cyan and magenta offset, numbered sections ("01 //"), `###` headings as terminal prompts, intercept boxes for quotes, pale terminal panels for code, boxed two-digit list numbers, a running title and page numbers out of the total |
| `newspaper` | The front page of a 1920s small-town daily: the first heading is the paper's nameplate in Grenze Gotisch blackletter and the paragraph after it the dateline, in capitals between rules (so keep that line short: volume, place, date, price); each `##` is a headline in heavy Bodoni Moda capitals, with a line in italics (`*…*`) straight after it, or after a later `#`, as its deck, while `###` headings are small section heads; justified Old Standard TT text in two columns when printed (one in Safari, which can't print columns; Firefox can leave a headline at the foot of a page or split a two-line paragraph across the columns), an image too tall for a column scaled down to fit it (Safari slices it between pages instead), one-paragraph quotes as pull quotes (with a last line that starts with a dash, `—` or `---`, as the attribution: `— The Treasurer`; type it after a blank `>` line, or straight under a quote that ends in `.`, `!`, `?`, `…` or a closing quote mark, since under any other ending the line stays part of the quote, as a sentence carried on after a dash should) and longer ones as plain text between rules, boxed notices for callouts, code blocks as telegrams in Courier Prime (all bundled), oxblood bullets, list numbers and footnote numbers, and a running head with the page number from the second page (from the CLI and Chrome; Safari and Firefox don't print running heads) |
| `fiendish` | An infernal contract drawn up in good order: Cinzel Roman capitals and justified Libre Caslon Text (both bundled), black ink and seal-wax vermilion; the first heading is the instrument's title, under "By these presents" and over a wax seal, and the paragraph after it a centred italic preamble; each `##` is a numbered clause ("Clause I."), a later `#` an addendum ("Addendum I") that starts the clauses again; ordered lists are lettered sub-clauses, (a) then (i) (Safari prints "a." and "i."); vermilion crosses for bullets, a quotation mark over quotes, double-ruled callouts, a flame for rules, framed Courier Prime code (bundled), footnotes as "The fine print"; bold italic prints as bold, as Libre Caslon has no bold italic; a running title from the second page and "Initial here" and "Page N of M" on every page (from the CLI and Chrome) |
| `wanted` | A wanted poster for the sheriff's office or the tavern door: Holtwood One SC wood type (lowercase prints as small capitals) and centred Old Standard TT text (both bundled), black ink and a faded brick red; each `#` is the poster's headline between thick and thin rules, and a line in italics (`*Dead or Alive*`) straight after it the strap line; an image is the portrait, centred in a heavy frame with a white mat, and one that can't be shown, or hasn't loaded yet, leaves an empty portrait frame with its description at the top (in Safari, a small box holding the description); `##` lines are big red banners for the name and the reward, `###` smaller ones in black; bold in Holtwood prints regular, as it has one weight; lists, quotes, tables and code run from the left; double-ruled callouts, a thick-and-thin rule, framed Courier Prime code (bundled), square red bullets; bold italic prints as bold, as Old Standard has no bold italic; page numbers between dashes from the second page (from the CLI and Chrome) |
| `letter` | A handwritten letter, for a handout a character wrote: the whole page in one hand, in ink on white, ragged at the right, with no page numbers; each `#` is the salutation, and a line in italics (`*Harrowgate, the 14th*`) straight after it the place and date, at the right; paragraphs run on with their first lines indented; a `##` is the signature, large at the right over a pen stroke; a `###` is a label that runs into the paragraph after it (`### P.S.`), below a wide gap; bold and italic are underlined, as a hand has neither; `~~struck~~` words are crossed out; dashes for bullets, a quote set in from both margins, tables and callouts ruled in ink, a short pen flourish for a rule, images without a frame, and code typed in Courier Prime. Its `hand` option chooses the handwriting, each with its own size and ink: `quill` (Italianno, sepia; the default), `copperplate` (Pinyon Script, sepia), `cursive` (La Belle Aurore, sepia), `round` (Dawning of a New Day, blue-black), `scrawl` (Zeyada, blue-black) and `print` (Reenie Beanie, blue-black); all bundled |
| `spellbook` | A leaf from a wizard's working book: deep indigo ink on white, a royal violet for the title, headings, links and the drop capital, and star gold for the ornaments; Alegreya text with Alegreya SC small-capital labels (both bundled); the first heading is the title, centred under a star on a hairline, a line in italics (`*Being the working notes of…*`) straight after it the subtitle, and the paragraph after that opens with a drop capital; each `##` is a spell heading over a hairline and each `###` a gold small-capital label; gold stars for bullets, violet numerals, quotes as incantations in centred violet italics, the phases of the moon for a rule, double-ruled callouts, tables with small-capital headings, code on pale lavender; the title as a running header and page numbers between stars (from the CLI and Chrome). Its `lettering` option chooses the face of the title, `#` and `##` headings and the drop capital, each with one weight, so bold and italic in those headings print plain: `printed` (IM Fell English SC, worn small capitals; the default), `scribe` (Kings, a pen-written hand) and `arcane` (FantaisieArtistique, Art Nouveau uncials), all bundled. Its `paper` option prints on parchment |
| `cipher` | A letter from an anonymous correspondent, of the kind a newspaper prints in a thriller: typed in Courier Prime, with blue-black pen ink for the headings and links and red for the title's rule, `###` headings, bullets and the stroke under bold text; headings in capitals, a quote as a newspaper clipping in Old Standard TT, callouts with a rubber-stamp label, a pen line through struck text, a highlighter for `<mark>`, and a row of made-up cipher marks for a rule. Its `lettering` option chooses who wrote it: `typed` throughout, `scrawled` by hand throughout in Reenie Beanie, at a larger size, with a red stroke for bold and a wavy line for emphasis, since that hand has one weight (and code that doesn't line up in columns, since it isn't monospaced), or `felt-tip`, typed under Covered By Your Grace capitals (all bundled). From the second page on the title runs at the top, and every page has its number between dashes, both typewritten (from the CLI and Chrome). It has an aged `paper` option |
| `case-files` | A typed report from a police or intelligence agency's case folder, in Courier Prime: the title on a manila folder label under a tab marked CASE FILE in red stencil (Saira Stencil One, bundled) and stamped with its classification, `##` and `###` sections numbered 1. and 1.1, emphasis underlined as a typist marks it, callouts as file notes with a rubber-stamp label, quotes as a carbon copy in blue, tables as a ruled evidence log, code blocks as a green-bar computer printout, a typed dashed rule, and a picture that opens a paragraph clipped to the right of the page as an evidence print, with the text running beside it (a picture in the middle of a sentence takes its paragraph with it); one that can't be shown is an empty print, its description left out. Its `marking` option chooses the classification: `confidential`, `secret`, `top-secret` or `none`; Chrome also prints it at the head of every page. From the second page on the title runs at the foot, beside the page number (from the CLI and Chrome). It has a manila `paper` option |

Switch the default style — used by the Finder Quick Action, the keyboard shortcut and the `md2pdf` command:

```sh
./set-style.sh            # list styles (* marks the default)
./set-style.sh classic    # make classic the default
```

A style can offer options of its own, such as a choice of typeface. `md2pdf --list-styles` shows them under the style, with each option's choices; `letter` has one, `hand`, `spellbook` and `cipher` have `lettering`, and `case-files` has `marking`. Choose one for a conversion with `--option`, or remember it for a style:

```sh
md2pdf notes.md -s letter --option hand=copperplate   # for this conversion; repeat --option for more
./set-style.sh letter hand=copperplate                # make the style the default and remember the choice
```

A remembered choice belongs to its style, so it applies whenever that style is used and to no other. Setting an option back to its default forgets it. An option or choice the style doesn't have stops `md2pdf` with a message naming the ones it has, and the styles that do have that option.

Sandwake, Elvish, Cyberpunk, Spellbook and Cipher have a `paper` option. Every style prints on white as designed; `--option paper=themed` gives these five their own paper instead, to the edges of every page: pale sand for Sandwake, a pale green-grey for Elvish, parchment for Spellbook, aged yellow for Cipher, and a blue-black for Cyberpunk, with its colors changed to suit. Cyberpunk's dark paper is for a PDF read on a screen, not for printing on paper. An image with a white background keeps it, and a `--css` file that sets `--md2pdf-background` recolors the document but not the page's margins.

```sh
md2pdf notes.md -s cyberpunk --option paper=themed
./set-style.sh sandwake paper=themed
```

The choice is saved in `~/.config/md2pdf/config.json`. Use `md2pdf -s <style>` to override it for one conversion. If you set `XDG_CONFIG_HOME` in your shell, the `md2pdf` command and `set-style.sh` use `$XDG_CONFIG_HOME/md2pdf/config.json` instead, but the Quick Action and the shortcut still read `~/.config`, since Finder doesn't load your shell profile; `MD2PDF_CONFIG` names a config file of your own. `./uninstall.sh` deletes `config.json` from both of those `md2pdf` folders, and nothing else in them, and keeps a file elsewhere that `MD2PDF_CONFIG` names.

### Adding a style

Styles are registered in the `STYLES` map in `bin/md2pdf.js`; each is a list of CSS files inlined into the page in order. A style has two files:

- `styles/<name>.css`, the on-screen look. The content is wrapped in `<article class="markdown-body">`, and every rule must be scoped to it: no `:root`, `html`, `body` or `@page` rules, so the style can be embedded in other pages.
- `styles/print/<name>.css`, the print-only rules: `@page` margins, running headers and page numbers, `html, body` margins, collapsed `<details>` sections printed open, and `margin-trim: block-end` on `.markdown-body` in Safari, so it doesn't print a blank last page.

Register it in `STYLES` and add its page margin to `pageMargins` in `lib/styles.js`, and it's available to `-s` and `set-style.sh`. Use `md2pdf --html` to get the intermediate HTML for tweaking in a browser. For one-off tweaks, `--css` is enough.

`test/fixtures/sample.md` has the elements a style needs to handle: headings, lists, tables, code, block quotes, footnotes, images, math and a diagram; `test/fixtures/callouts.md` has the callouts. Check a style against them with `bin/md2pdf.js -s <name> test/fixtures/sample.md` (each PDF lands beside its Markdown; `*.pdf` is ignored). Its `mermaid` block prints as code here; md2pdf.me draws it as a diagram, so check diagrams there. To check how it prints from each browser's own print dialog, run `npm run print-test -- <name>` (see [Development](#development)).

A style can bundle fonts, so it looks the same on every computer:

- Put each family in `styles/fonts/<family>/`: its `.woff2` files (the smallest format, and every current browser reads it) and its `OFL.txt`, and nothing else. Only fonts under the SIL Open Font License, which allows bundling. Fonts are the only files a style bundles.
- Check whether the font reserves its name, in the copyright lines at the top of upstream's `OFL.txt` or in the font's own copyright notice; a Fontsource or Google Fonts copy of `OFL.txt` can leave the name out. A modified font can't use a reserved name, and subsetting counts as modifying, so subset files like Fontsource's can't be bundled under it. Bundle upstream's own `.woff2` files, unchanged, and add the family's folder name to `RESERVED_NAME_FONTS` in `test/fonts.test.js` with the reason, as Worksheet does with SIL's Andika (#143); or pick another font. IM Fell English is listed there for another reason: its files reserve the name, but Google Fonts' licence for them doesn't, and John decided that's the one that counts (#37).
- Declare them in the on-screen file with `@font-face`, relative to it: `src: url("fonts/<family>/<file>.woff2") format("woff2")`, with a `font-weight` and `font-style` for each face. The print file can use them without declaring them again.
- Name each family `md2pdf <Name>`, so it can't collide with a font on a page that embeds the style. Don't use `local()`, which would bring back the differences between computers, or `font-display: optional`, which lets the browser skip the font.
- Set the bundled family through the font variables, e.g. `--md2pdf-font: "md2pdf Andika", sans-serif`, so they can still be overridden.

The CLI resolves a stylesheet's relative `url()`s against the stylesheet, and loads every declared font before printing, including one used only in a page header. `npm test` checks the file layout, the licence and any reserved font name, the family names, `local()` and `font-display`.

End the on-screen file with the rule the other styles end with, which turns off ligatures when Safari prints: Safari's PDFs copy a ligature as the wrong characters ("The" pastes as "!e"), while Chrome's, the CLI's and on-screen text are unaffected. It belongs in the on-screen file, not the print file, because a page that embeds a style prints without the print file. On a Mac with `swiftc`, `npm test` prints every style through WebKit and checks the copied text.

The text of the document's first level-one heading, written as `#` or as an HTML `<h1>`, read as a browser shows it (empty if there is none, and a formula in it as its TeX, `$e^{i\pi}$`), is available to page margin boxes as `var(--document-title)`, e.g. `@top-left { content: var(--document-title); }`, as the `report` style does.

A style can offer options: named choices that change more than one variable at once, such as a typeface with its own size and line spacing. List them in `options` in `lib/styles.js`, as `<style>: { <option>: { label, default, choices: { <choice>: { label } } } }`, with names in lowercase letters and digits, joined by single hyphens. A choice changes the document in one or both of two ways:

- A rule in the style's CSS that sets what it changes, `:where(.markdown-body[data-md2pdf-option-<option>="<choice>"]) { … }`. Use this for a choice that is a handful of variables.
- Stylesheets of its own, for a choice too big for one rule: `css: '<path>'` and `printCss: '<path>'`, each a path under `styles/`. The order is always the style's on-screen file, the choice's `css`, the style's print file, the choice's `printCss`, so where a rule in `css` and one in the print file are equally specific, the print file's wins. The same rules apply to them as to the style's two files.

The default is the style with no attribute and no extra files, so it has neither. A choice can carry other facts a page needs, beside its label. One is `fonts`: the `@font-face` families the choice uses that the option's other choices don't, by their `font-family` names; when one choice of an option names its fonts, every choice does. `npm test` checks that the list, the CSS and the files agree, that each choice changes the document and that the default doesn't, and that each font a choice names is declared and used by that choice's rule, and named by no other.

A themed paper is the `paper` option, built by `paper()` in `lib/styles.js` from `styles/paper/<name>.css` (the document's colors, starting with `--md2pdf-background`) and `styles/paper/print/<name>.css` (the same color on `@page` and on `html, body`, and the margin boxes' colors if they change). A dark paper repeats every rule of the style that writes a color, with a color that suits it. A repeated rule comes after the style's own, so it outranks any later rule there of the same weight: repeat that one after it too. `npm test` names a rule with a color that the paper misses, and anything a paper changes besides colors.

A style declares the [shared variables](#variables) in its first rule, `:where(.markdown-body) { … }`, with a comment saying what each one does there, and uses them for every size, gap, color and font they name. Spacing follows two patterns: `line-height: calc(1 + 0.55 * var(--md2pdf-leading))` and `margin: calc(1.8em * var(--md2pdf-space)) 0 …`. `npm test` checks that each variable is declared and changes the document. Page margins aren't included: they stay in the style's `@page` rule, in `styles/print/<name>.css`.

# Using the renderer

The Markdown renderer and the styles are on npm as `@threepenny/md2pdf`. They can also be installed straight from a GitHub release tag (`npm install github:jbrecht/md2pdf#<tag>`).

```sh
npm install @threepenny/md2pdf highlight.js
```

To make a printable page, pass `buildDocument` a style's on-screen and print stylesheets, in that order:

```js
import hljs from 'highlight.js';
import { createRenderer, buildDocument, titleOf } from '@threepenny/md2pdf/render';

const md = createRenderer({ hljs });
const html = buildDocument({
  bodyHtml: md.render(markdown),
  title: titleOf(markdown, 'document'),
  css: classicCss + printCss, // the text of styles/classic.css and styles/print/classic.css
  pageSize: 'A4',
});
```

`pageSize` is the page size the CLI's `--page-size` takes, Letter by default: `auto`; `portrait` or `landscape`; a paper name (`a5`, `a4`, `a3`, `b5`, `b4`, `jis-b5`, `jis-b4`, `letter`, `legal`, `ledger`) alone or with `portrait` or `landscape`; or one or two lengths in `in`, `cm`, `mm`, `q`, `pt`, `pc`, `px`, `em`, `rem`, `ex`, `ch`, `vw`, `vh`, `vmin` or `vmax`, such as `5in 8in` (no `calc()` or newer units). Case doesn't matter. Anything else, including a value that isn't a string, throws a `TypeError`, so check a value you didn't choose with `isPageSize(size)` first. `head` (HTML added to the page's `<head>`) and `bodyHtml` are written into the page as given, and so is `css`, except that a `</style` in it can't end the page's `<style>` element. `css` and `head` must come from you, not from a visitor: CSS can still restyle the whole page and load URLs, which can send the page's content to another server. For Markdown you didn't write, render `bodyHtml` with `html: false`, as [below](#embedding-in-a-web-page) describes.

`options` is the style's [options](#style-options) for the document, `{ <option>: <choice> }`: pass what `resolveOptions` returns. Each is written as an attribute on the document's element, so a name or choice that isn't lowercase letters, digits and hyphens throws a `TypeError`.

A style that [bundles fonts](#adding-a-style) loads them relative to its stylesheet, so a page that inlines the CSS must rewrite those `url()`s, as the CLI does, or let a bundler do it (in Vite, `?inline`, not `?raw`). Before printing, start every font loading and wait: a font used only in a page header may otherwise not be requested until printing starts, and the PDF falls back, as it does in headless Chrome. `await Promise.allSettled([...document.fonts].map((f) => f.load()))`. For a style whose option's choices name their [`fonts`](#style-options), such as `letter`'s hands, that loads every choice's: load the faces no choice names and the chosen choice's instead.

| Export | What it is |
| ------ | ---------- |
| `@threepenny/md2pdf/render` | `createRenderer({ hljs, math?, html?, idPrefix?, highlightBudget? })`, `buildDocument({ bodyHtml, title, css, pageSize?, head?, options? })`, `isPageSize(size)` (whether `buildDocument` takes `size` as its `pageSize`), `titleOf(markdown, fallback)` (the first level-one heading's text, a `#` heading or a raw-HTML `<h1>`, without Markdown syntax: the h1 `headingText` finds in a render with raw HTML on. Else the front matter's `title:`, else the fallback. The text is decoded, so escape it before writing it into HTML; `buildDocument` escapes its `title`), `escapeHtml(s)`, `cssString(s)`, `headingText(html)` (the text of the first `<h1>` in rendered HTML, as a browser shows it, formulas as their TeX) |
| `@threepenny/md2pdf/styles` | `pageMargins`: each style's `@page` margin at default spacing, e.g. `pageMargins.classic` is `'1in 1.1in 0.9in'`. `options`: the [options](#style-options) each style offers, `{ <style>: { <option>: { label, default, choices: { <choice>: { label, css?, printCss? } } } } }`, with no entry for a style that has none. A `paper` option's `themed` choice also has `color` and `dark`, and each of `letter`'s `hand` choices has `fonts`. `resolveOptions(style, chosen)`: checks `{ <option>: <choice> }` against that list and returns it without the default choices, or throws a `RangeError`; `resolveOptions(style, chosen, registry)` checks against a list of your own in the same shape. `optionFiles(style, chosen)`: the stylesheets those choices add, `{ css: [], printCss: [] }`, as paths under `styles/`; it checks `chosen` and throws as `resolveOptions` does, and takes a `registry` the same way. `isOptionName(s)`: whether `s` can name an option or a choice |
| `@threepenny/md2pdf/styles/<name>.css` | Each style's on-screen look, scoped to `.markdown-body`. For `github`, load `github-markdown-css/github-markdown-light.css` first |
| `@threepenny/md2pdf/styles/print/<name>.css` | Each style's print rules: page margins, running headers and page numbers, collapsed `<details>` sections printed open, and, in Safari, no space below the document's last block. Load it after the on-screen file, only in a page that holds nothing but the document. A section without a `<summary>` still shows the browser's closed arrow; to turn the arrow, remove each section's `name` and set `open` on it before printing, as the CLI does |

`createRenderer` takes the highlight.js instance to use (so you can pass a smaller bundle such as `highlight.js/lib/common`) and, optionally, `math: { katex }` to render `\( \)`, `\[ \]`, `$` and `$$` formulas, and GitHub's inline ``$`…`$`` and ```` ```math ```` blocks, with KaTeX; formulas also need KaTeX's stylesheet, `katex/dist/katex.min.css`, which hides the MathML each formula carries for screen readers; without it, that MathML shows beside the formula and can draw far outside it. (Before 2.2 it also took markdown-it-texmath, as `math: { texmath, katex }`; that still works, and texmath is ignored.) A formula over 8,000 characters, one with braces nested over 100 levels deep, or one that defines a macro (`\def`, `\newcommand`), shows as its source in red. So does a formula that would take the HTML of a document's formulas, their MathML included, past 10,000,000 characters, and every formula after it, so that a short document can't make a page hundreds of megabytes; `math: { katex, maxHtml }` changes that budget, and `maxHtml: Infinity` removes it. Sizes such as `\rule` and `\raisebox` are capped at 30em, before a size command such as `\Huge` scales them. Raw HTML in the Markdown is passed through unless you pass `html: false`, which escapes it; page breaks (`<div class="page-break"></div>`) are raw HTML, so they then print as text. `idPrefix` starts the document's ids, as [Embedding in a web page](#embedding-in-a-web-page) describes. A paragraph that is italic from start to end gets `class="markdown-italic-line"`, which `newspaper` sets as a headline's deck. A quote's last paragraph, when it starts with a dash (`—`, `―` or `–`, which `---` and `--` print as) and some text, and isn't the quote's only block, gets `class="markdown-attribution"`, which `newspaper` sets under a pull quote. When the quote is one paragraph and its last line starts that way, that line is wrapped in a `<span>` with the same class, inside the same `<p>`; the text before it must end a sentence or a quotation (`.`, `!`, `?`, `…` or a closing quote mark) and not itself start with a dash. A link of more than 12 characters whose text is its own address (`https://example.org/tickets`, `<someone@example.org>`, or `[example.org/tickets](https://example.org/tickets)`), outside a table, gets `class="markdown-address"`. `classic`, `academic`, `gothic`, `sandwake` and `newspaper` let it break anywhere where their text is justified, so it starts on the line where it falls instead of leaving wide gaps in the line before. `highlightBudget` is how many milliseconds each render may spend highlighting code, after which the rest of the code shows without colour: 100 with `html: false`, unlimited otherwise. Under a budget, a block over 4 KB is highlighted in pieces split at line breaks where it can, so a comment or string that spans a split can be coloured wrongly.

### Variables

Every style takes the same variables, set on the `.markdown-body` element. A `--css` file for the CLI can set them too, e.g. `.markdown-body { --md2pdf-leading: 0.8; --md2pdf-space: 0.75; }` to tighten a document. Each style's file lists its defaults.

| Variable | What it sets |
| -------- | ------------ |
| `--md2pdf-font-size` | The body text size; headings and smaller text scale with it. An absolute length (`pt`, `px` or `rem`), since `em` and `%` would compound. 11pt, or 10.5pt in `modern`, `report`, `newspaper`, `case-files` and `cipher` (17pt in its scrawled lettering), 10pt in `resume`, 13.5pt in `worksheet` and `elvish`, 11.5pt in `fiendish`, `wanted` and `spellbook`, 12pt in `gothic` and `cyberpunk`, and in `letter` each hand's own, from 11.5pt to 18.5pt, since the faces draw at different sizes |
| `--md2pdf-leading` | Line spacing: scales each line height's excess over 1. 1 as designed |
| `--md2pdf-space` | The vertical gaps between blocks. 1 as designed |
| `--md2pdf-background` | The document's background, white |
| `--md2pdf-text` | Body text |
| `--md2pdf-muted` | Secondary text, such as footnotes and captions |
| `--md2pdf-accent` | The accent color: links, headings, list markers or callouts, depending on the style, and `github`'s focus rings. `gothic`'s leaf ornaments stay oxblood, `sandwake`'s horizon ornament stays rust, `elvish`'s title, `#`, `##`, `####` and `#####` headings, links, quotes, note callouts, table rules and ornaments keep their own greens and gold, `cyberpunk`'s `##` and `####` headings, links, nested bullets, list numbers, tick boxes, table headings, the title's frame, most of each rule, the quote label, note callouts and function names in code stay teal, and in `newspaper` it marks only bullets, list and footnote numbers, the diamond in a rule and caution callouts, while keywords in code stay oxblood, `fiendish`'s seal, quotation mark, bullet crosses and flame stay vermilion, and in `wanted` it colors the `##` banners, list markers, tick boxes, footnote marks, link underlines and caution callouts, and in `letter` it is the ink: all the writing, unless `--md2pdf-text` is set too, and `spellbook`'s `###` labels stay dark gold and its stars and moons keep their own violet and gold, and in `cipher` it is the pen: headings, links, list numbers and table headings, while the title's rule, `###` headings, bullets and the stroke under bold text stay red and the cipher marks keep their own blue-black, and in `case-files` it is the stamp red: the title's tab label and classification stamp, list numbers, footnote marks, the caution callout's label and the border of warning and caution callouts, while headings stay black and links and quotes carbon blue |
| `--md2pdf-rule` | Rules, borders and table lines (every style but `github`); in `case-files` only inline code's box, a picture's edge and the footnote rule, since its other lines are typed in `--md2pdf-text` |
| `--md2pdf-surface` | A tinted background: inline code and code blocks in `classic`, `modern`, `worksheet`, `gothic`, `elvish` and `spellbook`, and callouts too in `classic` and `gothic`; inline code, quotes and table headings in `report`; the inside of code blocks, callouts and inline code in `sandwake`, white as designed; the title panel, inline code, code blocks, table headings and shaded table rows in `cyberpunk`; inline code in `newspaper`; the inside of code blocks and inline code in `fiendish`, `wanted`, `letter` and `cipher`, white as designed; the manila of the title's folder label, callouts and table headings in `case-files`. The other styles don't use it |
| `--md2pdf-font` | The body font |
| `--md2pdf-heading-font` | The heading font: the body font, except in `report`, where it's Helvetica and also sets callout titles and tables, in `worksheet`, where it's Fredoka and also sets callout titles, table headings and list markers, in `gothic`, where it's Grenze Gotisch for `#`, `##` and `###` headings and the drop cap, in `sandwake`, where it's Michroma for `#` and `##` headings and the drop cap, in `elvish`, where it's Cormorant Unicase for `#` and `##` headings and the drop cap, and in `newspaper`, where it's Bodoni Moda for `##` headlines, `#` headings after the first and callout titles (the first `#`, the nameplate, stays Grenze Gotisch), and in `fiendish`, where it's Cinzel for `#`, `##`, `####` and `#####` headings, callout titles, table headings and the fine print's heading, and in `wanted`, where it's Holtwood One SC for `#`, `##` and `###` headings, the strap line, callout titles and table headings, and in `letter`, where it's the hand, for the salutation and the signature, and in `spellbook`, where it's the lettering, IM Fell English SC unless the `lettering` option changes it, for `#` and `##` headings and the drop capital, and in `cipher`, where it's the lettering, Courier Prime unless the `lettering` option changes it, for `#` to `####` headings, table headings and callout labels |
| `--md2pdf-code-font` | The code font (Courier Prime in `cipher`, or the hand in its scrawled lettering), and in `sandwake` the small capital labels too: section and book numbers, `####` headings, table headings, callout titles and ordered-list numbers; in `cyberpunk` also keys, `###` and `######` headings, footnotes and every small label: section numbers, list numbers, table headings, callout titles and the title's, quotes' and code blocks' labels |

The styles are designed for light pages; a dark page isn't supported. Page headers and footers in a PDF keep the style's own fonts and colors.

### Upgrading from 1.x

- The variables are renamed (`--leading` is now `--md2pdf-leading`; the body font, `--serif` or in `modern` and `resume` `--sans`, is `--md2pdf-font`; `report`'s `--sans` is `--md2pdf-heading-font`; and so on) and must be set on `.markdown-body`. A value set on `:root`, as the 1.x README suggested, no longer reaches the document.
- The print rules moved to `styles/print/<name>.css`. Pass `buildDocument` both files, or PDFs lose their margins, running headers and page numbers.
- The package is `@threepenny/md2pdf`, so imports change from `md2pdf/…` to `@threepenny/md2pdf/…`, unless you install it under its old name (`npm install md2pdf@npm:@threepenny/md2pdf`).
- The `github` style includes highlight.js's GitHub theme, so you no longer need to load `highlight.js/styles/github.css`.

## Embedding in a web page

Used inside your own pages, md2pdf is a Markdown-to-HTML renderer rather than a PDF exporter: you get its callouts, wikilinks, math, code highlighting and styles, styled to match your site. A style's on-screen stylesheet only styles the element you render into, `class="markdown-body"`. It sets nothing on `:root`, `html` or `body` and has no `@page` rules, so the rest of your page looks and prints as before. Leave out the print stylesheet: it would take over your page's printing.

To see it working, run `npm run demo` in this repo and open http://localhost:3900/demo/. The [demo](demo/index.html) is one static page: an editor, a style picker, and controls that override the size, spacing and accent of its one document. It needs no build step. An import map loads the renderer's dependencies from a CDN instead, so it needs a network connection. It does need a web server, because browsers won't load JavaScript modules from a page opened as a file.

With a bundler such as Vite:

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Notes</title>
  <link rel="stylesheet" href="/node_modules/@threepenny/md2pdf/styles/classic.css">
  <style>
    /* Your site's look: on .markdown-body for every document, or on one of them. */
    .markdown-body { --md2pdf-font-size: 12pt; --md2pdf-font: Georgia, serif; }
    #rendered-notes { --md2pdf-accent: #0b5394; --md2pdf-space: 0.75; }
  </style>
</head>
<body>
  <h1>My site</h1>
  <article id="rendered-notes" class="markdown-body"></article>
  <script type="module">
    import hljs from 'highlight.js/lib/common';
    import { createRenderer } from '@threepenny/md2pdf/render';

    // For Markdown you didn't write yourself: html: false escapes raw HTML, and idPrefix keeps the
    // document's ids apart from the page's.
    const md = createRenderer({ hljs, html: false, idPrefix: 'notes-' });
    const markdown = '# Notes\n\n> [!tip] Rendered by md2pdf\n> With **callouts**, `code` and [[wikilinks]].\n\n<b>Escaped</b>';
    document.getElementById('rendered-notes').innerHTML = md.render(markdown);
  </script>
</body>
</html>
```

A style that bundles fonts loads them from `fonts/` beside its stylesheet, so serve that folder with it. Link the stylesheet, or import it in a way that lets your bundler process its `url()`s (in Vite, a plain import or `?inline`, not `?raw`).

Set the [variables](#variables) on the `.markdown-body` element itself, with any selector or inline (`<article class="markdown-body" style="--md2pdf-font-size: 10pt">`). The style declares its defaults with no specificity, so your rule wins wherever it appears. A value set on `:root` or another element around the document doesn't reach it. One page can hold several documents in the same style, each with its own overrides, but not two different styles.

### Style options

A style can offer choices of its own beyond the variables. `options` from `@threepenny/md2pdf/styles` lists them, with a label for each option and choice and the default, so a page can show a control only for the style that has one. To apply a choice, set `data-md2pdf-option-<option>="<choice>"` on the `.markdown-body` element; with no attribute, or the default's, the style looks as designed. For a choice that didn't come from your own list, call `resolveOptions(style, { <option>: <choice> })` first: it throws for anything the style doesn't offer and returns the choices to set, without the defaults. Its message quotes the value it refused, with `<`, `>` and `&` escaped: show it as text, never inside an HTML attribute.

A choice can also have stylesheets of its own. `optionFiles(style, chosen)` lists them as paths under the package's `styles/` folder: load each one in `css` straight after the style's stylesheet, before its print stylesheet if the page loads that, and each one in `printCss` after the print stylesheet. That is the order the CLI uses: on-screen file, `css`, print file, `printCss`. `buildDocument` doesn't add them; include their text in its `css`.

A style's `paper` option is such a choice. Its `themed` choice carries `color`, the paper's color, and `dark`, true for a paper meant for the screen and not for printing on paper. Its print stylesheet colors the page to its edges with `@page { background }`, which only Chrome paints: the CLI's Chrome always does, and Chrome's print dialog leaves backgrounds off until "Background graphics" is ticked. For Firefox, set the page margin to zero, which leaves the root's background covering the page, and give the document the style's margin from `pageMargins` as padding on every page, at the cost of page numbers and running headers, which need a page margin:

```css
@page { margin: 0; }
.markdown-body { padding: 1in 0.9in 0.9in; box-decoration-break: clone; }
```

Firefox also needs "Print backgrounds" ticked. Safari paints neither a page background nor a margin kept on every page this way, so a themed paper can't be printed from it.

A choice that draws in a font the option's other choices don't use names it: `fonts` lists those `@font-face` families, such as `['md2pdf Italianno']` for `letter`'s `hand=quill`. A page that loads a style's fonts itself, with the FontFace API, can load only the chosen hand's; a face no choice names, like `letter`'s Courier Prime, is used whatever the choice.

The document paints its own background, so on a page that isn't white, give it some padding. Your page's own CSS still applies inside the document, for whatever the style doesn't set: a global `em { color: #c00 }` reddens italic text in the document too. A highlight.js theme on your page is the exception: the styles keep it out of the document's code blocks. Headings get ids from their text (`# Notes` becomes `id="notes"`) so `[[#Notes]]` links work. Pass `idPrefix`, letters, digits, `_` and `-` starting with a letter and ending in `-`, to start every heading and footnote id with it, and every link to a `#` in the document: with `idPrefix: 'notes-'`, `# Notes` becomes `id="notes-notes"` and `[see](#notes)` links to it. Then no heading takes an id your page uses, as long as none of your page's ids start with the prefix, and two documents on one page don't share ids, as long as neither's prefix starts the other's (`a-` and `a-b-` would). Without it, give your own elements ids that a heading won't produce. Links in raw HTML, which only `html: true` lets through, aren't rewritten.

For Markdown you didn't write, render with `html: false` and an `idPrefix`, as in the example above. `html: false` escapes raw HTML, so the output has no scripts, event handlers, forms or style elements of the author's, and markdown-it refuses `javascript:`, `vbscript:`, `file:` and non-image `data:` URLs in links and images. The prefix keeps the document's ids from shadowing your page's globals (`# config` would otherwise give `id="config"`, which a browser exposes as `window.config`) or its own ids. Documents built to be slow to parse, such as thousands of identical headings, unclosed `[[` or unclosed formulas, render in about the time markdown-it itself takes. Code built to be slow to highlight is cut off by `highlightBudget`, which `html: false` sets to 100 ms: a render spends about that long highlighting, plus the 4 KB piece in progress, and shows the rest of the code without colour. A sanitizer such as DOMPurify is still worth running as a second line of defence; with math, pass DOMPurify `ADD_TAGS: ['semantics', 'annotation']`, or it unwraps the MathML's annotation and screen readers read each formula's TeX after it. What's left to your page:

- Limit the size of documents you accept. Without math the HTML can be about 23 times the size of the Markdown, for a document of nothing but callouts (only a document's first 200 callouts draw an icon, and only its first 1,000 inline footnotes `^[…]` become footnotes; the rest print as text). With math, the formulas' HTML stops at 10,000,000 characters (`maxHtml`), and the formulas after that show as their source.
- Images load from any URL the author chooses. A Content Security Policy's `img-src` limits that.
- With math, a formula can still draw outside the document: sizes are capped, but a negative space such as `\kern{-300em}` isn't. Clip the element you render into with `contain: paint`, which also clips absolutely positioned content that `overflow: hidden` can let through.

# Development

```sh
npm install
npm test      # end-to-end tests against test/fixtures
npm run demo  # the embedding demo, at http://localhost:3900/demo/
npm run print-test -- elvish  # a style's print test pages, at http://127.0.0.1:3901/elvish/
```

`npm run print-test` serves test pages to print from Chrome's, Safari's and Firefox's own print dialogs, as md2pdf.me's readers print. Each page links its style's screen and print CSS and KaTeX's, and has the running header's title set, for four documents in `test/fixtures`: `sample.md`, `callouts.md`, `edge-cases.md` and `untitled.md`, which has no title and runs to at least three pages. Name a style to get the list of its pages, which links to a list of every style's. A style's [options](#style-options) go in a page's address, `/cipher/sample.html?lettering=scrawled&paper=themed`, and the style's list links each choice. The pages are built when they're loaded, so a change to a style or a fixture shows on reload, and nothing is written to disk. The server listens on 127.0.0.1:3901 only, and won't start while anything else answers on that port.

The tests are in `test/*.test.js`, one file per area, and `npm test` runs the files several at once. While working on one area, run its file alone: `node --test test/fonts.test.js`.

Set `CHROME_PATH` to use a specific browser binary.

A Chrome launch sometimes aborts during the run, unable to load its framework. The tests run such a launch once more, and the run ends by naming the tests it happened in.

# License

[MIT](LICENSE) © 2026 Threepenny Labs LLC
