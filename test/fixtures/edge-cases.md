# A Deliberately Long Document Title That Has to Wrap onto a Second Line in Every Style and Its Running Header

[A link](https://md2pdf.me) opens this paragraph, so the first word on the page after the title is linked text, in whatever colour and underline the style gives links, and a style that sets a drop cap or a small-caps opening has to cope with it.

Inline math such as $e^{i\pi} + 1 = 0$ sits in a line of text, and a displayed formula stands on its own:

$$
\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$

> # A first-level heading inside a quote
>
> ## A second-level heading inside the same quote
>
> The quote's own text, after both headings. Neither heading is the document's title.

> [!NOTE]
> # A first-level heading inside a callout
>
> ## A second-level heading inside the same callout
>
> The callout's own text, after both headings.

## Linked code

[`createRenderer`](https://github.com/jbrecht/md2pdf) is code inside a link, and so is the whole of [`npm run print-test`](https://www.npmjs.com/package/@threepenny/md2pdf). A link can also hold code partway through: [run `md2pdf --list-styles` to see them](https://md2pdf.me).

# A later first-level heading

Only the first first-level heading is the document's title. This one shows in the body, and the running header keeps the first.
