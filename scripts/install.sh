#!/bin/sh
# Mac version of install.ps1: tells Chrome where the helper is, and gives Claude Code the bookmarks skill.
# Undo with: sh scripts/install.sh --uninstall
set -e
[ "$(uname)" = Darwin ] || { echo 'This installer is for Macs. On Windows, use scripts\install.ps1.' >&2; exit 1; }
name=com.bookmark_manager.helper
repo=$(cd "$(dirname "$0")/.." && pwd)
manifest="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/$name.json"
link="$HOME/.claude/skills/bookmarks"
host="$repo/helper/host.sh"

if [ "$1" = --uninstall ]; then
  rm -f "$manifest" "$host"
  if [ -L "$link" ]; then rm "$link"; fi # removes the link, not the files
  echo 'Helper and skill removed.'
  exit
fi

node=$(command -v node) || { echo 'Node.js is missing. Install it from https://nodejs.org, then run this again.' >&2; exit 1; }
command -v claude >/dev/null || [ -x "$HOME/.local/bin/claude" ] || echo 'Warning: Claude Code was not found. Install it, then run this again.' >&2

# Chrome opened from the Dock does not get the terminal's PATH, so the helper keeps a copy of it.
quote() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
printf '#!/bin/sh\nexport PATH=%s\nexec %s %s\n' "$(quote "$PATH")" "$(quote "$node")" "$(quote "$repo/helper/host.js")" > "$host"
chmod +x "$host"
mkdir -p "$(dirname "$manifest")" "$(dirname "$link")"
"$node" -e 'const [file, name, path] = process.argv.slice(1);
require("fs").writeFileSync(file, JSON.stringify({ name, description: "Bookmark Manager helper", path, type: "stdio",
  allowed_origins: ["chrome-extension://lbpnfkhgfgpacjijdnmgfjjggihhohdl/"] }, null, 2));' "$manifest" "$name" "$host"
echo "Helper registered: $manifest"

if [ -e "$link" ] && [ ! -L "$link" ]; then
  echo "Warning: skill not installed, because $link already exists and is not ours." >&2
else
  rm -f "$link"
  ln -s "$repo/skills/bookmarks" "$link"
  echo "Skill installed: $link"
fi
