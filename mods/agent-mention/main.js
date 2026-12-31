// Quick agent mention picker: press `#` (English or Chinese IME) in an agent
// terminal, or Cmd+Shift+A anywhere. Organized by machine tabs (defaults to the
// current terminal's machine) with compact single-line rows and smart `hc-agent`
// reference insertion.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, ScrollHandle } from "gpui-base";
import {
  agents,
  checking,
  closeOverlay,
  focused,
  machines,
  panes,
  props,
  run,
  setShared,
  shared,
  spaces,
  terminals,
  theme,
} from "herdr";

const LOCAL_KEY = "__local__";
const ALL_KEY = "__all__";
const machineOf = addr => (typeof addr === "string" && addr.includes("/") ? addr.split("/")[0] : null);
const machineKey = m => m ?? LOCAL_KEY;
const shortIdOf = addr => (typeof addr === "string" && addr.includes("/") ? addr.split("/").slice(1).join("/") : (addr ?? ""));
const machineLabel = m => m ?? "Local";
const machineGlyph = m => (m ? "server" : "monitor");
const withAlpha = (hex, alpha) => (typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `${hex}${alpha}` : hex);

function machineTone(t, machine, knownRemotes = []) {
  if (!machine) return t.ansi6;
  const palette = [t.ansi3, t.ansi5, t.ansi2, t.ansi1, t.ansi4];
  const index = knownRemotes.indexOf(machine);
  if (index >= 0) return palette[index % palette.length];
  let hash = 0;
  for (let i = 0; i < machine.length; i++) hash = (hash * 31 + machine.charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}

const clean = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function labelsFor(list) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
  }
  const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  const labels = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = counts.get(a.tab) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
    const label = tab ? ((tab.name === program || !tab.named || many) && telling ? live : tab.name) : a.title || a.program?.name || "";
    const readable = /^\d+$/.test(label) ? (a.pane_name || a.program?.name || `${a.space_name} / ${label}`) : label;
    labels.set(a.address, { label, readable });
  }
  return labels;
}

const STATUS_RANK = { blocked: 5, done: 4, working: 3, scheduled: 2, idle: 1 };

function resolveAddress(sourceMachine, targetAddress) {
  const targetMachine = machineOf(targetAddress);
  const shortId = shortIdOf(targetAddress);
  if (!sourceMachine) {
    return { effectiveAddr: targetAddress, direct: true };
  }
  if (targetMachine === sourceMachine) {
    return { effectiveAddr: shortId, direct: true };
  }
  return {
    effectiveAddr: targetMachine ? targetAddress : `local:${shortId}`,
    direct: false,
  };
}

function formatInsertion(item, sourceMachine, pureId = false) {
  const resolved = resolveAddress(sourceMachine, item.address);
  if (pureId) return resolved.effectiveAddr;
  const parts = [];
  if (item.spaceName && item.spaceName !== item.displayName) parts.push(item.spaceName);
  if (item.displayName) parts.push(item.displayName);
  const desc = parts.join(" / ");
  if (resolved.direct) {
    return `[hc-agent: ${resolved.effectiveAddr}${desc ? ` (${desc})` : ""}]`;
  }
  const where = item.machine ? `on ${item.machine}` : "on local Mac";
  return `[hc-agent: ${resolved.effectiveAddr}${desc ? ` (${desc})` : ""} | ${where}, cross-machine]`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color(t.muted);
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

function statusMark(t, status, schedInfo) {
  if (status === "blocked") {
    return h_flex().h(16).px(4).rounded(4).flex_none().items_center().justify_center()
      .bg(withAlpha(t.blocked, "26")).text_size(10).font_semibold().text_color(t.blocked)
      .tooltip("Needs you")
      .child("!");
  }
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") {
    return slot.tooltip("Working").child(svg("mods/workspace-chrome/spinner.svg").size(11.5).text_color(t.working).spin(900));
  }
  if (status === "scheduled") {
    return slot.tooltip(schedInfo?.label ? `Scheduled · ${schedInfo.label}` : "Scheduled")
      .child(svg("mods/workspace-chrome/clock.svg").size(11.5).text_color(t.ansi4));
  }
  if (status === "done") return slot.tooltip("Done").child(div().size(6.5).rounded_full().bg(t.done));
  return slot.tooltip("Idle").child(div().size(6.5).rounded_full().border(1.5).border_color(t.idle ?? t.dim));
}

const SPACE_COLORS = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};

function spaceDotColor(t, spaceId) {
  const token = shared("space.colors")?.[spaceId] ?? "ansi6";
  return token.startsWith("#") ? token : (SPACE_COLORS[token] ?? t[token] ?? t.dim);
}

export default class AgentMention extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const f = focused();
    this.sourcePane = p.sourcePane ?? f?.pane ?? null;
    this.sourceTerminal = p.sourceTerminal ?? f?.shown ?? f?.terminal ?? null;
    this.sourceMachine = machineOf(this.sourceTerminal);
    this.viaHash = Boolean(p.viaHash);
    this.typedHashInTerminal = Boolean(p.typedHashInTerminal);
    this.targetChat = Boolean(p.targetChat);
    this.activeTab = machineKey(this.sourceMachine);
    this.filter = "";
    this.at = 0;
    this.copiedAddr = null;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();

    this.input = InputState.new({
      placeholder: "搜索名称 / Space / ID…  (Tab 切机器)",
    });

    this.input.on("change", (_e, cx) => {
      const prev = this.filter;
      const val = this.input.value();
      if (this.viaHash && prev === "") {
        if (val === " ") {
          this.insertText(this.typedHashInTerminal ? " " : "# ", false, cx);
          return;
        }
        if (val === "#" || val === "＃") {
          if (this.typedHashInTerminal) this.dismiss();
          else this.insertText("#", false, cx);
          return;
        }
      }
      this.filter = val;
      this.at = 0;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });

    this.input.on("submit", (e, cx) => {
      const view = this.buildViewModel();
      const item = view.pickable[this.at];
      if (!item) return;
      if (e?.secondary) this.copyItem(item, cx, true);
      else this.pickItem(item, Boolean(e?.shift), cx);
    });

    if (!checking()) {
      this.input.focus();
      cx.timer.after(40, () => this.input?.focus());
      cx.timer.after(180, () => this.input?.focus());
    }
  }

  async close() {
    try { this.input?.release(); } catch {}
  }

  dismiss() {
    const ov = props()?.overlay;
    if (ov) closeOverlay(ov);
  }

  insertText(text, backspaceFirst, cx) {
    if (!text && !backspaceFirst) { this.dismiss(); return; }
    if (this.targetChat) {
      if (!checking() && text) {
        setShared("secretary.chatInsert", { text, seq: Date.now() + Math.random() });
      }
      this.dismiss();
      return;
    }
    const payload = {
      text,
      pane: this.sourcePane,
      terminal: this.sourceTerminal,
      backspaceFirst: Boolean(backspaceFirst),
      seq: Date.now() + Math.random(),
    };
    if (!checking()) {
      if (shared("layout") === "secretary-workspace") {
        setShared("agent.pendingPaste", payload);
        this.dismiss();
        return;
      }
      if (text) cx.write_to_clipboard(text);
      this.dismiss();
      if (this.sourcePane) run("pane.focus", { pane: this.sourcePane });
      else if (this.sourceTerminal) run("pane.focus", { terminal: this.sourceTerminal });
      if (backspaceFirst) run("terminal.send_key", { keys: "backspace", ...(this.sourceTerminal ? { terminal: this.sourceTerminal } : {}) });
      if (text) run("terminal.paste");
    } else {
      this.dismiss();
    }
  }

  pickItem(item, pureId, cx) {
    const text = formatInsertion(item, this.sourceMachine, pureId);
    this.insertText(text, this.typedHashInTerminal, cx);
  }

  copyItem(item, cx, closeAfter = false) {
    const resolved = resolveAddress(this.sourceMachine, item.address);
    cx.write_to_clipboard(resolved.effectiveAddr);
    this.copiedAddr = item.address;
    if (closeAfter) {
      this.dismiss();
      return;
    }
    cx.notify();
    cx.timer.after(1200, cx => {
      if (this.copiedAddr === item.address) {
        this.copiedAddr = null;
        cx.notify();
      }
    });
  }

  selectTab(tabKey, cx) {
    if (this.activeTab === tabKey) return;
    this.activeTab = tabKey;
    this.at = 0;
    this.scroll.scroll_to_item(0);
    if (!checking()) this.input?.focus();
    cx.notify();
  }

  collectAll() {
    const allAgents = agents();
    const allTerms = terminals();
    const termByAddr = new Map(allTerms.map(t => [t.address, t]));
    const scheduled = shared("agents.scheduled") ?? {};
    const labels = labelsFor(allAgents);

    const remoteSet = new Set();
    for (const m of machines()) if (m.name) remoteSet.add(m.name);
    for (const s of spaces()) if (s.machine) remoteSet.add(s.machine);
    for (const a of allAgents) {
      const m = machineOf(a.address);
      if (m) remoteSet.add(m);
    }
    const knownRemotes = [...remoteSet].sort();

    const listed = new Set();
    const items = [];

    for (const a of allAgents) {
      listed.add(a.address);
      const term = termByAddr.get(a.address);
      const lab = labels.get(a.address);
      const schedInfo = a.status === "working" ? (scheduled[a.address] ?? null) : null;
      const displayStatus = schedInfo ? "scheduled" : (a.status || "idle");
      const machine = machineOf(a.address);
      const displayName = lab?.readable || a.tab_name || a.program?.name || a.address;
      const hcName = term?.name && term.name !== displayName ? term.name : null;
      items.push({
        address: a.address,
        shortId: shortIdOf(a.address),
        machine,
        mKey: machineKey(machine),
        spaceId: a.space || "",
        spaceName: a.space_name || "",
        tabName: a.tab_name || "",
        displayName,
        hcName,
        program: a.program,
        status: displayStatus,
        schedInfo,
        isSelf: a.address === this.sourceTerminal,
        isSubAgent: false,
        seq: a.seq ?? 0,
      });
    }

    for (const term of allTerms) {
      if (term.state !== "live" || listed.has(term.address)) continue;
      if (term.labels?.["herdr.role"] === "secretary" || term.name === "secretary") continue;
      if (!term.parent && !term.program?.agent) continue;
      const parentItem = items.find(i => i.address === term.parent);
      const machine = machineOf(term.address);
      const displayName = term.name || term.template || term.program?.name || shortIdOf(term.address);
      const status = term.status === "error" ? "blocked" : (term.status || "idle");
      items.push({
        address: term.address,
        shortId: shortIdOf(term.address),
        machine,
        mKey: machineKey(machine),
        spaceId: parentItem?.spaceId || "",
        spaceName: parentItem?.spaceName || (term.parent ? `sub of ${shortIdOf(term.parent)}` : ""),
        tabName: displayName,
        displayName,
        hcName: term.name || null,
        program: term.program,
        status,
        schedInfo: null,
        isSelf: term.address === this.sourceTerminal,
        isSubAgent: true,
        seq: 0,
      });
    }

    return { items, knownRemotes };
  }

  matchesQuery(item, tokens) {
    if (!tokens.length) return true;
    const resolved = resolveAddress(this.sourceMachine, item.address);
    const hay = [
      item.displayName,
      item.spaceName,
      item.tabName,
      item.hcName,
      item.address,
      item.shortId,
      resolved.effectiveAddr,
      machineLabel(item.machine),
      item.program?.name,
    ].filter(Boolean).join(" ").toLowerCase();
    return tokens.every(tok => hay.includes(tok));
  }

  buildViewModel() {
    const { items, knownRemotes } = this.collectAll();
    const counts = new Map();
    for (const it of items) counts.set(it.mKey, (counts.get(it.mKey) ?? 0) + 1);

    // Order machine tabs: current machine first, then Local (if not current), then other remotes with agents, then All.
    const srcKey = machineKey(this.sourceMachine);
    const machineOrder = [];
    const seenKeys = new Set();
    const pushKey = (k, m) => {
      if (seenKeys.has(k)) return;
      if (k !== srcKey && (counts.get(k) ?? 0) === 0) return;
      seenKeys.add(k);
      machineOrder.push({ key: k, machine: m, label: machineLabel(m), count: counts.get(k) ?? 0, isCurrent: k === srcKey });
    };
    pushKey(srcKey, this.sourceMachine);
    pushKey(LOCAL_KEY, null);
    for (const r of knownRemotes) pushKey(r, r);

    const tabs = machineOrder.length > 1
      ? [...machineOrder, { key: ALL_KEY, machine: undefined, label: "全部", count: items.length, isCurrent: false }]
      : machineOrder;

    const validTab = tabs.some(tab => tab.key === this.activeTab) ? this.activeTab : (tabs[0]?.key ?? ALL_KEY);
    if (validTab !== this.activeTab) this.activeTab = validTab;

    const tokens = this.filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const scoped = validTab === ALL_KEY ? items : items.filter(it => it.mKey === validTab);
    const matched = scoped.filter(it => this.matchesQuery(it, tokens));
    const otherMatches = (tokens.length > 0 && validTab !== ALL_KEY)
      ? items.filter(it => it.mKey !== validTab && this.matchesQuery(it, tokens)).length
      : 0;

    const sortItems = arr => arr.sort((a, b) => {
      if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1;
      const ur = (STATUS_RANK[b.status] ?? 0) - (STATUS_RANK[a.status] ?? 0);
      if (ur !== 0) return ur;
      return (b.seq ?? 0) - (a.seq ?? 0) || a.address.localeCompare(b.address);
    });

    const rows = [];
    const pickable = [];
    const spaceOrder = new Map(spaces().map((s, idx) => [s.id, idx]));

    // Cross-machine notice when viewing a different machine from a remote terminal
    const activeTabInfo = tabs.find(tab => tab.key === validTab);
    if (this.sourceMachine && validTab !== ALL_KEY && validTab !== srcKey && matched.length > 0) {
      rows.push({
        kind: "notice",
        text: `当前在 ${this.sourceMachine}，以下位于 ${activeTabInfo?.label ?? ""}（跨机直连需已配 hc machine）`,
      });
    }

    if (validTab === ALL_KEY) {
      // Group by machine in All tab
      for (const mTab of machineOrder) {
        const bucket = sortItems(matched.filter(it => it.mKey === mTab.key));
        if (!bucket.length) continue;
        rows.push({ kind: "machine", key: mTab.key, machine: mTab.machine, label: mTab.label, count: bucket.length });
        for (const it of bucket) {
          const idx = pickable.length;
          pickable.push(it);
          rows.push({ kind: "item", item: it, pickIdx: idx, showSpaceInline: true });
        }
      }
    } else {
      // Single machine tab: group cleanly by space when there are multiple spaces
      const bySpace = new Map();
      for (const it of matched) {
        const sKey = it.spaceId || it.spaceName || "__none__";
        if (!bySpace.has(sKey)) bySpace.set(sKey, { id: it.spaceId, name: it.spaceName, items: [] });
        bySpace.get(sKey).items.push(it);
      }
      const spaceGroups = [...bySpace.values()].map(g => {
        sortItems(g.items);
        g.hasNonSelf = g.items.some(i => !i.isSelf);
        g.topUrgency = g.items.reduce((best, i) => Math.max(best, i.isSelf ? 0 : (STATUS_RANK[i.status] ?? 0)), 0);
        return g;
      });
      spaceGroups.sort((a, b) =>
        (b.hasNonSelf ? 1 : 0) - (a.hasNonSelf ? 1 : 0)
        || (b.topUrgency - a.topUrgency)
        || ((spaceOrder.get(a.id) ?? 999) - (spaceOrder.get(b.id) ?? 999))
      );

      const showSpaceHeaders = spaceGroups.length > 1 || (spaceGroups.length === 1 && spaceGroups[0].name && spaceGroups[0].name !== "~");
      for (const g of spaceGroups) {
        if (showSpaceHeaders && g.name) {
          rows.push({ kind: "space", id: g.id, name: g.name, count: g.items.length });
        }
        for (const it of g.items) {
          const idx = pickable.length;
          pickable.push(it);
          rows.push({ kind: "item", item: it, pickIdx: idx, showSpaceInline: !showSpaceHeaders });
        }
      }
    }

    return { tabs, validTab, rows, pickable, knownRemotes, otherMatches };
  }

  render() {
    const t = theme();
    const vm = this.buildViewModel();
    const { tabs, validTab, rows, pickable, knownRemotes, otherMatches } = vm;
    if (this.at >= pickable.length) this.at = Math.max(0, pickable.length - 1);
    const selected = pickable[this.at] ?? null;
    const previewText = selected ? formatInsertion(selected, this.sourceMachine, false) : null;
    const srcShort = this.sourceTerminal ? shortIdOf(this.sourceTerminal) : null;
    const srcTone = machineTone(t, this.sourceMachine, knownRemotes);

    const scrollToPick = pickIdx => {
      const rowIdx = rows.findIndex(r => r.kind === "item" && r.pickIdx === pickIdx);
      if (rowIdx >= 0) this.scroll.scroll_to_item(rowIdx);
    };

    const renderRow = (r, rIdx) => {
      if (r.kind === "notice") {
        return h_flex().id(`mention-notice-${rIdx}`).h(24).px(8).mb(2).rounded(5).flex_none().items_center()
          .bg(withAlpha(t.working, "14")).text_size(11).text_color(t.working)
          .child(div().truncate().child(r.text));
      }
      if (r.kind === "machine") {
        const tone = machineTone(t, r.machine, knownRemotes);
        return h_flex().id(`mention-mhead-${r.key}`).h(22).px(8).mt(rIdx === 0 ? 0 : 6).gap(5).flex_none().items_center()
          .text_size(11).font_semibold().text_color(tone)
          .child(svg(`mods/workspace-chrome/${machineGlyph(r.machine)}.svg`).size(10.5).flex_none().text_color(tone))
          .child(r.label)
          .child(div().text_size(10).text_color(t.dim).child(String(r.count)));
      }
      if (r.kind === "space") {
        return h_flex().id(`mention-shead-${r.id || r.name}`).h(22).px(8).mt(rIdx === 0 ? 0 : 5).gap(6).flex_none().items_center()
          .child(div().size(5.5).rounded_full().flex_none().bg(spaceDotColor(t, r.id)))
          .child(div().text_size(11).font_medium().text_color(t.dim).truncate().child(r.name));
      }

      const { item, pickIdx, showSpaceInline } = r;
      const isSelected = pickIdx === this.at;
      const resolved = resolveAddress(this.sourceMachine, item.address);
      const copied = this.copiedAddr === item.address;
      const inlineSpace = showSpaceInline && item.spaceName && item.spaceName !== item.displayName && item.spaceName !== "~"
        ? item.spaceName
        : null;

      return h_flex()
        .id(`mention-item-${item.address}`)
        .h(34)
        .px(9)
        .gap(8)
        .rounded(7)
        .flex_none()
        .items_center()
        .cursor_pointer()
        .when(isSelected, el => el.bg(t.selected))
        .when(!isSelected, el => el.hover(s => s.bg(t.hover)))
        .when(item.isSelf, el => el.opacity(0.55))
        .tooltip([
          `[${machineLabel(item.machine)} · ${item.address}]`,
          item.spaceName,
          item.displayName,
          item.hcName,
        ].filter(Boolean).join(" · "))
        .on_click((e, cx) => this.pickItem(item, Boolean(e?.modifiers?.shift), cx))
        .child(div().flex_none().child(appIcon(item.program, 14, t)))
        .child(
          h_flex().flex_1().min_w(0).items_center().gap(6)
            .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(item.displayName))
            .when(Boolean(inlineSpace), el => el.child(
              div().flex_none().max_w(90).truncate().text_size(11).text_color(t.dim).child(inlineSpace),
            ))
            .when(item.isSubAgent, el => el.child(
              div().flex_none().px(4).rounded(3).bg(t.raised).text_size(9.5).text_color(t.dim).child("sub"),
            ))
            .when(item.isSelf, el => el.child(
              div().flex_none().px(4).rounded(3).bg(t.raised).text_size(9.5).text_color(t.dim).child("当前"),
            )),
        )
        .child(statusMark(t, item.status, item.schedInfo))
        .child(
          h_flex().id(`mention-id-${item.address}`).h(19).px(6).rounded(4).flex_none().items_center()
            .bg(copied ? withAlpha(t.done, "24") : t.raised)
            .border(1).border_color(copied ? withAlpha(t.done, "66") : t.border)
            .text_size(10.5).font_medium().text_color(copied ? t.done : t.muted)
            .hover(s => s.text_color(t.foreground))
            .tooltip(copied ? "已复制" : `点击复制 ID: ${resolved.effectiveAddr}`)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.copyItem(item, cx, false); })
            .child(copied ? "✓" : resolved.effectiveAddr),
        );
    };

    return v_flex()
      .id("agent-mention")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .p(12)
      .gap(8)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") {
          this.dismiss();
          cx.stop_propagation();
          return;
        }
        if (k === "tab" && tabs.length > 1) {
          const curIdx = tabs.findIndex(tab => tab.key === validTab);
          const nextIdx = (curIdx + (e.modifiers?.shift ? tabs.length - 1 : 1)) % tabs.length;
          this.selectTab(tabs[nextIdx].key, cx);
          cx.stop_propagation();
          return;
        }
        if (k === "down" && pickable.length > 0) {
          this.at = (this.at + 1) % pickable.length;
          scrollToPick(this.at);
          cx.stop_propagation();
          cx.notify();
          return;
        }
        if (k === "up" && pickable.length > 0) {
          this.at = (this.at + pickable.length - 1) % pickable.length;
          scrollToPick(this.at);
          cx.stop_propagation();
          cx.notify();
          return;
        }
        if (k === "c" && e.modifiers?.platform && selected && this.filter === "") {
          this.copyItem(selected, cx, true);
          cx.stop_propagation();
          return;
        }
      })
      // Compact Header
      .child(
        h_flex().flex_none().items_center().justify_between().gap(8)
          .child(
            h_flex().items_center().gap(7).min_w(0)
              .child(h_flex().size(20).rounded(5).items_center().justify_center().bg(withAlpha(t.accent, "24")).text_size(12).font_bold().text_color(t.accent).child("#"))
              .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child("引用 Agent"))
              .when(Boolean(srcShort), el => el.child(
                div().text_size(11).text_color(srcTone).child(`${machineLabel(this.sourceMachine)} · ${srcShort}`),
              )),
          )
          .child(
            h_flex().gap(6).items_center()
              .when(this.viaHash, el => el.child(
                div().id("mention-literal-hash").px(6).py(2).rounded(5)
                  .bg(t.raised).border(1).border_color(t.border)
                  .text_size(10.5).text_color(t.muted).cursor_pointer()
                  .hover(s => s.bg(t.hover).text_color(t.foreground))
                  .tooltip("直接按 Space 插入 \"# \"，或再按 # 保留原字符")
                  .on_click((_e, cx) => {
                    if (this.typedHashInTerminal) this.dismiss();
                    else this.insertText("#", false, cx);
                  })
                  .child(this.typedHashInTerminal ? "保留 #" : "输入 #"),
              ))
              .child(
                div().id("mention-esc").px(5).py(2).rounded(5).text_size(10.5).text_color(t.dim).cursor_pointer()
                  .hover(s => s.bg(t.hover).text_color(t.foreground))
                  .on_click(() => this.dismiss())
                  .child("Esc"),
              ),
          ),
      )
      // Machine Tabs (defaults to current machine)
      .when(tabs.length > 1, el => el.child(
        h_flex().id("mention-machine-tabs").flex_none().p(2).gap(2).rounded(8)
          .bg(withAlpha(t.foreground, "07")).border(1).border_color(withAlpha(t.border, "99"))
          .children(tabs.map(tab => {
            const active = tab.key === validTab;
            const isAll = tab.key === ALL_KEY;
            const tone = isAll ? t.foreground : machineTone(t, tab.machine, knownRemotes);
            return h_flex().id(`mention-tab-${tab.key}`).h(24).px(8).gap(5).rounded(6).flex_none().items_center()
              .text_size(11.5).cursor_pointer()
              .when(active && isAll, b => b.bg(t.selected).text_color(t.foreground).font_medium())
              .when(!active && isAll, b => b.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
              .when(active && !isAll, b => b.bg(withAlpha(tone, "24")).border(1).border_color(withAlpha(tone, "66")).text_color(tone).font_medium())
              .when(!active && !isAll, b => b.text_color(t.muted).hover(s => s.bg(withAlpha(tone, "14")).text_color(t.foreground)))
              .on_click((_e, cx) => this.selectTab(tab.key, cx))
              .when(!isAll, b => b.child(svg(`mods/workspace-chrome/${machineGlyph(tab.machine)}.svg`).size(10.5).flex_none().text_color(tone)))
              .child(tab.label)
              .child(div().text_size(10).text_color(active && !isAll ? tone : t.dim).child(String(tab.count)));
          })),
      ))
      // Search input
      .child(
        h_flex().h(32).flex_none().px(9).gap(7).items_center().rounded(8)
          .border_1().border_color(t.accent).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(13.5).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground)),
      )
      // Agent list
      .child(
        v_flex()
          .id("mention-list")
          .flex_1()
          .min_h(0)
          .gap(1)
          .overflow_y_scrollbar()
          .mode("hover")
          .track_scroll(this.scroll)
          .when(pickable.length === 0, el => el.child(
            v_flex().px(10).py(16).gap(8).items_center()
              .child(div().text_size(12).text_color(t.dim)
                .child(this.filter ? `当前机器没有匹配 "${this.filter}" 的 Agent` : "当前机器没有其他运行中的 Agent"))
              .when(otherMatches > 0, box => box.child(
                div().id("mention-switch-all").px(9).py(4).rounded(6)
                  .bg(t.raised).border(1).border_color(t.border)
                  .text_size(11.5).text_color(t.accent).cursor_pointer()
                  .hover(s => s.bg(t.hover))
                  .on_click((_e, cx) => this.selectTab(ALL_KEY, cx))
                  .child(`其他机器有 ${otherMatches} 个匹配 · 点击查看全部`),
              )),
          ))
          .children(rows.map(renderRow)),
      )
      // Compact footer
      .child(
        v_flex().flex_none().pt(6).gap(5).border_t(1).border_color(t.border)
          .when(Boolean(previewText), el => el.child(
            h_flex().h(22).px(7).gap(6).rounded(5).items_center().bg(t.background).border(1).border_color(t.border)
              .child(div().flex_none().text_size(10).text_color(t.dim).child("将插入"))
              .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.accent).child(previewText)),
          ))
          .child(
            h_flex().items_center().justify_between().text_size(10.5).text_color(t.dim)
              .child("↵ 插入 · ⇧↵ 仅ID · Tab 切机器")
              .child(this.viaHash ? "Space / # 原字符" : `${pickable.length} 个`),
          ),
      );
  }
}
