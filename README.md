# Secretary Workspace for Herdr

A multi-machine workspace layout and mod suite for [Herdr](https://herdr.dev) that adds:

- **Persistent Right-Side Secretary Agent (`Cmd+Shift+S`)**: Always docked across spaces and machines, automatically tracks whichever left-side terminal you're looking at (`context.json`), and stays alive via `herdr-core` (`--keep`) so background `hc wait` monitors and workflows never stop.
- **Native GPUI Markdown Chat UI (`对话` ⇄ `终端`)**: Talk to your persistent CLI Secretary in a clean native Markdown chat interface (collapsible tool steps, clickable agent jump chips, `Enter` to send, `Shift+Enter` for newline, instant `/clear` sync) while keeping 1-click access to the raw CLI terminal.
- **Minimalist Workflow Board (`Cmd+Shift+O`)**: Collapsible mini task bar inside the Secretary drawer + clean single-column dashboard (`进行中` / `已完成` / `未托管`) fusing `board.json` metadata with live Herdr agent statuses (`working`, `scheduled`, `blocked`, `done`, `idle`).
- **Conflict-Free `#` Agent Mentions (`#` / `Cmd+Shift+A`)**: Press `#` (works in both English and Chinese IME!) inside any agent terminal to search and insert a machine-aware `[hc-agent: <addr> (<space> / <name>)]` reference without colliding with `@file` completion. Passes `#` straight through in plain shells.
- **Multi-Machine Sidebar & Hover Actions**: Machine-grouped Spaces & Agents with scheduled cron/timer detection, pane header click-to-copy ID badges, and hover-only `#` mention, Pin, and Archive buttons.
- **Optional macOS Global Toggle Hotkey (`⌃⌥H`)**: Zero-permission native Carbon hotkey daemon to summon/hide Herdr from anywhere.

![Secretary Workspace](preview.png)

---

## Quick Install

### Option 1: Let your Herdr Agent install it (recommended)
Paste this repository URL into any agent running inside Herdr and ask it to install the layout from `RECIPE.md`.

### Option 2: One-command install script
```bash
git clone https://github.com/Kwen-Chen/herdr-secretary-workspace.git
cd herdr-secretary-workspace
bash install.sh
```

To also compile and enable the optional macOS global **`Control + Option + H`** (`⌃⌥H`) toggle hotkey:
```bash
bash install.sh --with-hotkey
```

> `install.sh` never overwrites your existing `keys.json` (it backs it up and merges only the 6 new shortcuts) and never touches existing files in `~/.local/state/herdr-secretary/`.

---

## Shortcuts

| Shortcut | Action |
| --- | --- |
| `#` (in agent terminal) / `Cmd+Shift+A` | Open machine-tabbed Agent Mention picker (`Enter`: full ref, `Shift+Enter`: ID only, `Tab`: switch machine) |
| `Cmd+Shift+S` | Toggle right-side Secretary drawer (stays open across spaces) |
| `Cmd+Shift+O` | Open minimalist Secretary Workflow Board |
| `Enter` / `Shift+Enter` (in Secretary Chat) | Send message / Insert newline |
| `⌃⌥H` (optional `--with-hotkey`, macOS) | Globally summon or hide Herdr from any app |

---

## First-Time Secretary Activation

1. Press `Cmd+Shift+S` (or click **`秘书`** in the top-right bar) to open the right drawer.
2. Click **`启动秘书`** in the Secretary header bar to spawn your persistent local `secretary` agent.
3. Click **`终端`** once (or click the amber permission banner) and press `Enter` to trust `~/.local/state/herdr-secretary`, then switch back to **`对话`**.

---

## Requirements & Notes

- [Herdr](https://herdr.dev) (`herdr-app` + `herdr-core` / `hc`)
- Python 3 (for `sec-board` and `sec-chat-feed`)
- Native chat transcript parsing (`bin/sec-chat-feed`) targets **Antigravity CLI (`agy`)** on macOS. If you run Claude Code or Codex as your secretary, use the built-in **`终端`** view toggle or adapt `bin/sec-chat-feed`.

## License

MIT
