#!/usr/bin/env bash
# Run inside dbus-run-session. Unlocks a throwaway keyring and puts the Antigravity login (secret AGY_TOKEN, JSON) where agy looks: service "gemini", user "antigravity".
export PATH="$HOME/.local/bin:$PATH"
[ -n "$AGY_TOKEN" ] || { echo "agy: AGY_TOKEN secret missing"; exit 0; }
eval "$(printf 'ci' | gnome-keyring-daemon --unlock --components=secrets 2>/dev/null)" >/dev/null
eval "$(gnome-keyring-daemon --start --components=secrets 2>/dev/null)" >/dev/null
printf '%s' "$AGY_TOKEN" | secret-tool store --label='agy' service gemini username antigravity
echo "agy: login restored"
