#!/bin/bash
# Builds Lane48 and opens it. macOS gives an app its name and Dock icon only from a bundle, so the
# built binary is copied into a minimal Lane48.app beside it. `app.sh release` builds the optimized one.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"
export PATH="$HOME/.cargo/bin:$PATH"
profile=debug
if [ "${1:-}" = release ]; then profile=release; cargo build --release; else cargo build; fi
app="target/$profile/Lane48.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
sips -s format icns icons/icon.png --out "$app/Contents/Resources/icon.icns" >/dev/null
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>Lane48</string>
  <key>CFBundleIdentifier</key><string>dev.lane48.app</string>
  <key>CFBundleName</key><string>Lane48</string>
  <key>CFBundleDisplayName</key><string>Lane48</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
# Copied to a new file, then moved: replacing a signed binary in place makes macOS kill it.
cp "target/$profile/Lane48" "$app/Contents/MacOS/Lane48.new"
mv "$app/Contents/MacOS/Lane48.new" "$app/Contents/MacOS/Lane48"
# Signed with your own Apple Development or Developer ID certificate when this Mac has one: macOS
# refuses notifications to an unsigned app, and to an ad hoc signed one ("Notifications are not
# allowed for this application", S-8). Ad hoc signing is the fallback, without notifications.
identity=$(security find-identity -v -p codesigning 2>/dev/null | awk '/"(Apple Development|Developer ID Application)/ { print $2; exit }')
codesign --force --sign "${identity:--}" "$app" 2>/dev/null
[ -n "$identity" ] || echo "No signing certificate found: signed ad hoc, so macOS will not show Lane48's notifications."
# A running Lane48 keeps its old interface: quit it first so the new build is what opens.
if pgrep -f "$app/Contents/MacOS/Lane48" >/dev/null; then
  osascript -e 'quit app id "dev.lane48.app"' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -f "$app/Contents/MacOS/Lane48" >/dev/null || break; sleep 0.5; done
fi
# Opened from another agent's session, Lane48 would inherit that agent's identity and credentials
# (S-32): leave them out, so it starts as it does from the Dock. ui/engines/local/env.js matches.
unset_args=()
for v in $(compgen -e); do
  case "$v" in CLAUDE*|ANTHROPIC*|OPENAI*|CODEX*|OPENCODE*|*_TOKEN|*_API_KEY|*_SECRET) unset_args+=(-u "$v") ;; esac
done
env ${unset_args[@]+"${unset_args[@]}"} open ${LANE48_BACKGROUND:+-g} "$app"
