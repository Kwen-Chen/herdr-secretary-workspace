// Top control bar for the right-side Secretary Agent drawer.
// Displays live secretary status, which left-side terminal she is watching,
// one-click actions (Explain current screen, Global status digest, Insert ref),
// and auto-restarts/rebinds the secretary terminal if it ever exits.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, hc, home, layout, run, setShared, shared, terminals, theme } from "herdr";

const withAlpha = (hex, alpha) => (typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `${hex}${alpha}` : hex);

function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function replaceTerminalInLayout(node, blockId, terminalAddr) {
  if (!node || typeof node !== "object") return node;
  if (node.id === blockId) {
    return { ...node, content: { ...(node.content ?? {}), terminal: terminalAddr } };
  }
  if (!Array.isArray(node.children)) return node;
  return { ...node, children: node.children.map(c => replaceTerminalInLayout(c, blockId, terminalAddr)) };
}

function findSecretaryTerminal() {
  const all = terminals().filter(t => t.state === "live");
  return (
    all.find(t => t.labels?.["herdr.role"] === "secretary")
    ?? all.find(t => t.name === "secretary")
    ?? null
  );
}

function statusMark(t, term) {
  if (!term) return div().size(7).rounded_full().bg(t.dim).opacity(0.4).tooltip("秘书未启动");
  const st = term.status;
  const sched = st === "working" ? (shared("agents.scheduled")?.[term.address] ?? null) : null;
  if (st === "blocked") {
    return h_flex().h(16).px(5).rounded(4).flex_none().items_center().justify_center()
      .bg(withAlpha(t.blocked, "26")).text_size(10).font_semibold().text_color(t.blocked)
      .tooltip("秘书等待你确认")
      .child("!");
  }
  if (st === "working" && !sched) {
    return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
  }
  if (sched) {
    return svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(t.ansi4);
  }
  if (st === "done") return div().size(7).rounded_full().flex_none().bg(t.done);
  return div().size(7).rounded_full().flex_none().border(1.5).border_color(t.idle ?? t.dim);
}

export default class SecretaryBar extends View {
  init() {
    this.busyAction = null;
    this.flash = null;
    this.spawning = false;
  }

  setFlash(key, cx, ms = 1200) {
    this.flash = key;
    cx.notify();
    cx.timer.after(ms, cx => {
      if (this.flash === key) {
        this.flash = null;
        cx.notify();
      }
    });
  }

  rebindLayout(address) {
    if (checking() || !address) return;
    const root = layout();
    const block = findNode(root, "secretary-term");
    if (!block || block.content?.terminal === address) return;
    const next = replaceTerminalInLayout(root, "secretary-term", address);
    run("layout.set", { layout: next });
  }

  startSecretary(cx) {
    if (checking() || this.spawning) return;
    this.spawning = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const cwd = `${home()}/.local/state/herdr-secretary`;
        const res = await hc([
          "run", "--json", "--bg", "--keep", "--no-parent", "--outlive-parent",
          "--name", "secretary",
          "--cwd", cwd,
          "--label", "herdr.role=secretary",
          "--", "/bin/zsh", "-lic", '"$@"; exec "$0" -li', "/bin/zsh", "agy", "--mode", "auto",
        ]);
        if (res.code === 0) {
          const parsed = JSON.parse(res.stdout);
          if (parsed?.address) {
            this.rebindLayout(parsed.address);
            cx.timer.after(120, () => run("pane.focus", { terminal: parsed.address }));
          }
        }
      } catch {}
      this.spawning = false;
      cx.notify();
    });
  }

  sendPrompt(term, key, prompt, cx) {
    if (checking() || !term) return;
    run("pane.focus", { terminal: term.address });
    if (term.status === "blocked") {
      // Let the user resolve the permission/trust prompt first instead of force-sending.
      return;
    }
    this.busyAction = key;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const res = await hc(["send", term.address, prompt]);
        if (res.code === 0) this.setFlash(key, cx);
      } catch {}
      this.busyAction = null;
      cx.notify();
    });
  }

  explainLeft(term, left, cx) {
    if (!term) return;
    if (!left?.terminal) {
      this.sendPrompt(term, "explain", "请查看 ~/.local/state/herdr-secretary/context.json 并解释我当前正在看的界面内容。", cx);
      return;
    }
    const label = [left.space_name, left.tab_name].filter(Boolean).join(" / ") || left.terminal;
    const prompt = `请读取并解释我左侧当前正在看的终端 [hc-agent: ${left.terminal} (${label})]，简要说明它在做什么、最新进展或报错原因，以及建议下一步。`;
    this.sendPrompt(term, "explain", prompt, cx);
  }

  patrolAll(term, cx) {
    if (!term) return;
    const prompt = "请做一次全局巡检：检查本机及所有远端机器上运行中的 Agent 状态，重点核实 blocked / error / done / working 的任务，按「需我处理 / 已完成 / 进行中」输出一份适合窄屏阅读的简洁战报。";
    this.sendPrompt(term, "patrol", prompt, cx);
  }

  isTerminalMode() {
    return findNode(layout(), "secretary-body")?.active === "secretary-term";
  }

  toggleMode(sec) {
    const toTerm = !this.isTerminalMode();
    run("layout.select", { stack: "secretary-body", child: toTerm ? "secretary-term" : "secretary-chat" });
    if (toTerm && sec) {
      run("pane.focus", { terminal: sec.address });
    } else {
      setShared("secretary.focusComposer", Date.now());
    }
  }

  insertLeftRef(term, left, cx) {
    if (checking() || !term || !left?.terminal) return;
    const label = [left.space_name, left.tab_name].filter(Boolean).join(" / ");
    const text = `[hc-agent: ${left.terminal}${label ? ` (${label})` : ""}]`;
    if (this.isTerminalMode()) {
      setShared("agent.pendingPaste", {
        text,
        pane: null,
        terminal: term.address,
        seq: Date.now() + Math.random(),
      });
    } else {
      setShared("secretary.chatInsert", {
        text,
        seq: Date.now() + Math.random(),
      });
    }
    this.setFlash("ref", cx);
  }

  actionBtn(t, id, glyph, label, tip, activeFlash, onClick) {
    return h_flex().id(id).h(22).px(6).gap(4).rounded(5).flex_none().items_center().cursor_pointer()
      .bg(activeFlash ? withAlpha(t.done, "24") : t.hover)
      .text_size(11).font_medium().text_color(activeFlash ? t.done : t.muted)
      .hover(s => s.bg(t.selected).text_color(t.foreground))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .when(Boolean(glyph), el => el.child(svg(`mods/workspace-chrome/${glyph}.svg`).size(11.5).flex_none()))
      .when(Boolean(label), el => el.child(activeFlash ? "✓" : label));
  }

  render() {
    const t = theme();
    const sec = findSecretaryTerminal();
    if (sec && !checking()) this.rebindLayout(sec.address);

    const left = shared("secretary.leftContext");
    const leftDesc = left
      ? [left.space_name, left.tab_name].filter(Boolean).join(" / ") || left.terminal
      : null;

    return h_flex()
      .id("secretary-bar")
      .size_full()
      .px(10)
      .gap(6)
      .items_center()
      .bg(t.background)
      .border_b(1)
      .border_color(t.border)
      .child(statusMark(t, sec))
      .child(div().flex_none().text_size(12.5).font_semibold().text_color(t.foreground).child("秘书"))
      .when(Boolean(leftDesc), el => el.child(
        h_flex().id("sec-watching").flex_1().min_w(0).h(20).px(6).gap(4).rounded(5).items_center()
          .bg(withAlpha(t.foreground, "07"))
          .tooltip(`左侧当前焦点: [${left.machine ?? "Local"} · ${left.terminal}] ${leftDesc}${left.cwd ? `\n${left.cwd}` : ""}`)
          .child(div().flex_none().text_size(10).text_color(t.dim).child("看屏"))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(leftDesc)),
      ))
      .when(!leftDesc, el => el.child(div().flex_1()))
      .when(!sec, el => el.child(
        h_flex().id("sec-start").h(22).px(8).gap(4).rounded(5).flex_none().items_center().cursor_pointer()
          .bg(withAlpha(t.accent, "24")).border(1).border_color(withAlpha(t.accent, "66"))
          .text_size(11).font_medium().text_color(t.accent)
          .hover(s => s.bg(withAlpha(t.accent, "36")))
          .on_click((_e, cx) => this.startSecretary(cx))
          .child(this.spawning ? "启动中…" : "启动秘书"),
      ))
      .when(Boolean(sec), el => el
        .child(this.actionBtn(
          t, "sec-board-btn", "panel-left", "看板",
          "打开秘书任务看板 (⌘⇧O)",
          false,
          () => run("mod.open", { name: "secretary-board" }),
        ))
        .child(this.actionBtn(
          t, "sec-mode-btn", "terminal", this.isTerminalMode() ? "对话" : "终端",
          this.isTerminalMode() ? "切回原生对话界面" : "切换到原始 CLI 终端",
          false,
          () => this.toggleMode(sec),
        ))
        .when(Boolean(left?.terminal), row => row.child(
          h_flex().id("sec-insert-left").h(22).px(6).rounded(5).flex_none().items_center().justify_center().cursor_pointer()
            .bg(this.flash === "ref" ? withAlpha(t.done, "24") : withAlpha(t.accent, "1f"))
            .text_size(11).font_semibold().text_color(this.flash === "ref" ? t.done : t.accent)
            .hover(s => s.bg(withAlpha(t.accent, "36")))
            .tooltip(`把左侧当前 Agent (${left.terminal}) 插入秘书输入框`)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.insertLeftRef(sec, left, cx); })
            .child(this.flash === "ref" ? "✓" : "#"),
        )),
      )
      .child(
        h_flex().id("sec-close").size(22).rounded(5).flex_none().items_center().justify_center().cursor_pointer()
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("收起秘书面板 (⌘⇧S)")
          .on_click(() => {
            setShared("secretary.open", false);
            run("layout.hide", { id: "panel" });
          })
          .child(svg("mods/workspace-chrome/x.svg").size(12.5)),
      );
  }
}
