#!/bin/zsh
set -u
printf '\e]1;Aperture Stack\a'

# Ensure Homebrew, Docker, Node, pnpm, and user toolchains are on PATH when
# launched directly from Finder / Dock with a minimal non-login shell PATH.
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.volta/bin:$HOME/.local/bin:$PATH"

if [ -d "$HOME/.nvm/versions/node" ]; then
  NVM_LATEST=$(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -V | tail -n 1)
  [ -n "$NVM_LATEST" ] && export PATH="$NVM_LATEST:$PATH"
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

echo ""
echo "  Starting Aperture (Docker + Scraper + Ingestion + Frontend)..."
echo "  Workspace: $SCRIPT_DIR"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "  [error] Node.js was not found in PATH."
  echo "  Press Enter to close..."
  read -r
  exit 1
fi

node ./aperture --docker --open
EXIT_CODE=$?

if [ "$EXIT_CODE" -ne 0 ]; then
  echo ""
  echo "  Aperture exited with code $EXIT_CODE."
  echo "  Press Enter to close..."
  read -r
fi
exit "$EXIT_CODE"
