#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

work="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/boji-ios-simulator"
output="$PWD/dist/ios-smoke"
mkdir -p "$work" "$output"
bundle_id='com.boji1334.bojibot'
device="$(xcrun simctl list devices available -j | jq -r '[.devices[][] | select(.isAvailable and (.name | startswith("iPhone")))][0].udid // empty')"
if [[ -z "$device" ]]; then
  echo 'No available iPhone simulator on this runner.' >&2
  exit 1
fi

xcodebuild -project ios/BojiBot.xcodeproj -scheme BojiBot -configuration Debug \
  -sdk iphonesimulator -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$work/build" \
  CODE_SIGNING_ALLOWED=NO -quiet build
app="$work/build/Build/Products/Debug-iphonesimulator/BojiBot.app"
# A local ad-hoc signature is for the simulator app only. It does not sign the device IPA.
codesign --force --sign - "$app/PlugIns/BojiBotActivity.appex"
codesign --force --sign - "$app"
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$app"
xcrun simctl launch "$device" "$bundle_id"

loaded=0
for attempt in {1..15}; do
  sleep 3
  events="$(xcrun simctl spawn "$device" log show --last 4m --style compact \
    --predicate 'subsystem == "com.boji1334.bojibot" AND category == "Browser"' 2>/dev/null || true)"
  if grep -Fq 'Boji Bot HTTPS document loaded' <<< "$events"; then
    loaded=1
    break
  fi
done
# Only the public, unauthenticated page is loaded for this smoke test.
xcrun simctl io "$device" screenshot "$output/startup.png"
if [[ "$loaded" != 1 ]]; then
  echo 'The app started, but no successful Boji Bot HTTPS page load was observed.' >&2
  exit 1
fi
echo 'The Boji Bot iPhone simulator app loaded its HTTPS entry page.'
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf '\n### iPhone simulator smoke test\n\nInstalled, launched, and loaded the public HTTPS entry page. No production account was used.\n' >> "$GITHUB_STEP_SUMMARY"
fi
