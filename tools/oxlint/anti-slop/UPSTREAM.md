# Anti-slop for Oxlint

The [upstream installer](https://github.com/dmmulroy/anti-slop/tree/63dbb09f73438e550a6991dc6d778f979ffbf183/skills/install-anti-slop)
is bundled in this repository. The exact source for this copy is the
[plugin snapshot at 9a21aa9b](https://github.com/jimmykane/quantified-self/tree/9a21aa9b10de8ceb9303547c7226ef9134e63592/.agent/skills/install-anti-slop/assets/anti-slop)
(Git tree `54b50f11bed7f52ca1948f8802f4df591644762f`).

The installer copied the rules and helpers unchanged into `tools/oxlint/anti-slop/`.
This directory adds the skill's MIT license and this record. Keep the nested
[ESLint Stylistic notices](vendor/eslint-stylistic/UPSTREAM.md) with the spacing rule.

[The repository configuration](../../../oxlint.anti-slop.json) loads `index.ts`. The optional
`effect/index.ts` ships with the snapshot and is inactive. The parent package marks the
plugin as an ES module for Node. Both Oxlint packages are pinned in the root dev dependencies.

The [change filter](../check.mjs) extends the portal check to new and edited code across the
repository. This scope change preserves the source snapshot, ignore patterns and rule severities.
The [CLI tests](../check.test.mjs) cover accepted edits, rejected violations and missing Git history.

For updates, follow the [vendored plugin update procedure](../../../.agent/skills/install-anti-slop/references/update.md)
and record the new source snapshot and any local changes here.
