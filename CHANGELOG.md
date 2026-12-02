# Changelog

All notable changes to the MoFan system for Foundry VTT. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

Requires Foundry VTT 12.328 or later. Verified against 13.351.

## [Unreleased]

## [0.3.1] — 2026-12-01

### Fixed

- **The changelog shown inside the installed system was the template's boilerplate.** It
  reported version 1.2.0 and claimed Foundry v10 support, neither of which was ever true.
  The shipped `CHANGELOG.md` now describes this system and carries the actual 0.3.0 release
  notes.

## [0.3.0] — 2026-12-01

First tagged release, and the first built by the release pipeline — so the compendium
packs in this download are compiled from source rather than committed as binaries. Read
**Compendium packs** in the README before installing.

Because this is the first tag, it carries the whole development history since 0.2.0
rather than a focused set of changes. Existing worlds keep their actors and compendium
content.

### Added

- **Release pipeline.** Tagging `release-*` builds the CSS and compendium packs, validates
  references, and publishes a system archive plus manifest as release assets. Installs and
  updates from Foundry now receive working compendiums.
- **Homebrew flag on Features.** Marks a world Item as a deliberate addition to a
  published discipline. Without it, world copies of published features are ignored by the
  discipline sync; with it, they unlock and apply like any other feature. The checkbox sits
  in the Parent Discipline box on the feature sheet, with the explanation on hover.
- **`npm run validate`** — checks every compendium cross-reference is fully qualified
  (`Compendium.mofan-vtt.<pack>.Item.<id>`) and resolves to a real document.
- **Pack freshness guard** — packing refuses when it would delete records absent from
  `_source/` or overwrite compiled content that differs, and names the records and fields
  involved. Accept either category deliberately with `--accept-deletions` /
  `--accept-drift`.
- **Pack recovery** — `node tools/packs.mjs pack --rebuild` and
  `node tools/packs.mjs restore` recover a compiled pack that will not open. The old copy
  is archived to `.pack-backups/` rather than deleted, and a restore checks the archive
  opens before replacing anything.

### Changed

- **Compendium packs ship as JSON sources.** `packs/*/_source/` is the tracked source of
  truth; the compiled LevelDB beside it is generated and no longer committed.
- **Discipline feature sync reads the pack index** instead of deserialising every document
  on each level change.
- **SCSS migrated from `@import` to `@use`.** Compiled CSS is byte-identical, so there is
  no visual change; the build no longer emits Dart Sass deprecation warnings.

### Fixed

- **Duplicate discipline features.** Adding a discipline created two of every child
  feature when a world copy of that feature existed alongside the compendium one.
- **Active Effects had no effect on Fortitude.** An effect changing Fortitude now moves
  maximum HP with it.
- **Right-clicking a skill icon stopped lowering training** once the sheet re-rendered —
  only advancing worked. Left-click was unaffected because it uses delegated handling;
  right-click used a listener bound once, to the first render's element.
- **Weapon chat cards could open two roll dialogs** from a single click when both
  chat-render hooks fired for one message.
- **Health breakdown could show zeros** instead of the real values, because the derived
  totals were not part of the actor schema and a computation that never ran read the same
  as a genuine zero.
- **Jotnar's innate features** pointed at world-local ids and failed to resolve on any
  other install.
- **Shipped metadata** — the README advertised Foundry v11, which the system does not
  support, and `system.json` carried a placeholder issues URL.

### Removed

- `template.json` — unused legacy schema that had drifted from the DataModels.
- `module/documents/actor/actor.ts` — dead TypeScript from the system template. Never
  imported, never compiled, never executed.

### Developer notes

- `MofanActor#prepareDerivedData` now chains to `super.prepareDerivedData()`.
- The health breakdown fields (`base`, `speciesBonus`, `fortitude`, `disciplineBonus`) are
  declared schema fields rather than properties attached to the prepared instance.
- Dev dependency advisories cleared (`js-yaml`, `source-map-js`). Nothing shipped was
  affected.
- New tooling: `tools/packs.mjs`, `tools/check-pack-freshness.mjs`,
  `tools/validate-packs.mjs`.
- README: commands that take arguments are documented with the direct `node tools/…`
  invocation, so they don't depend on remembering npm's `--` separator.

### Upgrading

An installed copy upgrades normally through the manifest. If you develop from a clone,
`npm install && npm run pack` is now required before Foundry can see the compendiums — see
*Compendium Packs* in the README.

## [0.2.0] — never tagged

The development line before the first release, carried in `system.json` but never published
as a tag. Character and NPC sheets, species with innate features, disciplines with
level-gated feature unlocks, skill training with parent-ability inheritance, weapons with
attack and damage rolls, weapon chat cards, and the first compendium packs.
