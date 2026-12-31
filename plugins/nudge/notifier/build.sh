#!/bin/sh
# Builds "Pi Nudge", the small app that shows the notifications, into ~/Applications. Needs Xcode's swiftc.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
app="$HOME/Applications/Pi Nudge.app"
new=$(mktemp -d)/"Pi Nudge.app"
mkdir -p "$new/Contents/MacOS" "$new/Contents/Resources" "$HOME/Applications"
swiftc -O -swift-version 5 "$here/Nudge.swift" -o "$new/Contents/MacOS/Nudge"
icon="/Applications/Pi Roam.app/Contents/Resources/AppIcon.icns"
[ ! -f "$icon" ] || cp "$icon" "$new/Contents/Resources/AppIcon.icns"
cat > "$new/Contents/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.danielmallory.pi-nudge</string>
<key>CFBundleName</key><string>Pi Nudge</string>
<key>CFBundleDisplayName</key><string>Pi Nudge</string>
<key>CFBundleExecutable</key><string>Nudge</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
P
codesign --force --sign - "$new"
rm -rf "$app"
mv "$new" "$app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
echo "Built $app"
