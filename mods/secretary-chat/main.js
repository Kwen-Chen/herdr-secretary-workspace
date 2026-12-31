// Native GPUI Chat UI backed by the persistent background Secretary Agent (`secretary`).
// Reads structured turns from agy's transcript via `~/.local/bin/sec-chat-feed` + watchFolder,
// renders clean Markdown replies with clickable agent jump chips and collapsible tool steps,
// and sends prompts directly to the live secretary via `hc send`.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, Textarea, TextareaState, TextView } from "gpui-base";
import {
  agents,
  checking,
  exec,
  hc,
  home,
  nextCommand,
  openOverlay,
  panes,
  run,
  setShared,
  shared,
  terminals,
  theme,
  watchFolder,
  window,
} from "herdr";

const withAlpha = (hex, alpha) => (typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `${hex}${alpha}` : hex);

function findSecretaryTerminal() {
  const all = terminals().filter(t => t.state === "live");
  return (
    all.find(t => t.labels?.["herdr.role"] === "secretary")
    ?? all.find(t => t.name === "secretary")
    ?? null
  );
}

function formatTokens(n) {
  if (!n || n <= 0) return null;
  if (n >= 1000) return `${Math.round(n / 1000)}k tok`;
  return `${n} tok`;
}

export default class SecretaryChat extends View {
  init(_props, cx) {
    this.conversationId = null;
    this.messages = [];
    this.runningBg = [];
    this.turnActive = false;
    this.tokens = null;
    this.logsDir = null;
    this.watchedDir = null;
    this.watch = null;
    this.presenceWatch = null;
    this.watchedPresenceDir = null;
    this.loading = false;
    this.sending = false;
    this.optimistic = null; // { text, at }
    this.expanded = new Set();
    this.copiedId = null;
    this.lastInsertSeq = shared("secretary.chatInsert")?.seq ?? 0;
    this.lastFocusSeq = shared("secretary.focusComposer") ?? 0;
    this.lastMsgSig = "";
    this.lastShiftNl = 0;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();

    this.composer = TextareaState.new({
      placeholder: "给秘书派活，或询问左侧界面…（↵ 发送 · ⇧↵ 换行）",
      rows: 2,
    });
    this.composer.set_auto_grow(2, 6);
    this.composer.set_soft_wrap(true);
    this.composer.on("change", (_e, cx) => cx.notify());
    this.composer.on("submit", (e, cx) => {
      if (e?.shift) {
        this.insertNewline(cx);
        return;
      }
      this.sendCurrent(cx);
    });

    if (checking()) return;

    // Override Textarea's default Enter->newline inside SecretaryComposer so
    // plain Enter sends and ONLY Shift+Enter inserts a newline.
    try {
      cx.bind_keys([
        { keystroke: "enter", action: "secretary_chat_send", context: "SecretaryComposer && Input" },
        { keystroke: "enter", action: "secretary_chat_send", context: "SecretaryComposer" },
        { keystroke: "cmd-enter", action: "secretary_chat_send", context: "SecretaryComposer && Input" },
        { keystroke: "cmd-enter", action: "secretary_chat_send", context: "SecretaryComposer" },
        { keystroke: "shift-enter", action: "secretary_chat_newline", context: "SecretaryComposer && Input" },
        { keystroke: "shift-enter", action: "secretary_chat_newline", context: "SecretaryComposer" },
      ]);
    } catch {}

    this.reload(cx, true);
    // Lightweight fallback refresh when window is visible (catches new conversation IDs or status updates).
    cx.timer.every(2500, cx => {
      if (window()?.visible) this.reload(cx, false);
    });
    cx.spawn(async cx => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.composer?.focus();
          cx.notify();
        }
      }
    });
  }

  async close() {
    try { this.watch?.cancel(); } catch {}
    try { this.presenceWatch?.cancel(); } catch {}
    this.watch = null;
    this.presenceWatch = null;
    try { this.composer?.release(); } catch {}
  }

  startPresenceWatch(dir, cx) {
    if (!dir || dir === this.watchedPresenceDir || checking()) return;
    try { this.presenceWatch?.cancel(); } catch {}
    this.watchedPresenceDir = dir;
    cx.spawn(async cx => {
      for (;;) {
        if (this.watchedPresenceDir !== dir) break;
        try {
          this.presenceWatch = watchFolder(dir);
          const changed = await this.presenceWatch;
          if (!Array.isArray(changed) || changed.length === 0) break;
          this.reload(cx, false);
        } catch {
          break;
        }
      }
    });
  }

  startWatch(dir, cx) {
    if (!dir || dir === this.watchedDir || checking()) return;
    try { this.watch?.cancel(); } catch {}
    this.watchedDir = dir;
    cx.spawn(async cx => {
      for (;;) {
        if (this.watchedDir !== dir) break;
        try {
          this.watch = watchFolder(dir);
          const changed = await this.watch;
          if (!Array.isArray(changed) || changed.length === 0) break;
          if (changed.some(p => p.endsWith("transcript.jsonl") || p.endsWith("transcript_full.jsonl") || p === dir)) {
            this.reload(cx, false);
          }
        } catch {
          if (this.watchedDir === dir) this.watchedDir = null;
          break;
        }
      }
    });
  }

  scrollToBottom(count) {
    if (count > 0) this.scroll.scroll_to_item(count - 1);
  }

  reload(cx, forceScroll = false) {
    if (checking() || this.loading) return;
    this.loading = true;
    const sec = findSecretaryTerminal();
    const args = ["--limit", "32", ...(sec?.address ? ["--terminal", sec.address] : [])];
    cx.spawn(async cx => {
      try {
        const res = await exec(`${home()}/.local/bin/sec-chat-feed`, args);
        if (res.code === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout);
          if (parsed?.ok) {
            const nextCid = parsed.conversation_id ?? null;
            const convSwitched = nextCid !== this.conversationId;
            if (convSwitched) {
              this.conversationId = nextCid;
              this.expanded.clear();
              this.optimistic = null;
              if (!parsed.logs_exists) {
                try { this.watch?.cancel(); } catch {}
                this.watch = null;
                this.watchedDir = null;
              }
            }

            const nextMsgs = Array.isArray(parsed.messages) ? parsed.messages : [];
            const last = nextMsgs[nextMsgs.length - 1];

            // Clear optimistic bubble once the real user message lands in transcript.
            if (this.optimistic && nextMsgs.some(m => m.kind === "user" && m.text.trim() === this.optimistic.text.trim())) {
              this.optimistic = null;
            }
            if (this.optimistic && Date.now() - this.optimistic.at > 15000) {
              this.optimistic = null;
            }

            this.messages = nextMsgs;
            this.runningBg = Array.isArray(parsed.running_bg) ? parsed.running_bg : [];
            this.turnActive = Boolean(parsed.turn_active);
            this.tokens = parsed.tokens ?? null;
            const sig = `${nextCid ?? ""}|${nextMsgs.length}|${last?.id ?? ""}|${last?.markdown?.length ?? last?.text?.length ?? 0}|${this.turnActive}|${this.runningBg.length}`;
            const changed = convSwitched || sig !== this.lastMsgSig;

            if (parsed.presence_dir && parsed.presence_dir !== this.watchedPresenceDir) {
              this.startPresenceWatch(parsed.presence_dir, cx);
            }
            if (parsed.logs_exists && parsed.logs_dir && parsed.logs_dir !== this.watchedDir) {
              this.logsDir = parsed.logs_dir;
              this.startWatch(parsed.logs_dir, cx);
            }

            if (changed || forceScroll) {
              this.lastMsgSig = sig;
              cx.notify();
              if (forceScroll || convSwitched || this.isNearBottom()) {
                cx.timer.after(30, cx => {
                  this.scrollToBottom(this.renderedCount());
                  cx.notify();
                });
              }
            }
          }
        }
      } catch {}
      this.loading = false;
    });
  }

  isNearBottom() {
    const off = this.scroll.offset()?.y ?? 0;
    const view = this.scroll.viewport_size()?.height ?? 0;
    const total = this.scroll.content_size()?.height ?? 0;
    if (view <= 0 || total <= view) return true;
    return off + view >= total - 80;
  }

  renderedCount() {
    const sec = findSecretaryTerminal();
    const isWorking = this.isActivelyWorking(sec);
    return this.messages.length + (this.optimistic ? 1 : 0) + (isWorking ? 1 : 0);
  }

  isActivelyWorking(sec) {
    if (this.optimistic) return true;
    if (!sec || sec.status !== "working") return false;
    const sched = shared("agents.scheduled")?.[sec.address];
    if (sched) return false;
    if (this.runningBg.length > 0) return this.turnActive;
    return true;
  }

  toggleExpand(id, cx) {
    if (this.expanded.has(id)) this.expanded.delete(id);
    else this.expanded.add(id);
    cx.notify();
  }

  copyReply(id, text, cx) {
    cx.write_to_clipboard(text);
    this.copiedId = id;
    cx.notify();
    cx.timer.after(1200, cx => {
      if (this.copiedId === id) {
        this.copiedId = null;
        cx.notify();
      }
    });
  }

  switchToTerminal() {
    run("layout.select", { stack: "secretary-body", child: "secretary-term" });
    const sec = findSecretaryTerminal();
    if (sec) run("pane.focus", { terminal: sec.address });
  }

  jumpToAgent(addr) {
    const ag = agents().find(a => a.address === addr);
    if (ag?.pane) {
      run("pane.focus", { pane: ag.pane });
      return;
    }
    const pane = panes().find(p => p.terminal === addr);
    if (pane) {
      run("pane.focus", { pane: pane.pane });
      return;
    }
    const term = terminals().find(t => t.address === addr && t.state === "live");
    if (term) run("terminal.peek", { terminal: addr });
  }

  interruptSecretary(cx) {
    const sec = findSecretaryTerminal();
    if (!sec || checking()) return;
    cx.spawn(async cx => {
      try { await hc(["interrupt", sec.address]); } catch {}
      this.reload(cx, false);
    });
  }

  insertNewline(cx) {
    const now = Date.now();
    if (now - this.lastShiftNl < 40) return;
    this.lastShiftNl = now;
    this.composer.replace("\n");
    cx.notify();
  }

  sendCurrent(cx) {
    if (checking() || this.sending) return;
    const text = (this.composer.value() ?? "").trim();
    if (!text) return;
    const sec = findSecretaryTerminal();
    if (!sec) return;
    if (sec.status === "blocked") {
      this.switchToTerminal();
      return;
    }

    const isClearCmd = /^\/?(?:clear|new)$/i.test(text);
    const isSlashCmd = isClearCmd || text.startsWith("/");
    const wireText = isClearCmd && !text.startsWith("/") ? `/${text.toLowerCase()}` : text;

    this.sending = true;
    this.composer.set_value("");
    if (isClearCmd) {
      // Immediately clear UI state; slash commands don't emit a USER_INPUT transcript entry.
      this.messages = [];
      this.runningBg = [];
      this.turnActive = false;
      this.tokens = null;
      this.optimistic = null;
      this.expanded.clear();
      this.lastMsgSig = "";
    } else if (!isSlashCmd) {
      this.optimistic = { text, at: Date.now() };
    }
    cx.notify();
    cx.timer.after(20, cx => {
      this.scrollToBottom(this.renderedCount());
      cx.notify();
    });

    cx.spawn(async cx => {
      try {
        const res = await hc(["send", sec.address, wireText]);
        if (res.code !== 0) {
          this.optimistic = null;
          this.composer.set_value(text);
        }
      } catch {
        this.optimistic = null;
        this.composer.set_value(text);
      }
      this.sending = false;
      cx.notify();
      cx.timer.after(450, cx => this.reload(cx, true));
      if (isSlashCmd) {
        cx.timer.after(1200, cx => this.reload(cx, true));
      }
    });
  }

  openMentionPicker() {
    const sec = findSecretaryTerminal();
    openOverlay({
      mod: "agent-mention",
      kind: "dialog",
      width: 480,
      height: 400,
      props: {
        sourcePane: null,
        sourceTerminal: sec?.address ?? null,
        viaHash: false,
        targetChat: true,
      },
    });
  }

  consumeSignals(cx) {
    if (checking()) return;
    const ins = shared("secretary.chatInsert");
    if (ins && ins.seq && ins.seq !== this.lastInsertSeq && ins.text) {
      this.lastInsertSeq = ins.seq;
      const text = ins.text;
      cx.timer.after(15, cx => {
        if (shared("secretary.chatInsert")?.seq === ins.seq) {
          setShared("secretary.chatInsert", null);
        }
        this.composer.focus();
        const cur = this.composer.value() ?? "";
        const prefix = cur && !cur.endsWith(" ") && !cur.endsWith("\n") ? " " : "";
        this.composer.replace(`${prefix}${text} `);
        cx.notify();
      });
    }
    const foc = shared("secretary.focusComposer");
    if (foc && foc !== this.lastFocusSeq) {
      this.lastFocusSeq = foc;
      cx.timer.after(35, () => this.composer?.focus());
    }
  }

  renderMessage(t, msg, liveAgentMap, secAddr) {
    if (msg.kind === "user") {
      return h_flex().id(msg.id).w_full().justify_end().pl(28)
        .child(
          v_flex().max_w(340).px(11).py(7).gap(2).rounded(12).rounded_br(4)
            .bg(withAlpha(t.accent, "20")).border(1).border_color(withAlpha(t.accent, "36"))
            .child(
              div().text_size(12.5).line_height("18px").text_color(t.foreground)
                .child(TextView.markdown(`tv-${msg.id}`, msg.text).selectable(true).raw_html(false)),
            )
            .when(Boolean(msg.time), el => el.child(
              h_flex().justify_end().child(div().text_size(9.5).text_color(t.dim).child(msg.time)),
            )),
        );
    }

    if (msg.kind === "agent_report") {
      const open = this.expanded.has(msg.id);
      const firstLine = (msg.text || "").split("\n").find(l => l.trim()) || "Agent 汇报";
      return v_flex().id(msg.id).w_full().rounded(8).bg(withAlpha(t.ansi6, "0e")).border(1).border_color(withAlpha(t.ansi6, "2e"))
        .child(
          h_flex().id(`hdr-${msg.id}`).h(28).px(9).gap(6).items_center().cursor_pointer().hover(s => s.bg(withAlpha(t.ansi6, "14")))
            .on_click((_e, cx) => this.toggleExpand(msg.id, cx))
            .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(10.5).flex_none().text_color(t.ansi6))
            .child(div().flex_none().text_size(10.5).font_semibold().text_color(t.ansi6).child(`来自 ${msg.from}`))
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(firstLine))
            .when(Boolean(msg.time), el => el.child(div().flex_none().text_size(9.5).text_color(t.dim).child(msg.time))),
        )
        .when(open, el => el.child(
          div().px(10).pb(8).pt(2).text_size(11.5).line_height("17px").text_color(t.muted)
            .child(TextView.markdown(`tv-${msg.id}`, msg.text).selectable(true).raw_html(false)),
        ));
    }

    if (msg.kind === "tools") {
      const open = this.expanded.has(msg.id);
      return v_flex().id(msg.id).w_full().gap(4)
        .child(
          h_flex().id(`tools-tog-${msg.id}`).h(22).px(6).gap(5).rounded(5).self_start().items_center().cursor_pointer()
            .text_size(11).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.muted))
            .on_click((_e, cx) => this.toggleExpand(msg.id, cx))
            .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(10).flex_none())
            .child(`执行了 ${msg.count} 步操作`),
        )
        .when(open, el => el.child(
          v_flex().ml(8).pl(8).py(3).gap(2).border_l(1.5).border_color(t.border)
            .children((msg.tools ?? []).map((label, i) =>
              div().id(`${msg.id}-t-${i}`).text_size(11).line_height("16px").text_color(t.dim).truncate().tooltip(label).child(`· ${label}`),
            )),
        ));
    }

    // Assistant Markdown reply
    const copied = this.copiedId === msg.id;
    const liveRefs = (msg.refs ?? []).filter(addr => addr !== secAddr && liveAgentMap.has(addr));
    return v_flex().id(msg.id).w_full().gap(5)
      .child(
        h_flex().items_center().justify_between().gap(6)
          .child(
            h_flex().items_center().gap(5)
              .child(svg("icons/agent.svg").size(12).flex_none().text_color(t.accent))
              .child(div().text_size(11).font_semibold().text_color(t.muted).child("秘书"))
              .when(Boolean(msg.time), el => el.child(div().text_size(10).text_color(t.dim).child(msg.time))),
          )
          .child(
            div().id(`copy-${msg.id}`).px(5).py(1).rounded(4).text_size(10).text_color(copied ? t.done : t.dim).cursor_pointer()
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.copyReply(msg.id, msg.markdown, cx))
              .child(copied ? "✓ 已复制" : "复制"),
          ),
      )
      .child(
        div().w_full().text_size(12.8).line_height("19px").text_color(t.foreground)
          .child(TextView.markdown(`tv-${msg.id}`, msg.markdown).selectable(true).raw_html(false)),
      )
      .when(liveRefs.length > 0, el => el.child(
        h_flex().flex_wrap().pt(2).gap(5)
          .children(liveRefs.map(addr => {
            const ag = liveAgentMap.get(addr);
            const name = ag?.tab_name && !/^\d+$/.test(ag.tab_name) ? ag.tab_name : (ag?.space_name || addr);
            return h_flex().id(`ref-${msg.id}-${addr}`).h(21).px(7).gap(4).rounded(5).items_center().cursor_pointer()
              .bg(withAlpha(t.foreground, "07")).border(1).border_color(t.border)
              .text_size(10.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip(`跳转到 ${addr} (${ag?.space_name ?? ""} / ${name})`)
              .on_click(() => this.jumpToAgent(addr))
              .child(div().text_color(t.accent).child("↗"))
              .child(div().max_w(130).truncate().child(name))
              .child(div().text_size(9.5).text_color(t.dim).child(addr));
          })),
      ));
  }

  render(cx) {
    const t = theme();
    this.consumeSignals(cx);

    const sec = findSecretaryTerminal();
    const secAddr = sec?.address ?? null;
    const isWorking = this.isActivelyWorking(sec);
    const isBlocked = sec?.status === "blocked";
    const liveAgentMap = new Map(agents().map(a => [a.address, a]));
    const draft = (this.composer.value() ?? "").trim();
    const canSend = Boolean(sec && draft && !this.sending);
    const tokLabel = formatTokens(this.tokens);

    const streamChildren = [
      ...this.messages.map(m => this.renderMessage(t, m, liveAgentMap, secAddr)),
      ...(this.optimistic ? [this.renderMessage(t, { id: "optimistic-user", kind: "user", text: this.optimistic.text, time: "发送中" }, liveAgentMap, secAddr)] : []),
      ...(isWorking ? [
        h_flex().id("sec-typing").w_full().py(4).gap(8).items_center()
          .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900))
          .child(div().flex_1().text_size(11.5).text_color(t.muted).child("秘书正在思考与执行…"))
          .child(
            div().id("sec-stop").px(6).py(2).rounded(4).bg(t.hover).text_size(10.5).text_color(t.muted).cursor_pointer()
              .hover(s => s.bg(withAlpha(t.blocked, "22")).text_color(t.blocked))
              .on_click((_e, cx) => this.interruptSecretary(cx))
              .child("停止"),
          ),
      ] : []),
    ];

    return v_flex()
      .id("secretary-chat")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.background)
      .on_key_down((e, cx) => {
        if (e.key === "enter" && e.modifiers?.shift) {
          this.insertNewline(cx);
          cx.stop_propagation();
          return;
        }
        if (e.key === "enter" && !e.modifiers?.alt) {
          this.sendCurrent(cx);
          cx.stop_propagation();
        }
      })
      // Chat message feed
      .child(
        v_flex()
          .id("sec-chat-feed")
          .flex_1()
          .min_h(0)
          .px(12)
          .py(12)
          .gap(12)
          .overflow_y_scrollbar()
          .mode("hover")
          .track_scroll(this.scroll)
          .when(streamChildren.length === 0, el => el.child(
            v_flex().py(32).px(12).gap(6).items_center()
              .child(svg("icons/agent.svg").size(22).text_color(t.dim))
              .child(div().text_size(13).font_medium().text_color(t.muted).child("秘书已就绪"))
              .child(div().text_size(11.5).text_color(t.dim).child("直接派活、提问当前界面，或点下方 # 引用其他 Agent")),
          ))
          .children(streamChildren),
      )
      // Blocked / permission alert banner
      .when(isBlocked, el => el.child(
        h_flex().id("sec-blocked-banner").flex_none().mx(10).mb(6).px(10).py(7).gap(8).rounded(8).items_center()
          .bg(withAlpha(t.blocked, "1c")).border(1).border_color(withAlpha(t.blocked, "55"))
          .child(div().size(7).rounded_full().flex_none().bg(t.blocked))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(sec?.report?.msg || "秘书正在等待你的确认"))
          .child(
            div().id("sec-go-term").px(8).py(3).rounded(5).bg(t.blocked).text_size(11).font_medium().text_color("#ffffff").cursor_pointer()
              .hover(s => s.opacity(0.9))
              .on_click(() => this.switchToTerminal())
              .child("切到终端处理"),
          ),
      ))
      // Composer dock
      .child(
        v_flex()
          .id("sec-composer-wrap")
          .key_context("SecretaryComposer")
          .on_action("secretary_chat_send", (_e, cx) => this.sendCurrent(cx))
          .on_action("secretary_chat_newline", (_e, cx) => this.insertNewline(cx))
          .flex_none()
          .mx(10)
          .mb(10)
          .mt(2)
          .p(8)
          .gap(6)
          .rounded(10)
          .bg(t.surface ?? withAlpha(t.foreground, "05"))
          .border(1)
          .border_color(t.border)
          .child(
            Textarea.new(this.composer)
              .w_full()
              .min_h(44)
              .text_size(12.5)
              .text_color(t.foreground),
          )
          .child(
            h_flex().items_center().justify_between().gap(6)
              .child(
                h_flex().items_center().gap(6).min_w(0)
                  .child(
                    h_flex().id("sec-chat-mention").h(22).px(7).gap(3).rounded(5).items_center().cursor_pointer()
                      .bg(t.hover).text_size(11).text_color(t.muted)
                      .hover(s => s.bg(t.selected).text_color(t.foreground))
                      .tooltip("选择并引用其他运行中的 Agent")
                      .on_click(() => this.openMentionPicker())
                      .child(div().font_semibold().text_color(t.accent).child("#"))
                      .child("引用"),
                  )
                  .when(this.runningBg.length > 0, el => el.child(
                    h_flex().h(20).px(6).gap(4).rounded(5).items_center().bg(withAlpha(t.ansi4, "16"))
                      .tooltip(`后台监听中: ${this.runningBg.join(", ")}`)
                      .child(svg("mods/workspace-chrome/clock.svg").size(10).text_color(t.ansi4))
                      .child(div().max_w(90).truncate().text_size(10).text_color(t.ansi4).child(`监听 ${this.runningBg[0]}`)),
                  ))
                  .when(this.runningBg.length === 0 && Boolean(tokLabel), el => el.child(
                    div().text_size(10).text_color(t.dim).child(tokLabel),
                  )),
              )
              .child(
                h_flex().items_center().gap(6).flex_none()
                  .child(div().text_size(10).text_color(t.dim).child("⇧↵ 换行"))
                  .child(
                    h_flex().id("sec-send-btn").h(24).px(10).rounded(6).items_center().justify_center()
                      .when(canSend, el => el.bg(t.accent).text_color(t.accent_foreground).cursor_pointer().hover(s => s.opacity(0.9)))
                      .when(!canSend, el => el.bg(t.raised).text_color(t.dim))
                      .text_size(11.5).font_medium()
                      .on_click((_e, cx) => { if (canSend) this.sendCurrent(cx); })
                      .child(this.sending ? "发送中…" : "发送"),
                  ),
              ),
          ),
      );
  }
}
