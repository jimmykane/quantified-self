# Anti-slop rules

The [upstream skill](https://github.com/dmmulroy/anti-slop/tree/63dbb09f73438e550a6991dc6d778f979ffbf183/skills/install-anti-slop)
supplied the [original rule snapshot](https://github.com/jimmykane/quantified-self/tree/9a21aa9b10de8ceb9303547c7226ef9134e63592/.agent/skills/install-anti-slop/assets/anti-slop)
(Git tree `54b50f11bed7f52ca1948f8802f4df591644762f`).

Oxlint loads [the generic plugin](anti-slop/index.ts) directly. The parent package marks the
assets as ES modules. The rule sources are unchanged. Keep the [MIT license](../LICENSE) and
[ESLint Stylistic notices](anti-slop/vendor/eslint-stylistic/UPSTREAM.md) with the rules.
