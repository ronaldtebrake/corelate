#!/usr/bin/env bash
set -euo pipefail

destination="${1:?pass the absolute path for the Relate executable}"
release_version=1.4.0
extension_version=0.14.0
asset=relate-linux-arm64
release="https://github.com/relatedb/relate/releases/download/v$release_version"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"

for file in "$asset" SHA256SUMS SHA256SUMS.sig; do
  curl --fail --silent --show-error --location --retry 2 "$release/$file" -o "$file"
done
echo 'relate-release ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHgv/GHY5mtv/HopH/J/T7KrTT7eOVFEG2ueT4iRKwbK relate-release' > allowed_signers
ssh-keygen -Y verify -f allowed_signers -I relate-release -n relate-release -s SHA256SUMS.sig < SHA256SUMS
test "$(head -n 1 SHA256SUMS)" = "# relate-release-version: v$release_version"
grep "  $asset$" SHA256SUMS | sha256sum -c -
install -m 755 "$asset" "$destination"
"$destination" extension install git-to-graph --version "$extension_version"
