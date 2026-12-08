# Extractor

**In one sentence:** The extractor renders every cell of a Storybook (story × variant × state × theme) in headless Chromium and records what the browser drew: computed styles, geometry, the CSS rules that matched with their `var()` tokens, and ARIA semantics.

```sh
pnpm install   # Node 20.19+, Playwright's Chromium (npx playwright@1.65.1 install chromium)
node bin/extract.mjs --storybook ../../examples/shadcn-neutral/storybook/storybook-static --out .stroma/extract
# extracted 834 cells from 8 stories into .stroma/extract
```

Options: `--story <id>` (repeatable) to extract some stories, `--where <arg>=<value>` (repeatable) to keep some variant combinations, and `--root <css selector>` for a design system that marks no parts (Carbon: `--root '.cds--btn, .cds--tag, .cds--tile'`). The output folder must be empty or absent; the extractor never deletes anything.

## What it reads

Nothing here knows about any particular design system. Everything comes from the Storybook and the DOM:

| What | Where it comes from |
| --- | --- |
| Stories | The build's `index.json` |
| Variant axes | Each story's `argTypes` that have `options`, read through Storybook's own story store |
| Themes | The items of a `theme` global's toolbar (none: one unthemed pass) |
| States | `rest`; `hovered` and `focused` (forced through the DevTools protocol) when the root is interactive; `disabled` when the story has a `disabled` control |
| The component's root | The first element in the story marked `data-slot`, `data-part` or `data-scope` (shadcn, Ark and Chakra mark their parts this way), or the first match of `--root` (its `class` attribute is recorded, so inference can name it) |

Cells are set through Storybook's preview channel (`updateStoryArgs`, `updateGlobals`), the way its own UI does: **Storybook ignores `args` in the iframe URL.** After each render the extractor checks the args and theme Storybook actually holds, and stops if they differ, so a cell is never measured under the wrong label.

`index.json` also holds `page`: the page's background and text colour per theme (from `<body>`, else `<html>`, else white), for a DSIR whose tokens do not name them.

## An image of every cell

Beside each cell file the extractor saves `<cell>.png`: what Chrome drew for the component's root, its box plus a 6 px margin (a focus ring or a shadow sits outside the box), at 2x like the Flutter goldens. The images are deterministic (two extractions are byte-identical) and are what the oracle compares Flutter with, so a design system needs no Chrome reference sheet of its own. The cell files are unchanged by the 2x rendering: CSS pixels and computed styles do not depend on it.
## Coverage: what the stories did not exercise

The extractor describes only what a story draws, so `index.json` also holds a `coverage` section, per story, of facts about the cells it measured:

| Field | Says |
| --- | --- |
| `axes` | Each variant axis's options, and any the cells did not render (`--where` leaves the rest out) |
| `uncontrolled` | Args with a control and no options (a text or boolean control): nothing varies them |
| `states` | The states measured (`rest`, `hovered`, `focused`, `disabled`) |
| `icon` | Whether the root had an `svg` child: `never`, `sometimes` or `always` |
| `parts` | Child parts (`data-slot`, `data-part`, `data-scope`) and how often each was present |

`node bin/coverage.mjs <extraction dir>` (`stroma-coverage`) prints it as a table, and `stroma-extract` ends with the gaps it can name without judgement (an axis option not rendered, args no cell varies). The report states facts; whether a component should have an icon is for a person to decide. On this repository's Storybooks it shows, for instance, that shadcn's Badge shows no icon unless the `WithIcon` story is included, and that **no Carbon Button story draws an icon** though Carbon's own Storybook has icon-button stories.

## Which font drew the text

A web font that fails to load is replaced silently, and a font installed on the extracting machine is a different font on another one. So `index.json` also holds `fonts`, per story, from Chrome's own record of the faces that drew the root's text (`CSS.getPlatformFontsForNode`), against the family the component asked for first:

| `source` | Means |
| --- | --- |
| `web` | The page loaded it: the same on every machine |
| `system` | Installed on this machine, not loaded by the page: **what was measured depends on the machine** |
| `fallback` | Not the requested family at all: it did not load |
| `null` | The component drew no text (an icon-only button) |

The extractor's summary names a `system` or `fallback` story, `stroma-coverage` prints it, and inference writes a `note` on the DSIR's font token (`measured in a font installed on the machine that extracted it (Roboto Medium)…`) so the DSIR says what its numbers were measured in. On this repository's Storybooks: shadcn's Inter and Carbon's IBM Plex Sans are `web`; Material UI's Roboto is `system` (it is installed here; the page does not load it).

## Text widths

Chromium is launched with `--font-render-hinting=none`. Without it, Linux rounds each glyph's advance to a whole pixel: the same text came out narrower than on macOS and than in Flutter, enough to wrap a card description on one platform and not the other.

## No network

Every request that is not to the Storybook's own server is aborted, and `index.json` lists them under `blocked` (the key is absent when there were none). A CDN font can't change a measurement, and one that is missing shows up as a URL, not as a quietly different width.

## What it writes

`<out>/<story id>/<theme=…,axis=…,state=…>.json`, one per cell, and `<out>/index.json` listing them. A cell, trimmed:

```json
{
  "story": "button--default", "theme": "light", "args": { "size": "default", "variant": "default" }, "state": "rest",
  "elements": [{
    "tag": "button", "role": "button", "text": "Button",
    "attrs": { "data-size": "default", "data-slot": "button", "data-variant": "default" },
    "box": { "x": 0, "y": 0, "w": 75.844, "h": 36 },
    "style": { "height": "36px", "padding-left": "16px", "border-top-left-radius": "8px", "background-color": "oklch(0.205 0 0)" },
    "rules": [
      { "selector": ".h-9", "at": ["@layer utilities"], "decls": [["height", "calc(var(--spacing) * 9)"]] },
      { "selector": ".bg-primary", "at": ["@layer utilities"], "decls": [["background-color", "var(--primary)"]] }
    ],
    "vars": { "--primary": "oklch(20.5% 0 0)", "--spacing": "0.25rem" }
  }]
}
```

- `elements` is the root and every element under it, in document order. `box` is relative to the root.
- `style` holds a fixed list of computed properties (`src/measure.mjs`).
- `rules` holds the **author** rules that matched, in cascade order, with declarations as written, so `var(--primary)` survives. Browser defaults are left out; they're already in the computed style.
- `vars` gives the computed value of every custom property those rules reference, following `var()` inside values. That's how a raw colour gets its token name back.

Output is deterministic: sorted keys, numbers rounded to 0.001, no timestamps or paths, and CSS transitions finished through the DevTools Animation domain rather than by waiting. Two runs over the same build give byte-identical files.

## What can go wrong

| What you see | Why | What to do |
| --- | --- | --- |
| `<story>: no component root in #storybook-root …` | Nothing in the story is marked `data-slot`, `data-part` or `data-scope` | Mark the component's root part (or extend `ROOT_SELECTOR` for your design system's convention) |
| `<story>: Storybook rendered variant=…, not …` | Storybook refused an arg value | Check the story's `argTypes` options |
| `… is not empty; use a fresh directory` | The output folder already holds files | Pass a new `--out` |
| `Executable doesn't exist` | Playwright's Chromium isn't installed | `npx playwright@1.65.1 install chromium` |

Not covered yet: pseudo-elements (`::before`, `::after`) and stories that render into portals outside `#storybook-root`.
