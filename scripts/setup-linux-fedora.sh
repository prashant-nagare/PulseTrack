#!/usr/bin/env bash
set -euo pipefail

echo "Installing Fedora build prerequisites for Tauri v2 (WebKitGTK, GTK3, OpenSSL)..."
sudo dnf install -y \
  webkit2gtk4.1-devel \
  gtk3-devel \
  librsvg2-devel \
  openssl-devel \
  patchelf \
  libappindicator-gtk3-devel

if ! command -v cargo-tauri >/dev/null 2>&1; then
  echo "Installing Tauri CLI v2..."
  cargo install tauri-cli --version "^2" --locked
fi

echo "Fedora Linux Tauri setup complete! Next run: ./scripts/build-linux.sh"
