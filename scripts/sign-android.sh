#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_HOME:?Set ANDROID_HOME}" "${ANDROID_KEYSTORE:?Set ANDROID_KEYSTORE}" "${ANDROID_SIGNING_PASSWORD:?Set ANDROID_SIGNING_PASSWORD}"
input=${1:?Expected unsigned APK path}
output=${2:?Expected output APK path}
build_tools="$ANDROID_HOME/build-tools/36.0.0"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"$build_tools/zipalign" -P 16 -f 4 "$input" "$tmp/aligned.apk"
"$build_tools/apksigner" sign --ks "$ANDROID_KEYSTORE" --ks-key-alias voicemate-release \
  --ks-pass env:ANDROID_SIGNING_PASSWORD --key-pass env:ANDROID_SIGNING_PASSWORD \
  --v4-signing-enabled false --out "$tmp/signed.apk" "$tmp/aligned.apk"
"$build_tools/apksigner" verify --verbose --print-certs "$tmp/signed.apk"
mkdir -p "$(dirname "$output")"
mv "$tmp/signed.apk" "$output"
