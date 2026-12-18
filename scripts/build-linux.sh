#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "Applying shared PulseTrack icon and building native Linux packages..."
cargo tauri icon src-tauri/icons/icon.png
cargo tauri build

echo "Generated Linux installers:"
find src-tauri/target/release/bundle -maxdepth 3 -type f \( -name "*.AppImage" -o -name "*.rpm" -o -name "*.deb" \) -exec ls -lh {} +
