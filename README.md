# Mofan System

![Foundry v12](https://img.shields.io/badge/foundry-v12-green) ![Foundry v13](https://img.shields.io/badge/foundry-v13-green)

>This is the system download for Foundry VTT.
>
>If you have any bugs, yell at @gensyll.
>
>He's the one coding, I am the writer and sytem creator.
>
>-jyka

## Compendium Packs

System content lives in three Item packs under a **MoFan** folder in the Compendium sidebar:

- **Disciplines** (`discipline` items)
- **Features** (`feature` and `innateFeature` items)
- **Species** (`species` items)

### Where the content actually lives

`packs/<name>/_source/*.json` is the **source of truth** in git, and the only part of `packs/` that is tracked.

`packs/<name>/` itself is a LevelDB database that Foundry opens at runtime. It is generated output: `npm run pack` builds it from `_source`, and it is gitignored. Three consequences worth knowing:

- **`npm run pack` never produces a diff you can review.** The database is derived; the reviewable change is always the `_source` edit. That is intentional.
- A fresh clone has **no** compiled packs, so the Compendium sidebar stays empty until one is built.
- You never need to commit anything under `packs/<name>/` except `_source/`.

### Installing

- **From Foundry** (the manifest URL): you receive a packaged release that already contains the compiled packs. Nothing to do.
- **From a clone of this repository**: run `npm install`, then `npm run pack` before Foundry can see the packs. Re-run `npm run pack` after any change under `_source/`.

> Until the release workflow exists, `system.json` points `download` at a branch archive, which carries no compiled packs. Installing straight from Foundry therefore currently needs the local build step as well.

### Authoring

1. `npm run unpack` — write the compiled packs back into `_source/` so the two agree
2. Author in Foundry (unlock the pack, create or edit items), then `npm run unpack` again to write the changes back to JSON
3. Or edit `_source/` directly and run `npm run pack` to rebuild

**Always unpack before you pack.** `npm run pack` treats `_source/` as the complete desired state — it deletes any record that is not in `_source/`, and overwrites the ones that are. Packing a stale `_source/` silently destroys work authored in Foundry. Packing checks this first and refuses, naming exactly what it would lose, unless you pass `--accept-drift` or `--accept-deletions`.

If a compiled pack cannot be opened at all — a table missing from its manifest, or an interrupted write — packing refuses as well, because there is nothing to compare against. `node tools/packs.mjs pack --rebuild` moves that pack's compiled data to `.pack-backups/` (gitignored) and rebuilds it from `_source/`.

Nothing is deleted, so a rebuild that turns out to have been unnecessary is reversible:

- `node tools/packs.mjs restore --list` shows what is archived, newest first
- `node tools/packs.mjs restore <pack>` puts the newest archive back
- `node tools/packs.mjs restore <pack> --from <stamp>` puts a specific one back

*(Commands that take arguments are shown with the direct `node tools/…` invocation. Through npm they need a `--` separator first — `npm run restore -- --list` — which reads like a typo and fails to remember.)*

An archive is checked before it is used — if it cannot be opened either, the live pack is left alone rather than replaced with something unreadable. Archives are never pruned; delete `.pack-backups/` contents yourself once you are satisfied.

### Checks

- `npm run validate` — every cross-reference inside a pack must be a fully qualified `Compendium.mofan-vtt.<pack>.Item.<id>`. A bare `Item.<id>` resolves only inside the world that authored it and fails silently everywhere else.
- `node tools/check-pack-freshness.mjs` — compares `_source/` against the compiled packs and reports records that would be deleted or overwritten. Add `--verbose` to see the differing field values.

When linking a species innate Feature or a Feature's parent Discipline, use the packed UUID `Compendium.mofan-vtt.<pack>.Item.<id>`. Drop items from the **compendium**, not from the world Items directory — dragging a world copy records the world-local `Item.<id>` form, which breaks on every other install.

Edits made only inside Foundry to system packs are overwritten when the system updates. Keep changes in the JSON sources. See the [Content Packaging Guide](https://foundryvtt.com/article/packaging-guide/).

### Getting Help

Check out the [Official Foundry VTT Discord](https://discord.gg/foundryvtt)! The #system-development channel has helpful pins and is a good place to ask questions about any part of the foundry application.

For more static references, the [Knowledge Base](https://foundryvtt.com/kb/) and [API Documentation](https://foundryvtt.com/api/) provide different levels of detail. For the most detail, you can find the client side code in your foundry installation location. Classes are documented in individual files under `resources/app/client` and `resources/app/common`, and the code is collated into a single file at `resources/app/public/scripts/foundry.js`.

#### Tutorial

For much more information on how to use this system as a starting point for making your own, see the [full tutorial on the Foundry Wiki](https://foundryvtt.wiki/en/development/guides/SD-tutorial)!

Note: Tutorial may be out of date, so look out for the Foundry compatibility badge at the top of each page.

## Sheet Layout

This system includes a handful of helper CSS classes to help you lay out your sheets if you're not comfortable diving into CSS fully. Those are:

- `flexcol`: Included by Foundry itself, this lays out the child elements of whatever element you place this on vertically.
- `flexrow`: Included by Foundry itself, this lays out the child elements of whatever element you place this on horizontally.
- `flex-center`: When used on something that's using flexrow or flexcol, this will center the items and text.
- `flex-between`: When used on something that's using flexrow or flexcol, this will attempt to place space between the items. Similar to "justify" in word processors.
- `flex-group-center`: Add a border, padding, and center all items.
- `flex-group-left`: Add a border, padding, and left align all items.
- `flex-group-right`: Add a border, padding, and right align all items.
- `grid`: When combined with the `grid-Ncol` classes, this will lay out child elements in a grid.
- `grid-Ncol`: Replace `N` with any number from 1-12, such as `grid-3col`. When combined with `grid`, this will layout child elements in a grid with a number of columns equal to the number specified.

## Compiling the CSS

This repo includes both CSS for the theme and SCSS source files. If you're new to CSS, it's probably easier to just work in those files directly and delete the SCSS directory. If you're interested in using a CSS preprocessor to add support for nesting, variables, and more, you can run `npm install` in this directory to install the dependencies for the scss compiler. After that, just run `npm run build` to compile the SCSS and start a process that watches for new changes.
