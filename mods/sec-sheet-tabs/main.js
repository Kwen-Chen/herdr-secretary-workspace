import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, focused, home, nextCommand, readTextFile, spaces, panes, terminals, terminalRows, writeTextFile, checking, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";


// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

function rowText(row) {
  return (row?.cells ?? []).map(c => c.text).join("").replace(/\s+$/, "");
}

function extractPromptBody(term) {
  const probe = terminalRows(term, 0, 1);
  if (!probe || probe.total <= 0) return null;
  const count = Math.min(14, probe.total);
  const start = Math.max(0, probe.total - count);
  const snap = terminalRows(term, start, count);
  if (!snap?.rows?.length) return null;
  const lines = snap.rows.map(rowText);
  let promptIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^[>›❯](?:\s|$)/.test(lines[i])) {
      promptIdx = i;
      break;
    }
  }
  if (promptIdx < 0) return null;
  const isRule = l => /^[─━═-]{8,}$/.test(l);
  const isFooter = l => /^(?:esc to cancel|\? for shortcuts|← for agents|ctrl\+)/i.test(l) || /\bfor shortcuts\b/i.test(l);
  let bottomRuleIdx = -1;
  for (let i = promptIdx + 1; i < lines.length; i++) {
    if (isRule(lines[i])) { bottomRuleIdx = i; break; }
  }
  const bodyLines = [lines[promptIdx].replace(/^[>›❯]\s?/, "")];
  if (bottomRuleIdx > promptIdx) {
    for (let i = promptIdx + 1; i < bottomRuleIdx; i++) {
      bodyLines.push(lines[i].replace(/^  /, ""));
    }
  } else {
    for (let i = promptIdx + 1; i < lines.length; i++) {
      const l = lines[i];
      if (!l || isRule(l) || isFooter(l)) break;
      if (snap.rows[i - 1]?.wrapped || /^  \S/.test(l)) {
        bodyLines.push(l.replace(/^  /, ""));
      } else {
        break;
      }
    }
  }
  return bodyLines.join("\n").replace(/\s+$/, "");
}

function findInsertedHash(prev, curr) {
  if (typeof prev !== "string" || typeof curr !== "string") return null;
  // Placeholder -> `#` / `＃` (e.g., Codex "Ask Codex to do anything" -> "#")
  if ((curr === "#" || curr === "＃") && prev !== curr && !prev.startsWith("#") && !prev.startsWith("＃")) {
    if (prev === "" || /^(?:Ask Codex|Type your message|Send a message|Message |Try ")/i.test(prev)) {
      return curr;
    }
  }
  // Exact single `#` / `＃` inserted anywhere in the prompt
  if (curr.length === prev.length + 1) {
    let i = 0;
    while (i < prev.length && prev[i] === curr[i]) i++;
    const ch = curr[i];
    if ((ch === "#" || ch === "＃") && curr.slice(i + 1) === prev.slice(i)) {
      return ch;
    }
  }
  // Chinese IME commit + immediate `#` / `＃` within the same poll tick
  const diff = curr.length - prev.length;
  if (diff > 0 && diff <= 16 && curr.startsWith(prev)) {
    const last = curr[curr.length - 1];
    const prevLast = prev[prev.length - 1];
    if ((last === "#" || last === "＃") && prevLast !== "#" && prevLast !== "＃") {
      return last;
    }
  }
  return null;
}

function findSecretaryTerminal() {
  const all = terminals().filter(t => t.state === "live");
  return (
    all.find(t => t.labels?.["herdr.role"] === "secretary")
    ?? all.find(t => t.name === "secretary")
    ?? null
  );
}

function isSecretaryTerminal(address) {
  if (!address) return false;
  const term = terminals().find(t => t.address === address);
  return Boolean(term && (term.labels?.["herdr.role"] === "secretary" || term.name === "secretary"));
}

export default class Tabs extends View {
  init(_props, cx) {
    // Opened as the popup listing tabs scrolled out of view.
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
    this.lastPasteSeq = shared("agent.pendingPaste")?.seq ?? 0;
    this.imePrev = null;
    this.suppressHashUntil = 0;
    this.leftCtxSig = null;
    this.recentLeft = [];
    this.writingCtx = false;
    this.pendingCtxPayload = null;

    if (!checking()) {
      cx.spawn(async cx => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "hash") this.handleHashKey(cx);
          else if (cmd === "mention") this.openMention(false);
          else if (cmd === "secretary") this.toggleSecretary(cx);
        }
      });
      // Detect `#` / `＃` typed via Chinese IME (macOS NSTextInputClient bypasses keys.json).
      cx.timer.every(50, cx => this.watchImeHash(cx));
    }
  }

  toggleSecretary(cx) {
    const root = layout();
    const panel = findNode(root, "panel");
    const body = findNode(root, "panel-body");
    const on = shownPanel(panel, body) === "secretary";
    if (on) {
      setShared("secretary.open", false);
      this.showPanel(null, cx);
      const left = shared("secretary.leftContext");
      if (left?.pane) cx.timer.after(30, () => run("pane.focus", { pane: left.pane }));
    } else {
      setShared("secretary.open", true);
      this.showPanel("secretary", cx);
      const secBody = findNode(root, "secretary-body");
      if (secBody?.active === "secretary-term") {
        const sec = findSecretaryTerminal();
        if (sec) cx.timer.after(45, () => run("pane.focus", { terminal: sec.address }));
      } else {
        cx.timer.after(45, () => setShared("secretary.focusComposer", Date.now()));
      }
    }
  }

  trackLeftContext(allPanes, cx) {
    if (checking()) return;
    const f = focused();
    const term = f?.shown ?? f?.terminal ?? null;
    if (!term || isSecretaryTerminal(term)) return;
    const paneInfo = f?.pane
      ? allPanes.find(p => p.pane === f.pane)
      : allPanes.find(p => p.terminal === term);
    const spaceInfo = spaces().find(s => s.id === (f?.space ?? "")) ?? spaces().find(s => s.active);
    const tabInfo = spaceInfo?.tabs?.find(tb => tb.id === (f?.tab ?? paneInfo?.tab ?? "")) ?? spaceInfo?.tabs?.find(tb => tb.active);
    const termInfo = terminals().find(t => t.address === term);
    const tabLabel = tabInfo ? label(tabInfo, paneInfo) : (paneInfo?.name || termInfo?.name || term);
    const machine = term.includes("/") ? term.split("/")[0] : null;
    const active = {
      terminal: term,
      machine: machine ?? "Local",
      space: spaceInfo?.id ?? null,
      space_name: spaceInfo?.name ?? null,
      tab: tabInfo?.id ?? null,
      tab_name: tabLabel,
      pane: f?.pane ?? paneInfo?.pane ?? null,
      cwd: f?.cwd ?? paneInfo?.cwd ?? termInfo?.cwd ?? null,
      branch: paneInfo?.branch ?? null,
      program: paneInfo?.program?.name ?? termInfo?.program?.name ?? null,
      status: paneInfo?.status ?? termInfo?.status ?? null,
    };
    const sig = JSON.stringify([active.terminal, active.space_name, active.tab_name, active.cwd, active.branch, active.status]);
    if (sig === this.leftCtxSig) return;
    this.leftCtxSig = sig;
    this.recentLeft = [active, ...this.recentLeft.filter(r => r.terminal !== active.terminal)].slice(0, 5);
    const filePayload = JSON.stringify({
      active,
      recent: this.recentLeft,
      updated_at: new Date().toISOString(),
    }, null, 2) + "\n";

    cx.timer.after(15, cx => {
      setShared("secretary.leftContext", active);
      this.queueContextWrite(filePayload, cx);
    });
  }

  queueContextWrite(payload, cx) {
    this.pendingCtxPayload = payload;
    if (this.writingCtx) return;
    this.writingCtx = true;
    cx.spawn(async () => {
      const path = `${home()}/.local/state/herdr-secretary/context.json`;
      try {
        while (this.pendingCtxPayload !== null) {
          const next = this.pendingCtxPayload;
          this.pendingCtxPayload = null;
          try {
            const prev = await readTextFile(path);
            if (prev !== next) await writeTextFile(path, next, prev);
          } catch {}
        }
      } finally {
        this.writingCtx = false;
      }
    });
  }

  isAgentTerminal(address) {
    if (!address) return false;
    if (agents().some(a => a.address === address)) return true;
    return Boolean(terminals().find(t => t.address === address)?.program?.agent);
  }

  openMention(viaHash, extra = {}) {
    const f = focused();
    const term = f?.shown ?? f?.terminal ?? null;
    this.suppressHashUntil = Date.now() + 800;
    openOverlay({
      mod: "agent-mention",
      kind: "dialog",
      width: 480,
      height: 400,
      props: {
        sourcePane: f?.pane ?? null,
        sourceTerminal: term,
        viaHash: Boolean(viaHash),
        ...extra,
      },
    });
  }

  handleHashKey(cx) {
    const f = focused();
    const term = f?.shown ?? f?.terminal ?? null;
    if (this.isAgentTerminal(term)) {
      this.openMention(true, { typedHashInTerminal: false });
      return;
    }
    // Non-agent terminals (bash, vim, nvitop, etc.): pass literal `#` through without opening the popup.
    if (term) {
      this.deliverPaste({ text: "#", pane: f?.pane ?? null, terminal: term, immediate: true }, cx);
    }
  }

  watchImeHash() {
    if (!window()?.visible) return;
    const f = focused();
    const term = f?.shown ?? f?.terminal ?? null;
    if (!term || !this.isAgentTerminal(term)) {
      this.imePrev = null;
      return;
    }
    const body = extractPromptBody(term);
    if (body === null) {
      this.imePrev = null;
      return;
    }
    if (Date.now() < this.suppressHashUntil) {
      this.imePrev = { term, body };
      return;
    }
    if (!this.imePrev || this.imePrev.term !== term) {
      this.imePrev = { term, body };
      return;
    }
    const inserted = findInsertedHash(this.imePrev.body, body);
    this.imePrev = { term, body };
    if (inserted) {
      this.openMention(true, { typedHashInTerminal: true, typedHashChar: inserted });
    }
  }

  deliverPaste(pending, cx) {
    this.suppressHashUntil = Date.now() + 900;
    const delay = pending.immediate ? 0 : 20;
    const pasteDelay = pending.immediate ? 15 : 35;
    cx.timer.after(delay, cx => {
      if (!pending.immediate && shared("agent.pendingPaste")?.seq === pending.seq) {
        setShared("agent.pendingPaste", null);
      }
      if (!pending.immediate) {
        if (pending.pane) run("pane.focus", { pane: pending.pane });
        else if (pending.terminal) run("pane.focus", { terminal: pending.terminal });
      }
      const doPaste = cx => {
        if (!pending.text) {
          this.imePrev = null;
          return;
        }
        const prev = cx.read_from_clipboard();
        cx.write_to_clipboard(pending.text);
        cx.timer.after(pasteDelay, cx => {
          run("terminal.paste");
          this.imePrev = null;
          cx.timer.after(220, cx => {
            if (prev !== undefined && cx.read_from_clipboard() === pending.text) {
              cx.write_to_clipboard(prev);
            }
          });
        });
      };
      if (pending.backspaceFirst) {
        cx.timer.after(20, cx => {
          run("terminal.send_key", { keys: "backspace", ...(pending.terminal ? { terminal: pending.terminal } : {}) });
          cx.timer.after(30, cx => doPaste(cx));
        });
      } else {
        doPaste(cx);
      }
    });
  }

  // The scroll position only settles after layout: look once things have moved.
  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, cx => {
      this.measuring = null;
      // Size observers schedule a fresh measurement when the strip gets space.
      const next = this.hidden(), key = e => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  // Tabs at least partly scrolled out of view on each side, nearest first.
  hidden() {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (value === "secretary") {
      setShared("secretary.open", true);
      this.showPanel("secretary", cx);
      const secBody = findNode(layout(), "secretary-body");
      if (secBody?.active === "secretary-term") {
        const sec = findSecretaryTerminal();
        if (sec) cx.timer.after(45, () => run("pane.focus", { terminal: sec.address }));
      } else {
        cx.timer.after(45, () => setShared("secretary.focusComposer", Date.now()));
      }
      return;
    }
    setShared("secretary.open", false);
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The first space follows the saved layout clicks. Only a space switch
  // restores a panel from the tab row's own store; the Secretary panel stays
  // open globally across space switches.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    const stored = savedPanels()[space.id];
    const keepSecretary = now === "secretary" || this.pending?.want === "secretary";
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      if (keepSecretary) return;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    if (now === "secretary") return;
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  tabIsScheduled(tab, allPanes, scheduledMap) {
    if (tab.status !== "working") return false;
    const workingPanes = allPanes.filter(p => p.tab === tab.id && p.status === "working" && p.terminal);
    return workingPanes.length > 0 && workingPanes.every(p => Boolean(scheduledMap[p.terminal]));
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    this.trackLeftContext(allPanes, cx);
    const scheduledMap = shared("agents.scheduled") ?? {};
    const tabs = (spaces().find(s => s.active)?.tabs ?? []).filter(tab => this.menu.ids.includes(tab.id));
    const pick = tab => { close(); run("tab.select", { id: tab.id }); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
          .when(tab.status === "working" && !this.tabIsScheduled(tab, allPanes, scheduledMap), el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(this.tabIsScheduled(tab, allPanes, scheduledMap), el => el.child(svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(t.ansi4)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])));
      }));
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    if (!checking()) {
      const pending = shared("agent.pendingPaste");
      if (pending && pending.seq && pending.seq !== this.lastPasteSeq && (pending.text || pending.backspaceFirst)) {
        this.lastPasteSeq = pending.seq;
        this.deliverPaste(pending, cx);
      }
    }
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    this.trackLeftContext(allPanes, cx);
    const scheduledMap = shared("agents.scheduled") ?? {};
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0) + 68;
    const iconWidths = (enabled.filter(panel => panel === "files" || panel === "changes").length + 1) * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/sec-sheet-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from && from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working" && !this.tabIsScheduled(c, allPanes, scheduledMap), el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && this.tabIsScheduled(c, allPanes, scheduledMap), el => el.child(div().flex_none().tooltip("Waiting on scheduled task").child(svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(t.ansi4))))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
          .accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active && !compact, el => el.px(9))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .child(tab)
        .when(c.active && !compact, el => el.child(foot("left").left(0)))
        .when(c.active && !compact, el => el.child(foot("right").right(0)));
    };
    this.shown = shown;
    const ids = new Set(shown.map(tab => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id)), hiddenRight = this.edges.right.filter(id => ids.has(id));
    // How many tabs are off that side; a click lists them.
    const more = (side, hidden) => div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center().when(side === "left", el => el.mr(4)).when(side === "right", el => el.ml(4).mr(6))
      .child(h_flex().id(`more-${side}`).h(22).px(7).items_center().rounded(11).text_size(11.5).font_medium()
        .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "sec-sheet-tabs", kind: "popup", width: 220,
          height: Math.min(310, hidden.length * 31 + 10), props: { hidden } }))
        .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = side => div().absolute().top(0).h_full().w(36).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, enabled, cx);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label));
    };
    const secTerm = findSecretaryTerminal();
    const secOn = panel && !panel.hidden && body?.active === "secretary";
    const secStatus = secTerm?.status ?? null;
    const secButton = () => h_flex().id("panel-secretary").h(28).px(9).gap(6).flex_none().items_center().rounded(7)
      .accessibility_label("秘书").tooltip("秘书 Agent (⌘⇧S)")
      .text_size(12.5).when(secOn, el => el.bg(t.selected)).text_color(secOn ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_mouse_down("left", stop)
      .on_click((_e, cx) => this.choosePanel(space, secOn ? null : "secretary", cx))
      .child(svg("icons/agent.svg").size(14).text_color(secOn ? t.accent : t.muted))
      .when(panelLabels, el => el.child("秘书"))
      .when(secStatus === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)))
      .when(secStatus === "blocked" || secStatus === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[secStatus])));
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.measure(cx); })
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0, el => el.child(fade("left")))
        .when(hiddenRight.length > 0, el => el.child(fade("right"))))
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(panelIcons, el => el.child(secButton()))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
