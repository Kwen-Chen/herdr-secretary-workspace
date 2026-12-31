# Secretary Workspace

A multi-machine Herdr workspace with a persistent right-side Secretary Agent drawer, a native Markdown chat UI backed by a live background CLI agent, a minimalist workflow dashboard, and conflict-free `#` agent mentions across local and remote machines.

![Secretary Workspace](preview.png)

This file is the brief: enough to build Secretary Workspace from an empty folder. The files next to it are one build of it. If they don't work on your Herdr, or you want it different, build it again from here.

## What you see

A full-window, borderless dark/light-theme-aware layout (`titlebar: "none"`, `traffic_lights: [12, 16]`, background `chrome`) arranged left to right into three regions:

1. **Left sidebar** (`268px`, folds to a `44px` rail or hides via Settings → Look):
   - **Top** (`46px`): sidebar toggle button (and search button on non-macOS).
   - **Spaces** (weight `2`, min `90px`): spaces grouped by machine (`Local` + each connected SSH remote) with color-coded machine accents.
   - **Agents** (weight `3`, min `90px`): machine filter pill bar (`All`, `Local`, remotes) above agents grouped by machine (default), priority, or space. Sub-agents appear indented under their parent with tree lines (`├`, `└`, `│`). Hovering any agent row reveals `#` (insert agent reference into the focused input), Pin, and Archive (close/kill) buttons.
   - **Footer** (`32px`): active machine switcher popup and Settings button.

2. **Center work sheet** (flexible width, rounded `11px` corners against `chrome`, `8px` right/bottom margins):
   - **Tab bar** (`46px`): active space tabs with live agent icons and status indicators (spinner for `working`, clock icon for `scheduled` cron/timer wait, colored dots for `done`/`blocked`), plus `+` new-tab menu on the left and `Files`, `Changes`, and `秘书` (Secretary) panel toggles on the right.
   - **Active tab panes**: each pane has a `32px` header (`sec-sheet-pane`) showing the program icon, pane/agent name, a clickable monospace terminal ID badge (click copies the ID), current folder/git branch, a `# 引用` mention trigger button, status mark, and hover split/zoom/close controls.

3. **Right drawer** (`440px` default, resizable `280–900px`, hidden until toggled; `Files`, `Changes`, and `secretary` in `panel-body` stack):
   - **Secretary control bar** (`36px`, `secretary-bar`): live secretary status mark, `秘书` label, a `看屏` pill showing whichever left-side space/tab is currently focused, `看板` (opens the workflow dashboard), `终端`/`对话` (switches between native Markdown chat and raw CLI terminal), `#` (inserts the current left-side agent reference into the secretary composer), and `×` close button.
   - **Mini task strip** (`26px` collapsed, auto-sized up to `148px` expanded, `secretary-board` with `props.mini = true`): quiet single-line summary of active managed workflows (`进行中 N`) that expands into clickable single-line task rows jumping directly to each bound agent.
   - **Secretary body** (flexible height `stack`, `secretary-body`):
     - **`secretary-chat` (default)**: native GPUI chat feed rendering user bubbles on the right, collapsed agent `<hc>` reports, collapsed `执行了 N 步操作` tool summaries, selectable Markdown assistant replies (`TextView.markdown`), clickable jump pills (`↗ name addr`) for mentioned live agents, a permission-alert banner when the secretary is `blocked`, and a bottom auto-growing `Textarea` composer (`Enter` sends, `Shift+Enter` inserts newline, `# 引用` opens the mention picker, plus live background monitor pill).
     - **`secretary-term`**: the live underlying terminal block (`secretary`) when toggled to raw CLI view.

4. **Overlays**:
   - **Agent Mention Picker (`agent-mention`, `480×400` dialog)**: opens on `#` inside an agent terminal (English or Chinese IME) or `Cmd+Shift+A` anywhere. Shows machine tabs defaulting to the focused terminal's machine (`Tab` cycles machines), search filter, single-line agent rows with live status and ID, and a live bottom preview of the inserted `[hc-agent: <addr> (<space> / <name>)]` reference.
   - **Minimalist Secretary Board (`secretary-board`, `740×520` dialog, `Cmd+Shift+O`)**: single-column view with three tabs — `进行中` (active workflows with live fused step rows, one-click artifact path copy, jump, and mark-done), `已完成` (delivery history with result summary and restore), and `未托管` (unmanaged live agents with one-click `+ 托管` handoff to the secretary).

## How it behaves

| Status | Sidebar & Tabs | Mention Picker & Board |
| --- | --- | --- |
| `working` | Spinning ring (`t.working`) | Spinning ring; distinguishes active turn from background `hc wait` / timer |
| `scheduled` | Blue clock icon (`t.ansi4`) detected from idle prompt + active cron/timer lines | Blue clock icon (`定时`) |
| `blocked` | Red/amber `Needs you` pill (`t.blocked`) | Solid `t.blocked` dot; in `secretary-chat`, shows a `切到终端处理` banner above the composer |
| `done` | Green dot (`t.done`) | Green dot (`待核验` on active workflow steps) |
| `idle` | Hollow ring (`t.idle` / `t.dim`) | Hollow ring |

- **Machine-aware `#` agent mentions**:
  - Typing `#` (or full-width `＃` under Chinese IME) inside an agent terminal opens `agent-mention` without colliding with `@file` completion. In plain shells (`bash`, `vim`, `nvitop`), `#` passes straight through.
  - Pressing `Space` or `#` while the search box is empty passes through literal `# ` / `#`.
  - Address resolution is context-aware: local → remote keeps `machine/tN`, same remote machine strips the prefix to `tN`, and cross-remote flags `cross-machine` so agents never message the wrong local terminal.
  - `Enter` inserts `[hc-agent: <addr> (<space> / <name>)]`, `Shift+Enter` inserts the bare ID, `Cmd+Enter` copies the ID.
- **Hover-only sidebar actions**: hovering an agent row in `sec-sheet-side` reveals `#` (direct mention insertion into the focused terminal), Pin, and Archive (`tab.close` / `pane.close` / `terminal.kill`, immediate for idle/done/scheduled and inline 3-second confirmation for `working`/`blocked`).
- **Persistent cross-space Secretary**: opening `秘书` (`Cmd+Shift+S` or top-right button) keeps the drawer open as you switch spaces on the left; `sec-sheet-tabs` continuously writes the focused left-side terminal metadata (excluding the secretary itself) to `~/.local/state/herdr-secretary/context.json` and `shared("secretary.leftContext")`.
- **Native Chat synced with live CLI**: `secretary-chat` runs `~/.local/bin/sec-chat-feed` and watches both `~/.gemini/antigravity-cli/presence` (tracking the exact active conversation lock held by the secretary PID across `/clear`, `/new`, and `/resume`) and the active conversation's `logs/` folder. Plain `Enter` sends via `hc send`, `Shift+Enter` inserts `\n`, and `/clear` or `clear` clears the chat view immediately without leaving a stuck optimistic bubble.

## Built from

- **Layout**: `layouts/secretary-workspace.json` — root `row` (`sidebar` 268px + `work` flex); `work` contains `tabs` (`sec-sheet-tabs`), `sheet` (`main` active tab with `sec-sheet-pane` headers + `panel` 440px stack `panel-body`: `files`, `changes`, `secretary`). The `secretary` column stacks `secretary-head` (`secretary-bar` 36px), `secretary-mini` (`secretary-board` `props.mini: true`, 26px), and `secretary-body` (`stack`: `secretary-chat` + `secretary-term` `{ terminal: "secretary" }`).
- **Custom mods** (`mods/`):
  - `sec-sheet-side` (`part: "top" | "spaces" | "agents" | "foot"`, plus `menu` popups)
  - `sec-sheet-tabs` (tab bar, `#` key & Chinese IME watcher via `terminalRows`, paste bridge via `shared("agent.pendingPaste")`, left-focus tracker writing `context.json`)
  - `sec-sheet-pane` (pane header with click-to-copy ID pill and `# 引用` button)
  - `agent-mention` (machine-tabbed mention dialog; palette entry)
  - `secretary-bar` (secretary top bar, auto-start via `hc run --bg --keep --no-parent --outlive-parent --name secretary`, `layout.set` terminal rebinding, chat/terminal stack toggle)
  - `secretary-board` (full board dialog + `props.mini` collapsible strip; watches `~/.local/state/herdr-secretary` via `watchFolder`, runs `~/.local/bin/sec-board`)
  - `secretary-chat` (focusable native GPUI chat view using `TextView.markdown`, `TextareaState`, `cx.bind_keys` on `SecretaryComposer && Input`, watches `presence/` and `logs/`, runs `~/.local/bin/sec-chat-feed` and `hc send`/`hc interrupt`)
- **Shipped mods used**: `files`, `changes`, `menu`, `new-menu`, `worktree`, `pane`, `workspace-chrome`, `tabs`, `picker`, `confirm`, `toast`.
- **Companion scripts & templates**:
  - `bin/sec-board` — atomic Python 3 CLI writing `~/.local/state/herdr-secretary/board.json`
  - `bin/sec-chat-feed` — read-only Python 3 parser reading the active Antigravity CLI (`agy`) conversation locked by the secretary process
  - `templates/secretary.md` (`~/.config/herdr-core/templates/secretary.md`) and `templates/AGENTS.md` (`~/.local/state/herdr-secretary/AGENTS.md`)
  - `hotkey/herdr-hotkey.swift` (optional macOS Carbon `RegisterEventHotKey` toggle daemon for `⌃⌥H`)
- **Keys** (`keys.json` additions): `cmd-shift-a` (`mod.open:agent-mention`), `cmd-shift-s` (`sec-sheet-tabs.secretary`), `cmd-shift-o` (`mod.open:secretary-board`); terminal section `#`, `shift-3`, `＃` (`sec-sheet-tabs.hash`).

## Watch out

- **Secretary chat backend assumption**: `secretary-chat` and `bin/sec-chat-feed` read Antigravity CLI (`agy`) transcripts under `~/.gemini/antigravity-cli/` and resolve the active conversation via `lsof` on macOS. If you run Claude Code or Codex as your secretary instead, switch `secretary-body` to Terminal view (`终端`) or adapt `bin/sec-chat-feed` to your CLI's transcript format.
- **First-run workspace trust**: after clicking `启动秘书` for the first time, toggle to `终端` once (or click the amber `切到终端处理` banner) and press `Enter` to trust `~/.local/state/herdr-secretary`.
- **Chinese IME `#` detection**: macOS CJK IMEs can bypass `keys.json` via `NSTextInputClient`. `sec-sheet-tabs` detects freshly inserted `#`/`＃` on the prompt row via `terminalRows` and backspaces it before pasting the chosen agent reference.
- **Keymap override for `Enter` vs `Shift+Enter`**: `secretary-chat` uses `cx.bind_keys` on `SecretaryComposer && Input` so plain `Enter` sends and `Shift+Enter` inserts `\n`.
- **No personal data bundled**: `board.json`, `ledger.md`, `memory.md`, and `context.json` are initialized empty on install and stay local in `~/.local/state/herdr-secretary/`.

## Done when

- `herdr-app check` passes with exit code 0 on all 7 mods (`sec-sheet-side`, `sec-sheet-tabs`, `sec-sheet-pane`, `agent-mention`, `secretary-bar`, `secretary-board`, `secretary-chat`).
- `herdr-app status` reports `"layout": "secretary-workspace"` and `"errors": []`.
- Pressing `#` (or `Cmd+Shift+A`) in an agent terminal opens `agent-mention` defaulted to the current machine and inserts `[hc-agent: ...]` on `Enter`; pressing `#` in a plain shell passes `#` through unchanged.
- Pressing `Cmd+Shift+S` toggles the right-side Secretary drawer across space switches, `Enter` sends in `secretary-chat`, `Shift+Enter` inserts a newline, `/clear` immediately clears the chat feed, and `Cmd+Shift+O` opens `secretary-board` reflecting live agent statuses.
