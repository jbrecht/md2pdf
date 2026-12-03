---
name: create-style
description: How to build a new md2pdf style or change an existing one, document styles (Classic, Modern, Report and the like) and themed ones (Gothic, Elvish, Wanted and the like). Covers what to agree with John before writing CSS, the design rules a style must meet to embed and print, the browser print faults already found and their fixes, the files a new style adds, and how to check the result. Use whenever the work touches styles/ - a new style, a restyle, a fix to how a style looks or prints, a new font, option or paper. Not for renderer changes in lib/ that no style asked for.
---

# Building and changing a style

A style is CSS that has to work in four places at once: inside other people's pages (md2pdf.me's preview and any page that embeds the renderer), through the print dialogs of Chrome, Safari and Firefox, and through headless Chrome in the CLI. Most of what goes wrong is a rule that works in one of them and fails in another. This skill holds what building fifteen styles taught, so you don't find it again.

Three sources, each with its own job:

- **The README's "Adding a style" section** says what a style's files are and how fonts, options, papers and the shared variables work. Read it first; this skill doesn't repeat it.
- **`references/design-rules.md`** says what a design must do to embed and print. Read it before proposing or judging a design.
- **`references/print-faults.md`** lists the browser faults found so far, by CSS feature, each with the fix that worked. Read the parts for the features your style uses before writing them, and all of it before you call a style done.

## 1. Agree the scope before any CSS

John owns the look. Every style, new or changed, starts with a short statement of what it will cover, and you wait for his answer before writing code.

- **A document style** (Academic, Classic, GitHub, Modern, Report, Resume, Worksheet, or a new one of that kind): say what the style or the change covers and what it leaves alone. A paragraph is enough.
- **A themed style**: the fixed-scope process in section 5 applies. It is stricter, and John decided it after one theme ran out of control.

For a change to an existing style, say whether the look is meant to change. If it isn't, every PDF the CLI prints must stay pixel-identical (section 4).

## 2. Write the style

Follow the README for the files. What the README doesn't say:

- **Build it fresh, in the pattern of the existing styles.** Open the nearest existing style and follow its structure: the variables rule first, the `.hljs` reset block, the ligature rule last. Don't adapt CSS from a mockup or a draft (section 5).
- **Stay out of `lib/`.** A style is CSS on the markup the renderer already produces. If a design needs new markup, that is a separate issue for John to decide, not part of the style. Any element the renderer adds inside running text, even an unstyled `<span>`, moves text in every style by a fraction of a pixel and can rewrap a line, which breaks the pixel-identical rule for all of them.
- **Don't edit other styles** while building one.

A new style adds or changes these files. The tests name most of what you miss, but it is quicker to do them all at once:

| File | What goes in |
|---|---|
| `styles/<name>.css`, `styles/print/<name>.css` | The style |
| `styles/fonts/<family>/` | Each bundled family's `.woff2` files and upstream's `OFL.txt` |
| `bin/md2pdf.js` | An entry in `STYLES` |
| `lib/styles.js` | Its `@page` margin in `pageMargins`; an `options` entry if it has options or a paper |
| `demo/index.html` | An `<option>` in the style menu |
| `test/helpers.js` | Its name in `STYLE_NAMES`, which is what runs the per-style tests on it |
| `test/stylesheets.test.js` | A row in the list of styles and the text that marks each one's stylesheet |
| `test/themed-styles.test.js` | A test that it prints with its bundled fonts, and one for each behaviour of its own (a drop cap's conditions, section numbering, a one-weight face that mustn't fake bold) |
| `README.md` | A row in the Styles table, and the Variables table wherever the style uses a variable differently from the others |
| `package.json`, `package-lock.json` | The version, since md2pdf.me picks a style up from a release (CLAUDE.md, "Releases") |

## 3. Check it

Do these in order. Each catches what the one before can't.

1. **Print from the CLI** and read the PDFs: `node bin/md2pdf.js -s <name> <file.md> -o <out.pdf>` for `test/fixtures/sample.md`, `callouts.md` and `edge-cases.md` (a long title, a link opening the first paragraph, math, `#` and `##` inside a quote and a callout, linked code, a later `#`). Write the PDFs to your scratchpad. Use `kit:pdf-check` to render pages to PNG, and look at hairlines, borders and ornaments at 300 dpi (`pages --dpi 300 --pages N`): a border that looks fine or looks missing at 90 dpi is often neither.
2. **Run the tests for the area**, then all of them before the PR: `node --test test/stylesheets.test.js`, `style-variables`, `style-isolation`, `style-spacing`, `page-layout`, `fonts`, `safari` and `themed-styles`; then `npm test`. If Chrome quits mid-run with SIGABRT, it is usually updating itself: run that file again alone.
3. **Check the embed**: `npm run demo` (port 3900), at full width and at 360px. Nothing may escape the document box.
4. **Check Safari's print path yourself** before asking John: `test/webkit-print.swift` prints HTML files through WebKit as Safari's print dialog does (its header has the usage; `test/safari.test.js` shows how the tests call it). It has reproduced every Safari fault John has reported.
5. **John prints from the three browsers.** Run `npm run print-test -- <name>` in your worktree (127.0.0.1:3901; the pages rebuild on reload, and the style's list links a row of pages for each choice of its options) and ask John to print them from Chrome, Safari and Firefox and send the PDFs back. Faults in a browser's print dialog don't show in the CLI's PDFs: the CLI preloads every declared font and only Chrome draws page-margin boxes. Stop the server by its PID when he's done.
6. **Show John the result** as rendered pages on his screen (`open -a Preview <file>`), and wait for his answer on the look before opening the PR.

Keep the checking in proportion. Print the documents above and fix what they show. Don't build sweeps or stress fixtures unless a fault you are fixing needs one to prove the fix.

## 4. Changing an existing style

- **Compare against `main` with `kit:pdf-check`** (the repo's extension for it has the commands, using `test/print-all.sh`). A change that isn't meant to alter the look must show no differing PDF. A change that is meant to must show that style's PDFs and no other's.
- **Whole pages shifted by a change that should be local** usually means an overflow, not your change: one element wider than the page makes Chrome scale the entire document to fit, so fixing or causing one overflow moves everything a little. Print the baseline with the overflowing block removed to confirm.
- **Before calling a fault specific to one style, print the same document in two others.** Several faults that looked like one style's turned out to be shared.
- A changed style ships as a release like any other change the site needs, and md2pdf.me checks its own pages against it.

## 5. Themed styles

Themed styles follow the process John decided on 2026-11-30, recorded as a Decision comment on #76. That comment is the authority; this is what it asks of you.

1. **One style at a time.** Finish one and get John's approval before starting the next. Each is a matter of taste, and he steers the next from the last.
2. **Scope agreed before code.** List every feature in the designer's mockups as *in* (CSS on markup the renderer already produces) or *out* (needs renderer changes, infers meaning from the content, or fights the print engines, as columns did). John approves the list and it goes in the style's issue. Out means out, not later.
3. **Only the style's own files change:** the files in section 2's table, and a new lesson in this skill's references (section 6). No renderer changes and no edits to other styles.
4. **Known differences from the mockups are named up front** in the issue and accepted, not filed as bugs.
5. **A fixed check set:** section 3's three fixtures (`sample.md`, `callouts.md` and the existing `edge-cases.md`) and one document built from the mockups, from the CLI, plus one print per browser. No sweeps or stress documents, and no edge-case fixtures built for the style: `edge-cases.md` is printed as it stands, never added to.
6. **Two review rounds with John** (the scope list, then the rendered PDFs), one code-review pass, then the PR. Fix only real faults in ordinary documents; anything else is one line under "Known gaps" in the PR body, never an issue.
7. **After merge, no hunting.** A fault in the style is filed only when it turns up in a real document and is `severity: breaks` or `wrong`.

If a mockup feature turns out to need renderer work, or keeps fighting a browser, drop it and tell John. Don't engineer around it.

**Designer mockups are a source of values, not of CSS.** John hands over the designer's mockups as page PDFs and HTML exports, usually left untracked in the main checkout's `styles/`. Read the exact fonts, sizes and colours from the HTML exports, check the design against `references/design-rules.md`, propose the direction, and write the style fresh. After the PR opens, delete that style's mockup files from the main checkout, and only that style's.

## 6. Keep this skill current

When a style teaches something new (a browser fault and its fix, a design rule John sets, a step that was missing here), add it to the right reference file in the same PR as the style. Put a fault under its CSS feature, say which browser, and give the fix that worked, with the issue number. Don't keep such lessons in session memory: memory is private to one machine and nobody reviews it.
