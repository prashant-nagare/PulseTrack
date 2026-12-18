#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export JAVA_HOME="${JAVA_HOME:-$HOME/.local/share/jdk-21}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/27.2.12479018}"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"

if [ ! -d "$ANDROID_HOME" ] || [ ! -d "$NDK_HOME" ]; then
  echo "Android SDK/NDK not found. Run ./scripts/setup-android-sdk.sh first."
  exit 1
fi

if [ ! -d "src-tauri/gen/android" ]; then
  echo "Initializing Tauri Android project..."
  cargo tauri android init --ci
fi

echo "Configuring Android Health Connect and shared PulseTrack icon..."
python3 scripts/configure-android-health-connect.py
cargo tauri icon src-tauri/icons/icon.png
BG_XML="src-tauri/gen/android/app/src/main/res/values/ic_launcher_background.xml"
if [ -f "$BG_XML" ]; then
  sed -i 's/#[0-9A-Fa-f]\{6,8\}/#14b8a6/g' "$BG_XML"
fi

echo "Building Android APK (aarch64)..."
cargo tauri android build --apk --target aarch64

echo "Generated Android APK(s):"
find src-tauri/gen/android/app/build/outputs/apk -type f -name "*.apk" -exec ls -lh {} +
