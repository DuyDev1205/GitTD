#!/usr/bin/env bash
set -euo pipefail

# Build Git TD Universal macOS .dmg (Apple Silicon aarch64 + Intel x86_64) via Tauri v2
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${GITTD_VERSION:-v0.5.19}"
DIST_DIR="${ROOT_DIR}/dist/releases"

echo "==> Building Web frontend"
(
  cd "${ROOT_DIR}/web"
  npm ci
  npm run build
)

echo "==> Ensuring macOS Rust targets are installed"
rustup target add aarch64-apple-darwin x86_64-apple-darwin

echo "==> Running workspace tests"
(
  cd "${ROOT_DIR}"
  cargo test --workspace
)

echo "==> Building Tauri v2 Universal macOS app & DMG"
(
  cd "${ROOT_DIR}"
  if ! command -v cargo-tauri >/dev/null 2>&1; then
    cargo install tauri-cli --version "^2"
  fi
  cargo tauri build --target universal-apple-darwin --bundles dmg,app
)

mkdir -p "${DIST_DIR}"
DMG_SRC="$(find "${ROOT_DIR}/src-tauri/target" "${ROOT_DIR}/target" -path '*/universal-apple-darwin/release/bundle/dmg/*.dmg' 2>/dev/null | head -n 1 || true)"
if [[ -n "${DMG_SRC}" && -f "${DMG_SRC}" ]]; then
  cp -f "${DMG_SRC}" "${DIST_DIR}/Git-TD-${VERSION}-macos-universal.dmg"
  (
    cd "${DIST_DIR}"
    shasum -a 256 "Git-TD-${VERSION}-macos-universal.dmg" > "SHA256SUMS-macos.txt"
  )
  echo "==> Created ${DIST_DIR}/Git-TD-${VERSION}-macos-universal.dmg"
else
  echo "ERROR: Universal DMG not found under target/universal-apple-darwin/release/bundle/dmg" >&2
  exit 1
fi
