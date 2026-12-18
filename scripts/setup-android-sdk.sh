#!/usr/bin/env bash
set -euo pipefail

ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
CMDLINE_URL="https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
NDK_VERSION="27.2.12479018"

mkdir -p "$ANDROID_HOME/cmdline-tools"

if [ ! -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "Downloading Android Command Line Tools into $ANDROID_HOME..."
  TMP_ZIP="$(mktemp --suffix=.zip)"
  curl -fsSL "$CMDLINE_URL" -o "$TMP_ZIP"
  TMP_DIR="$(mktemp -d)"
  unzip -q "$TMP_ZIP" -d "$TMP_DIR"
  rm -rf "$ANDROID_HOME/cmdline-tools/latest"
  mv "$TMP_DIR/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
  rm -rf "$TMP_ZIP" "$TMP_DIR"
fi

export ANDROID_HOME
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"

echo "Accepting Android SDK licenses and installing Platform 35 + NDK $NDK_VERSION..."
yes | sdkmanager --licenses >/dev/null || true
sdkmanager "platform-tools" "platforms;android-36" "build-tools;35.0.0" "ndk;$NDK_VERSION"

echo "Adding Rust Android cross-compilation targets..."
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android

if ! command -v cargo-tauri >/dev/null 2>&1; then
  echo "Installing Tauri CLI v2..."
  cargo install tauri-cli --version "^2" --locked
fi

echo "Android SDK/NDK setup complete! Next run: ./scripts/build-android.sh"
