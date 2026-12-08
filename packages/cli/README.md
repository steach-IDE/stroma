# Stroma CLI

**In one sentence:** `stroma` turns a Storybook build into a DSIR and a committed DSIR into a Flutter package (the Dart emitter compiled to JavaScript), so **Node alone** is enough: no Dart, no Flutter.

```sh
pnpm install && pnpm run build     # once, with the Dart SDK on PATH: compiles the emitter into dist/
node bin/stroma.mjs init --storybook <build folder> --name acme_ui --license MIT
node bin/stroma.mjs extract        # renders the build, writes design-system/acme_ui.dsir.json and dsir.lock
node bin/stroma.mjs emit           # writes the package from design-system/acme_ui.dsir.json
node bin/stroma.mjs emit --check   # exit 1, naming the file, if a generated file is stale
node bin/stroma.mjs verify         # needs Flutter: compares the package with the browser, writes scorecard.md
```

(Published as `@steach/stroma` it is `npx @steach/stroma <command>`; it is not published yet.)

## Quickstart: your own design system

Stroma is not on npm yet. Someone with this repository and the Dart SDK builds the tarball once (`pnpm install && npm pack` in `packages/cli`); you need Node 20.19+, and Flutter for `verify`.

```sh
npm install /path/to/steach-stroma-0.0.0.tgz
npx storybook build                       # in your design system: writes storybook-static/
npx stroma init --storybook ./storybook-static --name acme_ui --license MIT
npx stroma extract                        # downloads Chromium the first time
npx stroma emit                           # writes packages/acme_ui
npx stroma verify                         # compares it with the browser; read design-system/scorecard.md
```

**What your Storybook needs:** variants as `argTypes` with `options`; a `theme` global with toolbar items, if you have themes; and each component's outer element marked with `data-slot`, `data-part` or `data-scope`. Without a marker, set `"source": { "root": ".acme-button, .acme-badge" }` in `stroma.config.json` to the classes those elements carry.

**Fonts:** `emit` names the `.ttf` files to copy into the package's `fonts/`. A system font (`system-ui`, `-apple-system`) needs none.

**What to expect.** It suits components drawn from one element with an optional icon and text: buttons, badges, tags, tiles. **Not covered:** inputs, dialogs, menus, tables or anything with its own behaviour; CSS outlines (so a focus indicator drawn that way is missing in Flutter); pseudo-elements and portals. Compound components such as cards are only compared for shadcn's. Always read the scorecard's "Unsupported" and "not verified" rows, and look at the package before you ship it: the gates check sizes and colours, not every pixel.

## What works in this version

| Command | Status |
| --- | --- |
| `init` | Writes `stroma.config.json` from flags, or from prompts on a terminal. Refuses to overwrite without `--force` |
| `extract` | Renders every story of a local `storybook build`, writes the DSIR and `dsir.lock`, prints coverage gaps and blocked requests. Downloads Chromium on first run. `--root <selector>` for a system that marks no parts. The raw cells stay in `.stroma/extract` (gitignore it) |
| `emit` | Writes the Flutter package from the DSIR and lists what it wrote in `.stroma-files` (commit it); removes only listed files it no longer writes, never files you added; refuses a folder holding someone else's package; says which font files the package needs |
| `emit --check` | Exits 1 naming each stale file (edited, missing, or no longer emitted); the guard for a pull request |
| `verify` | Checks the package is up to date and has its fonts, extracts the Storybook again, renders the package with Flutter and compares. Writes `scorecard.md` next to the DSIR; exits 1 if a gate fails or nothing was compared. A component with no compared cell is "not verified" (it does not fail the run). Parts of a compound component are gated on position, height and text colour only. Leaves the DSIR and goldens alone. Renders differ by platform: treat Linux as the reference |
| `review`, `update` | **Not in this version**: they exit 2 saying so (`feat-010`, later slices) |

## `stroma.config.json`

```json
{
  "source": { "storybookBuild": "storybook/storybook-static", "license": "Apache-2.0", "root": ".cds--btn, .cds--tag, .cds--tile" },
  "package": { "name": "carbon_ui", "path": "packages/carbon_ui" },
  "dsir": "inferred/carbon.dsir.json",
  "overrides": "overrides.json",
  "handWritten": []
}
```

Paths are relative to the config file. `dsir` defaults to `design-system/<package name>.dsir.json`; `package.fonts: false` writes a package with no fonts; `scribMapping` adds the Scrib adapter. For `extract`: `source.license` is required; `source.root` and `source.version` are optional; `overrides` is a file or a folder of `*.json` applied in name order (default `design-system/overrides`), in the format `packages/infer` describes. The three examples (`examples/*/stroma.config.json`) are working configs.

## How the JavaScript emitter is built, and why it can be trusted

`packages/emitter-flutter/web/emit_js.dart` is a small entry point (JSON in, JSON out) that `dart compile js` turns into `dist/emit.js` (about 870 KB, `dart_style` included). dart2js's runtime expects a browser's `self` and `location`, so `src/emitter.mjs` defines both before loading it. The test suite runs `emit --check` in each example, with no Dart on the `PATH`, against the packages the **native Dart emitter** wrote (shadcn 16 files, Carbon 14, Material UI 12): byte-identical, so the two cannot drift unnoticed.

| What you see | Why | What to do |
| --- | --- | --- |
| `the emitter is not built` | `dist/` is a build output, not committed | `pnpm run build` (needs the Dart SDK once) |
| `no stroma.config.json` | Not run from the project folder | `stroma init`, or `--config <file>` |
| `the DSIR … does not exist` | `extract` has not run | Run it, put the DSIR at the path the message names, or set `"dsir"` |
| `needs "source.license"` | The licence is missing, unknown or forbids derivatives | Set the SPDX id, if you may convert this system |
| `a hosted Storybook URL is not supported yet` | `extract` reads a folder | `storybook build`, then set `source.storybookBuild` |
| `… is not a valid DSIR` | The file does not match the format (`packages/dsir`) | Fix the paths it lists, or run `extract` again |
| `DSIR style key "…" has no Flutter mapping` | The DSIR holds a style the emitter cannot print | Teach the emitter the key (see `packages/emitter-flutter`) |
