# Overflowing tables

Tables too wide for the page even with their cells wrapped. Each prints every column.

## Long words

| Identifier | Configuration | Authentication | Synchronization | Internationalization | Responsibilities | Implementation | Characteristics | Representation | Recommendation | Administration | Infrastructure |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Supercalifragilistic | Antidisestablishment | Pneumonoultramicroscopic | Floccinaucinihilipilification | Hippopotomonstrosesquipedalian | Incomprehensibilities | Uncharacteristically | Counterrevolutionaries | Electroencephalograph | Disproportionately | Interdisciplinary | Telecommunications |

## Short values beside long ones

| Id | Status | Released | Package | Commit | Notes |
|---:|--------|----------|---------|--------|-------|
| 1024 | Shipped | 2026-11-26 | `@threepenny/md2pdf-renderer-katex-extension` | 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b | Donaudampfschifffahrtsgesellschaftskapitän |
| 98 | Draft | 2026-10-03 | `superLongCamelCaseIdentifierName` | 2fd4e1c67a2d28fced849ee1bb76e7391b93eb12 | See https://github.com/jbrecht/md2pdf/issues/116/long/path/segment |

## Inside other blocks

- A list item:

  | Key | ConfigurationIdentifierForTheRenderer | Value |
  |-----|------|-------|
  | a | `fitTablesToTheirOwnContainingBoxWithoutShrinking` | https://example.com/a/very/long/url/that/goes/on/and/on/without/a/single/space |

> A quote:
>
> | Checksum | Checksum | Checksum |
> |---|---|---|
> | e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 | 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 | 2fd4e1c67a2d28fced849ee1bb76e7391b93eb12 |

> [!NOTE]
> | Package | Package |
> |---|---|
> | `@threepenny/md2pdf-renderer-katex-extension-for-tables` | `@threepenny/md2pdf-renderer-highlight-extension-for-tables` |

<details><summary>A collapsed section</summary>

| Path | Path |
|---|---|
| /usr/local/lib/node_modules/@threepenny/md2pdf/styles/print/cyberpunk.css | /Applications/Google Chrome.app/Contents/MacOS/Google Chrome |

</details>

## Formulas in cells

| Name | Description of the model | Formula |
|------|--------------------------|---------|
| Logistic growth | Population limited by carrying capacity | $$\frac{dP}{dt} = rP\left(1 - \frac{P}{K}\right) + \sum_{i=1}^{n} \alpha_i \beta_i \gamma_i \delta_i \epsilon_i \zeta_i \eta_i \theta_i \iota_i \kappa_i \lambda_i \mu_i \nu_i \xi_i \pi_i \rho_i \sigma_i \tau_i \upsilon_i \phi_i \chi_i \psi_i \omega_i$$ |
| Decay | Exponential | $$N = N_0 e^{-\lambda t}$$ |

| Term | Formula | Note |
|---|---|---|
| Sum | $$a_1 + a_2 + a_3 + a_4 + a_5 + a_6 + a_7 + a_8 + a_9 + a_{10} + a_{11} + a_{12} + a_{13} + a_{14} + a_{15} + a_{16} + a_{17} + a_{18} + a_{19} + a_{20} + a_{21} + a_{22} + a_{23} + a_{24} + a_{25} + a_{26} + a_{27} + a_{28} = S$$ | Incomprehensibilities |

| Formula | Identifier | Configuration | Authentication | Synchronization |
|---|---|---|---|---|
| $$x$$ | Supercalifragilisticexpialidocious | Antidisestablishmentarianism | Pneumonoultramicroscopicsilicovolcanoconiosis | Floccinaucinihilipilification |

| Formula | Package |
|---|---|
| $$\sum_{i=1}^{n} x_i^2 + y_i^2 + z_i^2 = r^2$$ | `@threepenny/md2pdf/styles/print/cyberpunk/with/a/longer/path/to/the/file.css` |

## Code that breaks at slashes and dots

| Export | What it is |
|---|---|
| `@threepenny/md2pdf/render` | `createRenderer({ hljs, math?, html?, idPrefix?, highlightBudget? })`, `buildDocument({ bodyHtml, title, css, pageSize?, head? })`, `isPageSize(size)` (whether `buildDocument` takes `size` as its `pageSize`), `titleOf(markdown, fallback)`, `escapeHtml(s)`, `cssString(s)`, `headingText(html)` |
| `@threepenny/md2pdf/styles` | `pageMargins`: each style's `@page` margin at default spacing, e.g. `pageMargins.classic` is `'1in 1.1in 0.9in'` |
| `@threepenny/md2pdf/styles/<name>.css` | Each style's on-screen look, scoped to `.markdown-body`. For `github`, load `github-markdown-css/github-markdown-light.css` first |
| `@threepenny/md2pdf/styles/print/<name>.css` | Each style's print rules: page margins, running headers and page numbers, collapsed `<details>` sections printed open |

| Name | Kind | Example | Note |
|---|---|---|---|
| `.markdown-body.markdown-body-wide` | Leading dot | `~/dev/md2pdf/styles/print/` | Ends in a slash; see [md2pdf.me](https://md2pdf.me) for `v2.5.0` |
| `__init__.py.template_original` | Underscores | `../lib/fit.js/../lib/render.js` | `...args_with_a_long_name`, `__dirname_of_the_module` |
| `snake_case_identifier.ext` | Version | `v2.5.0-beta.12.build.2026` | Address `192.168.100.200.255.255` |
| https://example.com//double//slashes/path | Link | [someone.long@example.co.uk](mailto:someone.long@example.co.uk) | https://example.com/search?q=table&page=2#results |
| [the/guide/getting-started `src/lib/fit.js`](https://example.com/guide) | Link around code | Short | Note |
| `std::collections::HashMap::with_capacity` | Path | e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 | `@threepenny/md2pdf/styles/print/<name>.css` |
