#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
CORE_HOME="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core"
SEC_DIR="$HOME/.local/state/herdr-secretary"
BIN_DIR="$HOME/.local/bin"
WITH_HOTKEY=0

for arg in "$@"; do
  case "$arg" in
    --with-hotkey) WITH_HOTKEY=1 ;;
    -h|--help)
      echo "Usage: bash install.sh [--with-hotkey]"
      echo "  --with-hotkey  (macOS) Compile and register LaunchAgent for Ctrl+Opt+H global Herdr toggle"
      exit 0
      ;;
  esac
done

echo "==> Installing Herdr Secretary Workspace"
mkdir -p "$APP_HOME/layouts" "$APP_HOME/mods" "$CORE_HOME/templates" "$SEC_DIR" "$BIN_DIR"

# 1. Install layout and mods
cp "$ROOT/layouts/secretary-workspace.json" "$APP_HOME/layouts/secretary-workspace.json"
for mod_dir in "$ROOT/mods"/*; do
  mod_name="$(basename "$mod_dir")"
  rm -rf "$APP_HOME/mods/$mod_name"
  cp -R "$mod_dir" "$APP_HOME/mods/$mod_name"
done
echo "  ✓ Installed layout and 7 mods into $APP_HOME"

# 2. Install companion CLIs
cp "$ROOT/bin/sec-board" "$BIN_DIR/sec-board"
cp "$ROOT/bin/sec-chat-feed" "$BIN_DIR/sec-chat-feed"
chmod +x "$BIN_DIR/sec-board" "$BIN_DIR/sec-chat-feed"
echo "  ✓ Installed sec-board and sec-chat-feed into $BIN_DIR"

# 3. Install hc template & initialize secretary workspace without overwriting user files
cp "$ROOT/templates/secretary.md" "$CORE_HOME/templates/secretary.md"
if [ ! -f "$SEC_DIR/AGENTS.md" ]; then
  cp "$ROOT/templates/AGENTS.md" "$SEC_DIR/AGENTS.md"
fi
if [ ! -f "$SEC_DIR/board.json" ]; then
  cat > "$SEC_DIR/board.json" <<'EOF'
{
  "version": 1,
  "updated_at": null,
  "workflows": [],
  "events": []
}
EOF
fi
if [ ! -f "$SEC_DIR/ledger.md" ]; then
  printf '# Herdr Secretary Work Ledger\n\n' > "$SEC_DIR/ledger.md"
fi
if [ ! -f "$SEC_DIR/context.json" ]; then
  printf '{"active": null, "recent": [], "updated_at": null}\n' > "$SEC_DIR/context.json"
fi
echo "  ✓ Initialized $SEC_DIR and template $CORE_HOME/templates/secretary.md"

# 4. Safely merge keys.json (backup first, never clobber unrelated user bindings)
KEYS_FILE="$APP_HOME/keys.json"
PATCH_FILE="$ROOT/keys.json"
python3 - "$KEYS_FILE" "$PATCH_FILE" <<'PY'
import json, pathlib, shutil, sys, time

keys_path = pathlib.Path(sys.argv[1])
patch_path = pathlib.Path(sys.argv[2])
patch = json.loads(patch_path.read_text(encoding="utf-8"))

if keys_path.exists():
    backup = keys_path.with_name(f"keys.json.bak-{int(time.time())}")
    shutil.copy2(keys_path, backup)
    data = json.loads(keys_path.read_text(encoding="utf-8"))
else:
    data = {}

for section, bindings in patch.items():
    sec = data.setdefault(section, {})
    for k, v in bindings.items():
        sec[k] = v

keys_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PY
echo "  ✓ Merged shortcuts into $KEYS_FILE"

# 5. Optional macOS global Ctrl+Opt+H hotkey
if [ "$WITH_HOTKEY" -eq 1 ] && [ "$(uname -s)" = "Darwin" ]; then
  if command -v swiftc >/dev/null 2>&1; then
    HOTKEY_DIR="$HOME/.local/share/herdr-hotkey"
    HOTKEY_LOG_DIR="$HOME/.local/state/herdr-hotkey"
    PLIST="$HOME/Library/LaunchAgents/com.local.herdr-hotkey.plist"
    mkdir -p "$HOTKEY_DIR" "$HOTKEY_LOG_DIR" "$HOME/Library/LaunchAgents"
    cp "$ROOT/hotkey/herdr-hotkey.swift" "$HOTKEY_DIR/herdr-hotkey.swift"
    swiftc -O -framework Cocoa -framework Carbon "$HOTKEY_DIR/herdr-hotkey.swift" -o "$BIN_DIR/herdr-hotkey"
    cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.local.herdr-hotkey</string>
    <key>ProgramArguments</key>
    <array>
        <string>$BIN_DIR/herdr-hotkey</string>
        <string>--key</string>
        <string>ctrl+opt+h</string>
        <string>--toggle</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>StandardOutPath</key>
    <string>$HOTKEY_LOG_DIR/hotkey.log</string>
    <key>StandardErrorPath</key>
    <string>$HOTKEY_LOG_DIR/hotkey.log</string>
</dict>
</plist>
EOF
    UID_NUM="$(id -u)"
    launchctl bootout "gui/$UID_NUM/com.local.herdr-hotkey" 2>/dev/null || true
    launchctl bootstrap "gui/$UID_NUM" "$PLIST"
    echo "  ✓ Enabled macOS global toggle hotkey (Ctrl+Opt+H)"
  else
    echo "  ! Skipped hotkey: swiftc not found (install Xcode Command Line Tools to compile)"
  fi
fi

# 6. Validate mods and switch layout if herdr-app is available
if command -v herdr-app >/dev/null 2>&1; then
  for mod_dir in "$ROOT/mods"/*; do
    mod_name="$(basename "$mod_dir")"
    herdr-app check "$APP_HOME/mods/$mod_name"
  done
  herdr-app do layout.switch '{"name":"secretary-workspace"}' >/dev/null 2>&1 || true
  echo "  ✓ All mods passed herdr-app check"
fi

echo ""
echo "Done! Press Cmd+Shift+S in Herdr to open the Secretary drawer, then click '启动秘书'."
