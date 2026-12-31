// Minimalist dashboard & collapsible mini task strip for the Herdr Secretary Agent.
// Focuses purely on high-signal status: active tasks with their live executing agents,
// completed delivery history, and unmanaged live agents (in separate clean tabs).

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  closeOverlay,
  exec,
  hc,
  home,
  layout,
  machines,
  panes,
  props,
  readTextFile,
  run,
  setShared,
  shared,
  spaces,
  terminals,
  theme,
  watchFolder,
} from "herdr";

const withAlpha = (hex, alpha) => (typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `${hex}${alpha}` : hex);
const machineOf = addr => (typeof addr === "string" && addr.includes("/") ? addr.split("/")[0] : null);

function machineTone(t, machine, knownRemotes = []) {
  if (!machine) return t.ansi6;
  const palette = [t.ansi3, t.ansi5, t.ansi2, t.ansi1, t.ansi4];
  const index = knownRemotes.indexOf(machine);
  if (index >= 0) return palette[index % palette.length];
  let hash = 0;
  for (let i = 0; i < machine.length; i++) hash = (hash * 31 + machine.charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}

function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) {
    const f = findNode(c, id);
    if (f) return f;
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

function shortenPath(p) {
  if (!p) return "";
  const parts = p.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length <= 2) return p;
  return `…/${parts.slice(-2).join("/")}${p.endsWith("/") ? "/" : ""}`;
}

function relTime(iso) {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "刚刚";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins}m前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h前`;
  return `${Math.floor(hrs / 24)}d前`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color(t.muted);
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

function fuseStepState(step, termMap, agentMap, scheduledMap) {
  const addr = step.agent || null;
  const term = addr ? termMap.get(addr) : null;
  const ag = addr ? agentMap.get(addr) : null;
  const isLive = Boolean(term && term.state === "live");
  const isSched = isLive && (term.status === "working" || ag?.status === "working") && Boolean(scheduledMap[addr]);
  const liveRaw = !isLive ? (addr ? "offline" : null) : (isSched ? "scheduled" : (ag?.status ?? term.status ?? "idle"));

  if (step.status === "done") return { kind: "done", label: "完成", term, ag, isLive };
  if (step.status === "error") return { kind: "error", label: "出错", term, ag, isLive };
  if (step.status === "pending") return { kind: "pending", label: "等待", term, ag, isLive };
  if (liveRaw === "blocked" || step.status === "blocked") return { kind: "blocked", label: "需确认", term, ag, isLive };
  if (liveRaw === "working") return { kind: "working", label: "运行中", term, ag, isLive };
  if (liveRaw === "scheduled") return { kind: "scheduled", label: "定时", term, ag, isLive };
  if (liveRaw === "done") return { kind: "ready", label: "待核验", term, ag, isLive };
  if (liveRaw === "offline") return { kind: "offline", label: "已退出", term, ag, isLive };
  return { kind: "idle", label: "空闲", term, ag, isLive };
}

function statusDot(t, kind) {
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (kind === "blocked" || kind === "error") {
    return slot.child(div().size(7).rounded_full().bg(t.blocked));
  }
  if (kind === "working") {
    return slot.child(svg("mods/workspace-chrome/spinner.svg").size(11.5).text_color(t.working).spin(900));
  }
  if (kind === "scheduled") {
    return slot.child(svg("mods/workspace-chrome/clock.svg").size(11.5).text_color(t.ansi4));
  }
  if (kind === "done" || kind === "ready") {
    return slot.child(div().size(6.5).rounded_full().bg(t.done));
  }
  return slot.child(div().size(6.5).rounded_full().border(1.5).border_color(t.dim));
}

function statusTextColor(t, kind) {
  if (kind === "blocked" || kind === "error") return t.blocked;
  if (kind === "working") return t.working;
  if (kind === "scheduled") return t.ansi4;
  if (kind === "done" || kind === "ready") return t.done;
  return t.dim;
}

export default class SecretaryBoard extends View {
  init(_props, cx) {
    this.mini = Boolean(props()?.mini);
    this.miniExpanded = localStorage.getItem("secretary.miniExpanded") === "true";
    this.board = { version: 1, updated_at: null, workflows: [], events: [] };
    this.tab = "active"; // active | done | unmanaged
    this.copiedKey = null;
    this.flashKey = null;
    this.handle = cx.focus_handle();

    if (checking()) return;
    if (!this.mini && props()?.overlay) this.handle.focus();

    this.reload(cx);
    this.startWatch(cx);
    if (this.mini) {
      cx.timer.after(40, () => this.syncMiniHeight());
    }
  }

  async close() {
    try { this.watch?.cancel(); } catch {}
    this.watch = null;
  }

  boardPath() {
    return `${home()}/.local/state/herdr-secretary/board.json`;
  }

  reload(cx) {
    cx.spawn(async cx => {
      try {
        const raw = await readTextFile(this.boardPath());
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            this.board = {
              version: parsed.version ?? 1,
              updated_at: parsed.updated_at ?? null,
              workflows: Array.isArray(parsed.workflows) ? parsed.workflows : [],
              events: Array.isArray(parsed.events) ? parsed.events : [],
            };
            cx.notify();
          }
        }
      } catch {}
    });
  }

  startWatch(cx) {
    const dir = `${home()}/.local/state/herdr-secretary`;
    cx.spawn(async cx => {
      for (;;) {
        try {
          this.watch = watchFolder(dir);
          const changed = await this.watch;
          if (!Array.isArray(changed) || changed.length === 0) break;
          if (changed.some(p => p.endsWith("board.json") || p === dir)) {
            this.reload(cx);
          }
        } catch {
          break;
        }
      }
    });
  }

  syncMiniHeight(rowCount = null) {
    if (!this.mini || checking()) return;
    const node = findNode(layout(), "secretary-mini");
    const want = this.miniExpanded
      ? Math.min(148, Math.max(66, 30 + (rowCount ?? 2) * 30 + 10))
      : 26;
    if (node && node.size?.px !== want) {
      run("layout.resize", { id: "secretary-mini", px: want });
    }
  }

  toggleMini(rowCount, cx) {
    this.miniExpanded = !this.miniExpanded;
    if (!checking()) localStorage.setItem("secretary.miniExpanded", String(this.miniExpanded));
    this.syncMiniHeight(rowCount);
    cx.notify();
  }

  setFlash(key, cx, ms = 1200) {
    this.flashKey = key;
    cx.notify();
    cx.timer.after(ms, cx => {
      if (this.flashKey === key) {
        this.flashKey = null;
        cx.notify();
      }
    });
  }

  copyText(key, text, cx) {
    cx.write_to_clipboard(text);
    this.copiedKey = key;
    cx.notify();
    cx.timer.after(1200, cx => {
      if (this.copiedKey === key) {
        this.copiedKey = null;
        cx.notify();
      }
    });
  }

  dismiss() {
    const ov = props()?.overlay;
    if (ov) closeOverlay(ov);
  }

  jumpToAgent(addr, ag, term) {
    if (!addr) return;
    this.dismiss();
    if (ag?.pane) {
      run("pane.focus", { pane: ag.pane });
      return;
    }
    const pane = panes().find(p => p.terminal === addr);
    if (pane) {
      run("pane.focus", { pane: pane.pane });
      return;
    }
    if (term?.state === "live") {
      run("terminal.peek", { terminal: addr });
    }
  }

  askSecretary(key, prompt, cx, openDrawer = false) {
    const sec = findSecretaryTerminal();
    if (!sec) return;
    if (openDrawer) {
      this.dismiss();
      setShared("secretary.open", true);
      run("layout.select", { stack: "panel-body", child: "secretary" });
      run("layout.show", { id: "panel" });
      run("pane.focus", { terminal: sec.address });
    }
    if (sec.status === "blocked") {
      run("pane.focus", { terminal: sec.address });
      return;
    }
    cx.spawn(async cx => {
      try {
        const res = await hc(["send", sec.address, prompt]);
        if (res.code === 0) this.setFlash(key, cx);
      } catch {}
    });
  }

  runBoardCli(args, cx) {
    if (checking()) return;
    cx.spawn(async cx => {
      try {
        await exec(`${home()}/.local/bin/sec-board`, args);
        this.reload(cx);
      } catch {}
    });
  }

  collect() {
    const allAgents = agents();
    const allTerms = terminals();
    const termMap = new Map(allTerms.map(t => [t.address, t]));
    const agentMap = new Map(allAgents.map(a => [a.address, a]));
    const scheduledMap = shared("agents.scheduled") ?? {};
    const sec = findSecretaryTerminal();
    const secAddr = sec?.address ?? null;

    const remoteSet = new Set();
    for (const m of machines()) if (m.name) remoteSet.add(m.name);
    for (const s of spaces()) if (s.machine) remoteSet.add(s.machine);
    for (const a of allAgents) {
      const m = machineOf(a.address);
      if (m) remoteSet.add(m);
    }
    const knownRemotes = [...remoteSet].sort();

    const wfs = (this.board.workflows ?? []).map(wf => {
      const allSteps = (wf.steps ?? []).map(step => ({
        ...step,
        state: fuseStepState(step, termMap, agentMap, scheduledMap),
      }));
      // Hide pure-placeholder secretary verification steps when worker steps exist.
      const workerSteps = allSteps.filter(s => !(s.agent === secAddr && s.status === "pending"));
      const steps = workerSteps.length > 0 ? workerSteps : allSteps;
      const blocked = steps.some(s => s.state.kind === "blocked" || s.state.kind === "error");
      const ready = steps.some(s => s.state.kind === "ready");
      const working = steps.some(s => s.state.kind === "working");
      const scheduled = steps.some(s => s.state.kind === "scheduled");
      const primaryKind = wf.status === "done"
        ? "done"
        : blocked ? "blocked"
        : ready ? "ready"
        : working ? "working"
        : scheduled ? "scheduled"
        : "idle";
      return { ...wf, steps, primaryKind, blocked, ready, working, scheduled };
    });

    const activeWfs = wfs.filter(w => !w.archived && w.status !== "done");
    const doneWfs = wfs.filter(w => w.archived || w.status === "done");

    const managedAddrs = new Set();
    for (const wf of activeWfs) {
      for (const s of wf.steps) {
        if (s.agent && s.agent !== secAddr) managedAddrs.add(s.agent);
      }
    }
    const unmanagedAgents = allAgents.filter(a => a.address !== secAddr && !managedAddrs.has(a.address));

    return { activeWfs, doneWfs, unmanagedAgents, termMap, agentMap, scheduledMap, knownRemotes, sec };
  }

  // Ultra-clean collapsible strip inside the right-side Secretary drawer.
  renderMini(t, data) {
    const { activeWfs, knownRemotes } = data;
    const flatRows = activeWfs.flatMap(wf => {
      const steps = wf.steps.filter(s => s.agent);
      if (steps.length <= 1) {
        const s = steps[0] ?? null;
        return [{
          id: wf.id,
          title: wf.title,
          agent: s?.agent ?? null,
          state: s?.state ?? { kind: wf.primaryKind, label: "", ag: null, term: null },
        }];
      }
      return steps.map(s => ({
        id: `${wf.id}-${s.id}`,
        title: `${wf.title} · ${s.title}`,
        agent: s.agent,
        state: s.state,
      }));
    });

    if (this.miniExpanded) this.syncMiniHeight(Math.max(1, flatRows.length));

    const blockedCount = flatRows.filter(r => r.state.kind === "blocked" || r.state.kind === "error").length;
    const workingCount = flatRows.filter(r => r.state.kind === "working").length;
    const readyCount = flatRows.filter(r => r.state.kind === "ready").length;

    const header = h_flex().id("sec-mini-header").h(26).px(10).gap(6).flex_none().items_center()
      .bg(t.background).border_b(1).border_color(t.border).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.toggleMini(Math.max(1, flatRows.length), cx))
      .child(svg(`mods/workspace-chrome/chevron-${this.miniExpanded ? "down" : "right"}.svg`).size(10.5).flex_none().text_color(t.dim))
      .child(div().text_size(11).text_color(t.muted).child(activeWfs.length > 0 ? `进行中 ${activeWfs.length}` : "暂无进行中任务"))
      .child(div().flex_1())
      .when(blockedCount > 0, el => el.child(div().text_size(10.5).font_semibold().text_color(t.blocked).child(`${blockedCount} 需确认`)))
      .when(readyCount > 0, el => el.child(div().text_size(10.5).text_color(t.done).child(`${readyCount} 待核验`)))
      .when(workingCount > 0, el => el.child(
        h_flex().gap(3).items_center().text_size(10.5).text_color(t.working)
          .child(svg("mods/workspace-chrome/spinner.svg").size(10).text_color(t.working).spin(900))
          .child(String(workingCount)),
      ));

    if (!this.miniExpanded) {
      return v_flex().id("sec-mini-root").size_full().bg(t.background).child(header);
    }

    return v_flex().id("sec-mini-root").size_full().min_h(0).bg(t.background).border_b(1).border_color(t.border)
      .child(header)
      .child(
        v_flex().id("sec-mini-list").flex_1().min_h(0).px(8).py(4).gap(2).overflow_y_scrollbar().mode("hover")
          .when(flatRows.length === 0, el => el.child(
            div().px(6).py(6).text_size(11).text_color(t.dim).child("给秘书派活后，进行中的任务会显示在这里"),
          ))
          .children(flatRows.map(r => {
            const tone = machineTone(t, machineOf(r.agent), knownRemotes);
            return h_flex().id(`mini-row-${r.id}`).h(28).px(6).gap(6).rounded(5).flex_none().items_center()
              .when(Boolean(r.agent), el => el.cursor_pointer().hover(s => s.bg(t.hover)))
              .tooltip(`${r.title}${r.agent ? ` (${r.agent})` : ""}`)
              .on_click(() => this.jumpToAgent(r.agent, r.state.ag, r.state.term))
              .child(statusDot(t, r.state.kind))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(r.title))
              .when(Boolean(r.agent), el => el.child(
                div().flex_none().text_size(10).text_color(tone).child(r.agent),
              ));
          })),
      );
  }

  // Minimalist single-column dashboard.
  renderFull(t, data) {
    const { activeWfs, doneWfs, unmanagedAgents, termMap, agentMap, scheduledMap, knownRemotes, sec } = data;
    const isOverlay = Boolean(props()?.overlay);

    const tabBtn = (id, label, count) => {
      const on = this.tab === id;
      return h_flex().id(`board-tab-${id}`).h(26).px(10).gap(5).rounded(6).flex_none().items_center().cursor_pointer()
        .text_size(12)
        .when(on, el => el.bg(t.selected).text_color(t.foreground).font_medium())
        .when(!on, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => { this.tab = id; cx.notify(); })
        .child(label)
        .child(div().text_size(10.5).text_color(t.dim).child(String(count)));
    };

    const renderActiveCard = wf => {
      return v_flex().id(`wf-${wf.id}`).p(12).gap(8).rounded(9).flex_none()
        .bg(t.surface ?? withAlpha(t.foreground, "04"))
        .border(1).border_color(wf.blocked ? withAlpha(t.blocked, "66") : t.border)
        // Header: dot + title + time + subtle Done/Archive
        .child(
          h_flex().items_center().gap(8)
            .child(statusDot(t, wf.primaryKind))
            .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().text_color(t.foreground).child(wf.title))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(relTime(wf.updated_at)))
            .child(
              div().id(`wf-done-${wf.id}`).px(7).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
                .hover(s => s.bg(withAlpha(t.done, "20")).text_color(t.done))
                .tooltip("标记完成并移入已完成")
                .on_click((_e, cx) => this.runBoardCli(["done-wf", "--id", wf.id], cx))
                .child("完成"),
            ),
        )
        // One-line summary
        .when(Boolean(wf.summary), el => el.child(
          div().pl(22).text_size(11.5).text_color(t.dim).truncate().tooltip(wf.summary).child(wf.summary),
        ))
        // Clean flat execution rows
        .when(wf.steps.length > 0, el => el.child(
          v_flex().pl(22).gap(4).children(wf.steps.map(step => {
            const st = step.state;
            const tone = machineTone(t, machineOf(step.agent), knownRemotes);
            const artKey = `art:${wf.id}:${step.id}`;
            const artCopied = this.copiedKey === artKey;
            return h_flex().id(`step-${wf.id}-${step.id}`).h(32).px(9).gap(8).rounded(6).items_center()
              .bg(t.background).border(1).border_color(withAlpha(t.border, "99"))
              .child(statusDot(t, st.kind))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).tooltip(step.note || step.title).child(step.title))
              .child(div().flex_none().text_size(10.5).text_color(statusTextColor(t, st.kind)).child(st.label))
              .when(Boolean(step.agent), row => row.child(
                div().flex_none().px(5).py(1).rounded(4).bg(withAlpha(tone, "1a")).text_size(10).font_medium().text_color(tone).child(step.agent),
              ))
              .when(Boolean(step.artifact), row => row.child(
                h_flex().id(`art-${wf.id}-${step.id}`).h(20).px(5).gap(3).rounded(4).flex_none().items_center().cursor_pointer()
                  .text_size(10).text_color(artCopied ? t.done : t.dim)
                  .hover(s => s.bg(t.hover).text_color(t.foreground))
                  .tooltip(artCopied ? "已复制路径" : `点击复制路径:\n${step.artifact}`)
                  .on_click((_e, cx) => this.copyText(artKey, step.artifact, cx))
                  .child(svg("mods/workspace-chrome/folder.svg").size(10.5))
                  .when(artCopied, x => x.child("✓")),
              ))
              .when(Boolean(step.agent) && st.isLive, row => row.child(
                div().id(`jump-${wf.id}-${step.id}`).px(6).py(2).rounded(4).bg(t.raised).text_size(10.5).text_color(t.foreground).cursor_pointer()
                  .hover(s => s.bg(t.selected))
                  .on_click(() => this.jumpToAgent(step.agent, st.ag, st.term))
                  .child(st.ag?.pane ? "跳转" : "查看"),
              ));
          })),
        ));
    };

    const renderDoneCard = wf => {
      const firstArt = wf.steps.find(s => s.artifact)?.artifact ?? null;
      const artKey = `done-art:${wf.id}`;
      const artCopied = this.copiedKey === artKey;
      const detail = wf.result || wf.summary || "";
      return v_flex().id(`done-${wf.id}`).px(12).py(9).gap(4).rounded(8).flex_none()
        .bg(t.background).border(1).border_color(withAlpha(t.border, "99"))
        .child(
          h_flex().items_center().gap(8)
            .child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.done))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(wf.title))
            .when(Boolean(firstArt), el => el.child(
              h_flex().id(`done-art-${wf.id}`).h(20).px(6).gap(4).rounded(4).flex_none().items_center().cursor_pointer()
                .bg(withAlpha(t.foreground, "06")).text_size(10).text_color(artCopied ? t.done : t.dim)
                .hover(s => s.bg(t.hover).text_color(t.foreground))
                .tooltip(artCopied ? "已复制路径" : `点击复制产物路径:\n${firstArt}`)
                .on_click((_e, cx) => this.copyText(artKey, firstArt, cx))
                .child(svg("mods/workspace-chrome/folder.svg").size(10))
                .child(artCopied ? "已复制" : shortenPath(firstArt)),
            ))
            .child(div().flex_none().text_size(10.5).text_color(t.dim).child(relTime(wf.updated_at)))
            .child(
              div().id(`restore-${wf.id}`).px(6).py(1).rounded(4).text_size(10.5).text_color(t.dim).cursor_pointer()
                .hover(s => s.bg(t.hover).text_color(t.foreground))
                .tooltip("重新移回进行中")
                .on_click((_e, cx) => this.runBoardCli(["upsert-wf", "--id", wf.id, "--status", "running", "--unarchive", "--quiet"], cx))
                .child("恢复"),
            ),
        )
        .when(Boolean(detail), el => el.child(
          div().pl(20).text_size(11).text_color(t.dim).truncate().tooltip(detail).child(detail),
        ));
    };

    const renderUnmanagedRow = a => {
      const tone = machineTone(t, machineOf(a.address), knownRemotes);
      const st = fuseStepState({ agent: a.address, status: "running" }, termMap, agentMap, scheduledMap);
      const adoptKey = `adopt:${a.address}`;
      const title = a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : (a.program?.name || a.address);
      return h_flex().id(`unmanaged-${a.address}`).h(36).px(10).gap(8).rounded(7).flex_none().items_center()
        .bg(t.background).border(1).border_color(withAlpha(t.border, "99")).hover(s => s.bg(t.hover))
        .child(appIcon(a.program, 14, t))
        .child(
          h_flex().flex_1().min_w(0).items_center().gap(6)
            .child(div().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(title))
            .when(Boolean(a.space_name), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(a.space_name))),
        )
        .child(statusDot(t, st.kind))
        .child(div().flex_none().px(5).py(1).rounded(4).bg(withAlpha(tone, "1a")).text_size(10).font_medium().text_color(tone).child(a.address))
        .child(
          div().id(`unjump-${a.address}`).px(6).py(2).rounded(4).bg(t.raised).text_size(10.5).text_color(t.foreground).cursor_pointer()
            .hover(s => s.bg(t.selected))
            .on_click(() => this.jumpToAgent(a.address, a, termMap.get(a.address)))
            .child("跳转"),
        )
        .when(Boolean(sec), el => el.child(
          div().id(`adopt-${a.address}`).px(7).py(2).rounded(4)
            .bg(this.flashKey === adoptKey ? withAlpha(t.done, "22") : withAlpha(t.accent, "1f"))
            .text_size(10.5).font_medium().text_color(this.flashKey === adoptKey ? t.done : t.accent).cursor_pointer()
            .hover(s => s.bg(withAlpha(t.accent, "34")))
            .on_click((_e, cx) => this.askSecretary(
              adoptKey,
              `请将 [hc-agent: ${a.address} (${a.space_name} / ${title})] 纳入看板管理：先 hc read 了解当前任务再用 sec-board 登记。`,
              cx,
              true,
            ))
            .child(this.flashKey === adoptKey ? "✓" : "+ 托管"),
        ));
    };

    const latestMsg = sec?.report?.msg || sec?.report?.title || null;

    return v_flex()
      .id("secretary-board")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && isOverlay) {
          this.dismiss();
          cx.stop_propagation();
        }
      })
      // Clean single-row header
      .child(
        h_flex().flex_none().h(46).px(16).gap(10).items_center().justify_between().border_b(1).border_color(t.border)
          .child(
            h_flex().items_center().gap(10)
              .child(div().text_size(14).font_semibold().text_color(t.foreground).child("秘书看板"))
              .child(
                h_flex().p(2).gap(2).rounded(7).bg(withAlpha(t.foreground, "06")).border(1).border_color(t.border)
                  .child(tabBtn("active", "进行中", activeWfs.length))
                  .child(tabBtn("done", "已完成", doneWfs.length))
                  .child(tabBtn("unmanaged", "未托管", unmanagedAgents.length)),
              ),
          )
          .child(
            h_flex().items_center().gap(8)
              .when(Boolean(sec), el => el.child(
                div().id("board-sync").px(8).py(3).rounded(5).bg(t.hover)
                  .text_size(11).text_color(this.flashKey === "sync" ? t.done : t.muted).cursor_pointer()
                  .hover(s => s.bg(t.selected).text_color(t.foreground))
                  .tooltip("让秘书核对进行中任务并更新看板")
                  .on_click((_e, cx) => this.askSecretary(
                    "sync",
                    "请核查 sec-board 中所有进行中任务的最新状态并更新看板。",
                    cx,
                    true,
                  ))
                  .child(this.flashKey === "sync" ? "✓ 已同步" : "同步状态"),
              ))
              .when(isOverlay, el => el.child(
                div().id("board-esc").px(6).py(3).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
                  .hover(s => s.bg(t.hover).text_color(t.foreground))
                  .on_click(() => this.dismiss())
                  .child("Esc"),
              )),
          ),
      )
      // Single clean scrollable body
      .child(
        v_flex().id("board-scroll").flex_1().min_h(0).overflow_y_scrollbar().mode("hover")
          .child(
            v_flex().w_full().p(14).gap(8)
              .when(this.tab === "active" && activeWfs.length === 0, el => el.child(
                div().py(36).text_size(12.5).text_color(t.dim).child("当前没有进行中的托管任务"),
              ))
              .when(this.tab === "active", el => el.children(activeWfs.map(renderActiveCard)))
              .when(this.tab === "done" && doneWfs.length === 0, el => el.child(
                div().py(36).text_size(12.5).text_color(t.dim).child("暂无已完成的任务记录"),
              ))
              .when(this.tab === "done", el => el.children(doneWfs.map(renderDoneCard)))
              .when(this.tab === "unmanaged" && unmanagedAgents.length === 0, el => el.child(
                div().py(36).text_size(12.5).text_color(t.dim).child("所有运行中的 Agent 都已在托管中"),
              ))
              .when(this.tab === "unmanaged", el => el.children(unmanagedAgents.map(renderUnmanagedRow))),
          ),
      )
      // Subtle 1-line footer
      .when(Boolean(latestMsg), el => el.child(
        h_flex().flex_none().h(30).px(16).gap(8).items_center().border_t(1).border_color(t.border)
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child("秘书最新"))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(latestMsg)),
      ));
  }

  render() {
    const t = theme();
    const data = this.collect();
    if (this.mini) return this.renderMini(t, data);
    return this.renderFull(t, data);
  }
}
