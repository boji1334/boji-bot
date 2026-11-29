#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

work="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/boji-ios-device"
output="$PWD/dist/ios"
mkdir -p "$work" "$output" "$work/package/Payload"

xcodebuild -version
xcrun --sdk iphoneos --show-sdk-version
swiftc ios/BojiBot/NavigationPolicy.swift ios/Shared/CompletionRoute.swift ios/Tests/main.swift -o "$work/policy-tests"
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
[[ "$(/usr/libexec/PlistBuddy -c 'Print :NSSupportsLiveActivities' "$info")" == 'true' ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$info")" == 'bojibot' ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconName' "$info")" == 'AppIcon' ]]
widget="$app/PlugIns/BojiBotActivity.appex"
widget_info="$widget/Info.plist"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$widget_info")" == 'com.boji1334.bojibot.activity' ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :NSExtension:NSExtensionPointIdentifier' "$widget_info")" == 'com.apple.widgetkit-extension' ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$widget_info")" == "$version" ]]
[[ "$(xcrun lipo -archs "$widget/BojiBotActivity")" == 'arm64' ]]
[[ ! -e "$widget/embedded.mobileprovision" && ! -d "$widget/_CodeSignature" ]]


bundle="BojiBot-$version-unsigned.ipa"
ditto "$app" "$work/package/Payload/BojiBot.app"
ditto -c -k --keepParent "$work/package/Payload" "$output/$bundle"
unzip -tq "$output/$bundle"
(cd "$output" && shasum -a 256 "$bundle" > "$bundle.sha256")
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo '### iPhone device build'
    printf '\n- %s\n- arm64; unsigned app and Live Activity extension; no provisioning profiles\n' "$bundle"
    printf '\n```text\n'
    cat "$output/$bundle.sha256"
    printf '```\n'
  } >> "$GITHUB_STEP_SUMMARY"
fi
