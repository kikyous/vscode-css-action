# Code Actions for CSS

A VS Code extension that replaces colors and sizes with project variables, converts
px values to rem, and lets you search and insert style variables.

Available in CSS, SCSS, Less, Vue, JavaScript React (JSX), and TypeScript React
(TSX) files.

## Quick start

Add your variable files to your workspace's `.vscode/settings.json`:

```json
{
  "cssAction.variablesFile": [
    "src/style/abstracts/_color.scss",
    "src/style/abstracts/_variables.scss"
  ]
}
```

A single file path is also supported:

```json
{
  "cssAction.variablesFile": "src/style/variables.scss"
}
```

Paths are relative to the **first workspace folder**. List the files that contain
variable declarations directly; Sass imports are not followed.

For example, with these declarations in your configured files:

```scss
$primary: #20bec8;
$body-size: px2rem(16px);
```

Write the following in a SCSS file and invoke **Quick Fix** on either property
line (`Cmd+.` on macOS, `Ctrl+.` on Windows/Linux):

```scss
.example {
  color: #20bec8;
  font-size: 16px;
}
```

The color offers `$primary`. The size offers `$body-size`, `1rem`, and
`px2rem(16px)` with the default settings. Selecting a candidate applies that
replacement; the extension does not automatically rewrite your styles.

## Features

### Replace colors with variables

Color quick fixes match equivalent values, including hex colors, RGB/RGBA,
HSL/HSLA, and named colors. If multiple variables have the same color, each is
offered as a candidate.

For example, a matching `$primary` declaration offers this replacement:

```scss
// Before
color: #20bec8;

// After selecting the variable quick fix
color: $primary;
```

### Replace sizes and convert px

By default, size quick fixes offer:

- Variables with a matching size value.
- A rem value calculated using `cssAction.rootFontSize`.
- The original value wrapped in `px2rem(...)`.

For `16px`, a root font size of `16` produces `1rem`. A declaration such as
`$body-size: px2rem(16px)` can match `16px`: the extension extracts the size from
the declaration rather than evaluating the Sass function.

`rootFontSize` only controls the extension's rem calculation. It does not change
your page's root font size or the behavior of your project's Sass functions.
The generated `px2rem(...)` expression requires that function to exist in your
project.

For `font-size: 16px`, choose the candidate you need:

```scss
font-size: $body-size;
font-size: 1rem;
font-size: px2rem(16px);
```

### Search and insert variables

Run **CssAction: Pick css variable** from the Command Palette. Search by variable
name or value, then choose a variable to replace the current editor selections or
insert it at the cursor.

The picker includes variables from all configured files. The extension recognizes
Sass `$name`, Less `@name`, and CSS custom property `--name` declarations. CSS
custom properties are inserted as `var(--name)`.

## Configuration

| Setting | Type | Default | Purpose |
| --- | --- | --- | --- |
| `cssAction.variablesFile` | `string` or `string[]` | Unset | Variable file paths, shared by color replacement, size replacement, and variable search. |
| `cssAction.rootFontSize` | `integer` | `16` | Base font size used to convert px to rem. Use a positive value. |
| `cssAction.colorReplaceOptions` | `string[]` | `["<%= _VAR_NAME_ %>"]` | Templates for color replacement candidates. |
| `cssAction.pxReplaceOptions` | `string[]` | See below | Templates for size replacement candidates. |

The default replacement templates are:

```json
{
  "cssAction.rootFontSize": 16,
  "cssAction.colorReplaceOptions": ["<%= _VAR_NAME_ %>"],
  "cssAction.pxReplaceOptions": [
    "<%= _VAR_NAME_ %>",
    "<%= _REM_RESULT_ %>",
    "px2rem(<%= _MATCHED_TEXT_ %>)"
  ]
}
```

Templates use EJS syntax. Each entry defines a replacement candidate:

| Placeholder | Meaning | Available in |
| --- | --- | --- |
| `_VAR_NAME_` | A matching variable name, including its prefix or `var(...)` wrapper. No candidate is generated if no variable matches. | Color and size templates |
| `_MATCHED_TEXT_` | The original matched text, such as `#20bec8` or `16px`. | Color and size templates |
| `_REM_RESULT_` | The calculated rem result. | Size templates only |

For a project using a different conversion function, replace the default wrapper
with your function's name, for example:

```json
{
  "cssAction.pxReplaceOptions": [
    "<%= _VAR_NAME_ %>",
    "to-rem(<%= _MATCHED_TEXT_ %>)"
  ]
}
```

## Automatic refresh and troubleshooting

- Saving, creating, or deleting a configured file automatically refreshes the
  variables. No window reload is needed.
- Changing `cssAction.variablesFile` refreshes the file list and variables.
- Changes to replacement templates or root font size take effect immediately.
- Variables with the same value remain separate candidates; repeated entries
  with the same name and value are deduplicated.
- Use an empty array (`[]`) to clear the variable sources. Size conversion
  candidates that do not require variables remain available.

If a file cannot be read, the extension skips it and continues with the other
files. Open **View > Output** and select **CSS Action** to see the affected path
and error. Check the path relative to the first workspace folder and save any
variable edits before retrying.

## Limitations

- Only explicitly configured files are read. Sass `@import`, `@use`, and
  `@forward` are not resolved.
- Variable declarations are matched using regular expressions. Sass expressions,
  variable references, and module namespaces are not evaluated.
- Size matching uses basic integer-unit patterns for px, rem, and em. Fractional
  and negative sizes are not fully supported.
- Quick fixes examine the first matching expression on the current line. Put
  declarations on separate lines when checking multiple values.
- Multi-root workspace paths are resolved from the first folder, rather than
  separately for each open document.
