#!/usr/bin/env bash
set -euo pipefail

if [[ -n "${CI:-}" ]]; then
  echo "Signed phone updates run on a local Android build machine." >&2
  exit 1
fi

release_profile="$HOME/.config/quantified-self/android-release/release.env"
if [[ ! -r "$release_profile" ]]; then
  echo "Set up your Android signing profile at $release_profile before updating a phone." >&2
  exit 1
fi

# This profile is maintained locally outside every checkout.
set -a
source "$release_profile"
set +a
exec node android.mjs --profile distribution --update "$@"
