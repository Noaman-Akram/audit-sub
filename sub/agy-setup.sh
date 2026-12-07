#!/usr/bin/env bash
# Install the Antigravity CLI and a Secret Service keyring (agy keeps its Google login in the system keyring). Quiet on purpose: public logs.
set -e
sudo apt-get update -qq >/dev/null 2>&1; sudo apt-get install -y -qq gnome-keyring libsecret-tools dbus-x11 >/dev/null 2>&1
curl -fsSL https://antigravity.google/cli/install.sh | bash >/dev/null 2>&1
echo "$HOME/.local/bin" >> "${GITHUB_PATH:-/dev/null}"
echo "agy installed"
