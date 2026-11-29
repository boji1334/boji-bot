#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

work="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/boji-ios-device"
output="$PWD/dist/ios"
mkdir -p "$work" "$output" "$work/package/Payload"

xcodebuild -version
xcrun --sdk iphoneos --show-sdk-version
swiftc ios/BojiBot/NavigationPolicy.swift ios/Tests/main.swift -o "$work/policy-tests"
"$work/policy-tests"

xcodebuild -project ios/BojiBot.xcodeproj -scheme BojiBot -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath "$work/build" \
  CODE_SIGNING_ALLOWED=NO -quiet build

app="$work/build/Build/Products/Release-iphoneos/BojiBot.app"
info="$app/Info.plist"
version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$info")" == 'com.boji1334.bojibot' ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :DTPlatformName' "$info")" == 'iphoneos' ]]
[[ "$(xcrun lipo -archs "$app/BojiBot")" == 'arm64' ]]
[[ ! -e "$app/embedded.mobileprovision" && ! -d "$app/_CodeSignature" ]]

bundle="BojiBot-$version-unsigned.ipa"
ditto "$app" "$work/package/Payload/BojiBot.app"
ditto -c -k --keepParent "$work/package/Payload" "$output/$bundle"
unzip -tq "$output/$bundle"
(cd "$output" && shasum -a 256 "$bundle" > "$bundle.sha256")
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo '### iPhone device build'
    printf '\n- %s\n- arm64; unsigned; no provisioning profile\n' "$bundle"
    printf '\n```text\n'
    cat "$output/$bundle.sha256"
    printf '```\n'
  } >> "$GITHUB_STEP_SUMMARY"
fi
