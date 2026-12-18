#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "Building health-core for wasm32-unknown-unknown (release)..."
cargo build -p health-core --target wasm32-unknown-unknown --release

mkdir -p netlify/functions/wasm
cp target/wasm32-unknown-unknown/release/health_core.wasm netlify/functions/wasm/health_core.wasm

ls -lh netlify/functions/wasm/health_core.wasm
echo "WASM bundle ready at netlify/functions/wasm/health_core.wasm"
