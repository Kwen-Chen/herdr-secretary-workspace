import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, machines, hc, run, shared, setShared, setAgentOrder, window, layoutOptions } from "herdr";
import { DEFAULT_COLOR, markFill } from "./spaces.js";
import { LOCAL_KEY, machineOf, machineKey, machineLabel, machineGlyph, machineTone, withAlpha } from "./machines.js";

const rank = { blocked: 5, done: 4, working: 3, scheduled: 2, idle: 1 };
const urgency = status => rank[status] ?? 0;
const sections = { blocked: "Needs you", done: "Done", working: "Working", scheduled: "Scheduled", idle: "Idle" };

export const AGENT_SORTS = [
  { id: "machine", label: "By machine", icon: "server" },
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];

export function agentSortMode() {
  const value = shared("agents.sort");
  return AGENT_SORTS.some(s => s.id === value) ? value : "machine";
}

export const groupedBySpace = () => agentSortMode() === "grouped";

// Detect when a "working" agent is actually idle at its prompt waiting only for
// scheduled cron/timer tasks (e.g. Antigravity cron/timer), rather than actively
// executing a turn or running a non-timer background command.
function detectScheduled(screen) {
  if (!screen) return null;
  const lines = screen.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const tail = lines.slice(-16);

  // Active turn indicators always mean genuinely working.
  const activeTurn = tail.some(l =>
    /\besc to (?:cancel|interrupt)\b/i.test(l)
    || /Press esc to interrupt/i.test(l)
    || /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣯⣷⣟⡿⢿⣻⣽⣾]\s+\S/.test(l)
  );
  if (activeTurn) return null;

  // Must be sitting at an idle prompt (not in the middle of generation).
  const idlePrompt = tail.some(l =>
    /\?\s*for shortcuts\b/i.test(l)
    || /\/\s*tasks\b/i.test(l)
  );
  if (!idlePrompt) return null;

  // Inspect Antigravity background task lines: "● [HH:MM:SS] ... running"
  const taskLines = tail.filter(l => /^[●•]\s+\[\d{2}:\d{2}:\d{2}\]\s+.+\brunning\b/i.test(l));
  if (taskLines.length > 0) {
    const isTimerOrCron = l => /\b(?:cron|timer|schedule)\s*\(/i.test(l)
      || /\b(?:cron|timer)\b.+\brunning\b/i.test(l);
    // If any running background task is NOT a cron/timer (e.g. a real shell job), stay "working".
    if (!taskLines.every(isTimerOrCron)) return null;
    const count = taskLines.length;
    const first = taskLines[0].replace(/^[●•]\s+\[\d{2}:\d{2}:\d{2}\]\s+/, "").replace(/\s+running$/i, "").trim();
    const label = count > 1 ? `${count} scheduled tasks` : (first || "scheduled task");
    return { count, label };
  }

  const explicit = tail.find(l => /\b(?:cron|timer)\s*\([^)]*\)\s*(?:running|waiting|scheduled)/i.test(l));
  if (explicit) return { count: 1, label: explicit.replace(/^[●•]\s*/, "").trim() };
  return null;
}

// Keep the same title rules as the shipped Agents list.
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
  const seen = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = counts.get(a.tab) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
    const label = tab ? ((tab.name === program || !tab.named || many) && telling ? live : tab.name) : a.title || a.program?.name || "";
    const detail = /^\d+$/.test(label) ? null : label;
    const key = JSON.stringify([machineOf(a.address), a.space_name, detail]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    labels.set(a.address, { label, detail, key });
  }
  for (const entry of labels.values()) {
    if (entry.detail === null && seen.get(entry.key) > 1) entry.detail = entry.label;
  }
  return labels;
}

function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

function machineBadge(t, machine, knownRemotes) {
  const tone = machineTone(t, machine, knownRemotes);
  return h_flex().h(17).px(5).gap(3).rounded(4).flex_none().items_center()
    .bg(withAlpha(tone, "1f")).border(1).border_color(withAlpha(tone, "4d"))
    .text_color(tone).text_size(10).font_medium()
    .child(svg(`mods/workspace-chrome/${machineGlyph(machine)}.svg`).size(9.5).flex_none().text_color(tone))
    .child(div().max_w(58).truncate().child(machineLabel(machine)));
}

function mark(t, status, compact = false, scheduledInfo = null) {
  if (status === "blocked") return h_flex().h(18).px(compact ? 4 : 6).flex_none().items_center().justify_center().rounded(5)
    .bg(withAlpha(t.blocked, "26")).text_color(t.blocked).text_size(10.5).font_semibold()
    .tooltip("Needs you")
    .child(compact ? "!" : "Needs you");
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.tooltip("Working").child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  if (status === "scheduled") {
    const tip = scheduledInfo?.label ? `Waiting on ${scheduledInfo.label}` : "Waiting on scheduled task";
    return slot.tooltip(tip).child(svg("mods/workspace-chrome/clock.svg").size(12).text_color(t.ansi4));
  }
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

// Agent address -> helpers folded (true) or shown (false), as the person last chose. Read fresh
// each time: several copies of this mod share the store, and none may write over another's click.
function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

function loadSet(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(value) ? value : []);
  } catch { return new Set(); }
}

const shortIdOf = addr => (typeof addr === "string" && addr.includes("/") ? addr.split("/").slice(1).join("/") : (addr ?? ""));

function formatSmartMention(sourceTerminal, targetAddress, spaceName, displayName) {
  const srcMachine = machineOf(sourceTerminal);
  const tgtMachine = machineOf(targetAddress);
  const shortId = shortIdOf(targetAddress);
  const parts = [];
  if (spaceName && spaceName !== displayName) parts.push(spaceName);
  if (displayName) parts.push(displayName);
  const desc = parts.join(" / ");
  if (!srcMachine) {
    return `[hc-agent: ${targetAddress}${desc ? ` (${desc})` : ""}]`;
  }
  if (tgtMachine === srcMachine) {
    return `[hc-agent: ${shortId}${desc ? ` (${desc})` : ""}]`;
  }
  const effective = tgtMachine ? targetAddress : `local:${shortId}`;
  const where = tgtMachine ? `on ${tgtMachine}` : "on local Mac";
  return `[hc-agent: ${effective}${desc ? ` (${desc})` : ""} | ${where}, cross-machine]`;
}

export class AgentList {
  constructor(cx, persist) {
    this.persist = persist;
    this.insertedAddr = null;
    this.confirmArchive = null;
    this.idleOpen = localStorage.getItem("idle.open") === "true";
    this.machineFilter = localStorage.getItem("agents.machineFilter") || "all";
    this.machineFolded = loadSet("agents.machineFolded");
    this.spaceFolded = loadSet("agents.spaceFolded");
    this.folded = new Set();
    this.pendingPins = new Map();
    this.writingPins = new Set();
    this.restoringPins = new Set();
    this.scheduled = (shared("agents.scheduled") && typeof shared("agents.scheduled") === "object")
      ? { ...shared("agents.scheduled") }
      : {};
    this.probing = false;
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};

    if (persist) {
      cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });
      cx.timer.every(4000, cx => { if (window()?.visible) this.probeScheduled(cx); });
      this.probeScheduled(cx);
    }
  }

  probeScheduled(cx) {
    if (!this.persist || this.probing) return;
    const working = agents().filter(a => a.status === "working");
    if (!working.length) {
      if (Object.keys(this.scheduled).length > 0) {
        this.scheduled = {};
        setShared("agents.scheduled", {});
        cx.notify();
      }
      return;
    }
    this.probing = true;
    cx.spawn(async cx => {
      try {
        const results = await Promise.all(working.map(async a => {
          try {
            const res = await hc(["read", "--lines", "0", a.address]);
            if (res.code !== 0) return [a.address, this.scheduled[a.address] ?? null];
            return [a.address, detectScheduled(res.stdout)];
          } catch {
            return [a.address, this.scheduled[a.address] ?? null];
          }
        }));
        const next = {};
        for (const [address, info] of results) {
          if (info) next[address] = info;
        }
        if (JSON.stringify(next) !== JSON.stringify(this.scheduled)) {
          this.scheduled = next;
          setShared("agents.scheduled", next);
          cx.notify();
        }
      } finally {
        this.probing = false;
      }
    });
  }

  displayStatus(agent) {
    if (agent.status === "working" && this.scheduled[agent.address]) return "scheduled";
    return agent.status;
  }

  setMachineFilter(key, cx) {
    this.machineFilter = key;
    if (this.persist) localStorage.setItem("agents.machineFilter", key);
    cx.notify();
  }

  toggleMachineFold(id, cx) {
    if (this.machineFolded.has(id)) this.machineFolded.delete(id);
    else this.machineFolded.add(id);
    if (this.persist) localStorage.setItem("agents.machineFolded", JSON.stringify([...this.machineFolded]));
    cx.notify();
  }

  toggleSpaceFold(id, cx) {
    if (this.spaceFolded.has(id)) this.spaceFolded.delete(id);
    else this.spaceFolded.add(id);
    if (this.persist) localStorage.setItem("agents.spaceFolded", JSON.stringify([...this.spaceFolded]));
    cx.notify();
  }

  restorePins(all) {
    const stored = localStorage.getItem("agents.pendingPins");
    if (!stored) return;
    let pins;
    try { pins = JSON.parse(stored); } catch { return; }
    if (!Array.isArray(pins) || !pins.length) return;

    const live = new Map(all.filter(terminal => terminal.state === "live").map(terminal => [terminal.address, terminal]));
    const pending = pins.filter(address => {
      if (typeof address !== "string" || !address) return false;
      const terminal = live.get(address);
      if (!terminal || terminal.labels?.["herdr.pinned"]) {
        this.restoringPins.delete(address);
        return !terminal;
      }
      if (!this.restoringPins.has(address)) {
        this.restoringPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length !== pins.length) localStorage.setItem("agents.pendingPins", JSON.stringify(pending));
  }

  togglePin(agent, cx) {
    const request = this.pendingPins.get(agent.address);
    this.writePin(agent.address, !(request?.visible ? request.pinned : agent.pinned), cx);
  }

  writePin(address, pinned, cx) {
    const request = { pinned, accepted: false, visible: true };
    this.pendingPins.set(address, request);
    this.hovered = null;
    cx.notify();
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      cx.notify();
    });

    if (this.writingPins.has(address)) return;
    this.writingPins.add(address);
    cx.spawn(async cx => {
      try {
        for (let next = this.pendingPins.get(address); next; next = this.pendingPins.get(address)) {
          let accepted = false;
          try {
            const result = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
            accepted = result.code === 0;
          } catch {}
          if (this.pendingPins.get(address) !== next) continue;
          if (accepted && next.visible) next.accepted = true;
          else this.pendingPins.delete(address);
          cx.notify();
          break;
        }
      } finally {
        this.writingPins.delete(address);
      }
    });
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const shown = this.displayStatus(a);
      const status = shown === "done" ? "idle" : shown;
      const previous = this.changed[a.address];
      if ((previous?.s ?? previous?.status) === status) continue;
      this.changed[a.address] = { s: status, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const addresses = new Set(list.map(a => a.address));
    for (const [address, entry] of Object.entries(this.changed)) {
      if (!addresses.has(address) && now - entry.at > 30 * 86400000) {
        delete this.changed[address];
      }
    }
    if (this.persist) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
      if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    }
    if (this.persist) localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  snapshot(rail) {
    const all = terminals();
    if (this.persist) this.restorePins(all);
    const list = agents().map(agent => {
      const request = this.pendingPins.get(agent.address);
      if (!request?.visible) return agent;
      if (request.accepted && agent.pinned === request.pinned) {
        this.pendingPins.delete(agent.address);
        return agent;
      }
      return { ...agent, pinned: request.pinned };
    });
    const listed = new Map(list.map(a => [a.address, this.displayStatus(a)]));
    const families = new Map();
    for (const k of all) {
      if (!k.parent || k.state !== "live") continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const tree = (parent, lead = []) => {
      const members = families.get(parent) ?? [];
      return members.flatMap((k, i) => {
        const last = i === members.length - 1;
        const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
        return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...tree(k.address, [...lead, last ? "" : "│"])];
      });
    };
    const helpers = new Map(list.map(a => [a.address, tree(a.address)]));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.map(k => k.terminal.address)));
    const effectiveStatus = a => [this.displayStatus(a), ...helpers.get(a.address).map(k => k.status === "done" ? "idle" : k.status)]
      .reduce((top, next) => urgency(next) > urgency(top) ? next : top, null);
    const now = Date.now();
    this.track(list, now);
    const top = list.filter(a => rail || a.pinned || !nested.has(a.address)).map(a => ({
      agent: a,
      machine: machineOf(a.address),
      state: effectiveStatus(a),
    }));

    const remoteSet = new Set();
    for (const m of machines()) if (m.name) remoteSet.add(m.name);
    for (const s of spaces()) if (s.machine) remoteSet.add(s.machine);
    for (const item of top) if (item.machine) remoteSet.add(item.machine);
    const knownRemotes = [...remoteSet].sort();

    const validKeys = new Set(["all", LOCAL_KEY, ...knownRemotes]);
    const activeFilter = validKeys.has(this.machineFilter) ? this.machineFilter : "all";

    return { list, listed, helpers, top, now, knownRemotes, activeFilter };
  }

  filterBar(t, snap) {
    const { top, knownRemotes, activeFilter } = snap;
    const stats = new Map();
    for (const item of top) {
      const key = machineKey(item.machine);
      const entry = stats.get(key) ?? { count: 0, urgent: null };
      entry.count += 1;
      if (urgency(item.state) > urgency(entry.urgent)) entry.urgent = item.state;
      stats.set(key, entry);
    }

    const totalUrgent = top.reduce((best, item) => urgency(item.state) > urgency(best) ? item.state : best, null);
    const options = [
      { key: "all", machine: undefined, label: "All", count: top.length, urgent: totalUrgent },
      { key: LOCAL_KEY, machine: null, label: "Local", ...(stats.get(LOCAL_KEY) ?? { count: 0, urgent: null }) },
      ...knownRemotes.map(name => ({
        key: name,
        machine: name,
        label: name,
        ...(stats.get(name) ?? { count: 0, urgent: null }),
      })),
    ];

    // Calm macOS-style segmented pill bar: subtle tray, only the active pill pops with a border.
    return h_flex().id("agent-machine-filters-wrap").flex_none().px(8).pt(1).pb(6)
      .child(h_flex().id("agent-machine-filters").w_full().flex_wrap().p(2).gap(2).rounded(8)
        .bg(withAlpha(t.foreground, "07")).border(1).border_color(withAlpha(t.border, "99"))
        .children(options.map(opt => {
          const selected = activeFilter === opt.key;
          const isAll = opt.key === "all";
          const tone = isAll ? t.foreground : machineTone(t, opt.machine, knownRemotes);
          const dotColor = opt.urgent === "blocked" ? t.blocked
            : opt.urgent === "working" ? t.working
            : opt.urgent === "done" ? t.done
            : opt.urgent === "scheduled" ? t.ansi4
            : null;
          return h_flex().id(`agent-filter-${opt.key}`).h(22).px(7).gap(4).rounded(6).flex_none().items_center()
            .text_size(11).cursor_pointer()
            .when(isAll && selected, el => el.bg(t.selected).text_color(t.foreground).font_medium())
            .when(isAll && !selected, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
            .when(!isAll && selected, el => el.bg(withAlpha(tone, "24")).border(1).border_color(withAlpha(tone, "66")).text_color(tone).font_medium())
            .when(!isAll && !selected, el => el.text_color(t.muted).hover(s => s.bg(withAlpha(tone, "14")).text_color(t.foreground)))
            .tooltip(isAll ? "Show agents on all machines" : `Show only ${opt.label} agents`)
            .on_click((_e, cx) => this.setMachineFilter(opt.key, cx))
            .when(!isAll, el => el.child(svg(`mods/workspace-chrome/${machineGlyph(opt.machine)}.svg`).size(10.5).flex_none().text_color(tone)))
            .child(div().max_w(70).truncate().child(opt.label))
            .when(opt.count > 0, el => el.child(div().text_size(10).text_color(selected && !isAll ? tone : t.dim).child(String(opt.count))))
            .when(!isAll && Boolean(dotColor), el => el.child(div().size(5).rounded_full().flex_none().bg(dotColor)));
        })));
  }

  insertMention(address, spaceName, displayName, cx) {
    const f = focused();
    const srcTerm = f?.shown ?? f?.terminal ?? null;
    const text = formatSmartMention(srcTerm, address, spaceName, displayName);
    setShared("agent.pendingPaste", {
      text,
      pane: f?.pane ?? null,
      terminal: srcTerm,
      seq: Date.now() + Math.random(),
    });
    this.insertedAddr = address;
    cx.notify();
    cx.timer.after(1000, cx => {
      if (this.insertedAddr === address) {
        this.insertedAddr = null;
        cx.notify();
      }
    });
  }

  archiveAgent(a, shownStatus, cx) {
    const busy = shownStatus === "working" || shownStatus === "blocked";
    if (busy && this.confirmArchive !== a.address) {
      this.confirmArchive = a.address;
      cx.notify();
      cx.timer.after(3000, cx => {
        if (this.confirmArchive === a.address) {
          this.confirmArchive = null;
          cx.notify();
        }
      });
      return;
    }
    this.confirmArchive = null;
    const sameTabPanes = panes().filter(p => p.tab === a.tab);
    if (sameTabPanes.length <= 1 && a.tab) {
      run("tab.close", { id: a.tab });
    } else if (a.pane) {
      run("pane.close", { pane: a.pane });
    } else {
      run("terminal.kill", { terminal: a.address });
    }
  }

  archiveSubAgent(k, status, cx) {
    const busy = status === "working" || status === "blocked";
    if (busy && this.confirmArchive !== k.address) {
      this.confirmArchive = k.address;
      cx.notify();
      cx.timer.after(3000, cx => {
        if (this.confirmArchive === k.address) {
          this.confirmArchive = null;
          cx.notify();
        }
      });
      return;
    }
    this.confirmArchive = null;
    const pane = panes().find(p => p.terminal === k.address);
    if (pane) {
      const sameTabPanes = panes().filter(p => p.tab === pane.tab);
      if (sameTabPanes.length <= 1 && pane.tab) run("tab.close", { id: pane.tab });
      else run("pane.close", { pane: pane.pane });
    } else {
      run("terminal.kill", { terminal: k.address });
    }
  }

  row(t, a, { label, detail }, members, now, opts) {
    const { showBadge, showSpace, indented, folded, forced, knownRemotes, compactMark } = opts;
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      cx.notify();
    };
    const shownStatus = this.displayStatus(a);
    const schedInfo = shownStatus === "scheduled" ? this.scheduled[a.address] : null;
    const duration = age(now - this.changed[a.address].at);
    const machine = machineOf(a.address);
    const tone = machineTone(t, machine, knownRemotes);
    const pic = appIcon(a.program, indented ? 14 : 15, t);
    const displayName = detail ?? (/^\d+$/.test(label) ? a.program?.name || label : label);
    const primary = showSpace ? (a.space_name || label) : displayName;
    const secondary = showSpace ? detail : null;
    const helperStatus = members.reduce((top, kid) => urgency(kid.status) > urgency(top) ? kid.status : top, null);
    const activeText = a.focused || shownStatus === "working" || shownStatus === "blocked" || shownStatus === "done";
    const isInserted = this.insertedAddr === a.address;
    const isHovered = this.hovered === a.address;
    const confirming = this.confirmArchive === a.address;
    const busy = shownStatus === "working" || shownStatus === "blocked";

    return h_flex().id(`agent-${a.address}`).h(indented ? 26 : 29)
      .pl(indented ? 10 : 8).pr(8).gap(5).rounded(6).flex_none().items_center()
      .when(a.focused, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).cursor_pointer()
      .tooltip([
        `[${machineLabel(machine)} · ${a.address}]`,
        a.space_name,
        detail,
        schedInfo ? `Waiting on ${schedInfo.label}` : null,
      ].filter(Boolean).join(" · "))
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else {
          if (this.hovered === a.address) this.hovered = null;
          if (this.confirmArchive === a.address) this.confirmArchive = null;
        }
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .when(showBadge, el => el.child(div().w(2).h(13).rounded_full().flex_none().bg(withAlpha(tone, a.focused ? "ff" : "88"))))
      .when(Boolean(pic), el => el.child(div().id(`agent-icon-${a.address}`).flex_none().child(pic)
        .when(members.length > 0 && !forced, icon => icon.on_click(toggle))))
      .child(h_flex().flex_1().min_w(0).items_center().gap(4)
        .child(div().min_w(0)
          .when(Boolean(secondary), el => el.max_w(showBadge ? 84 : 112))
          .truncate()
          .text_size(indented ? 12.5 : 13)
          .text_color(activeText ? t.foreground : t.muted)
          .child(primary))
        .when(Boolean(secondary), el => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(`· ${secondary}`))))
      .when(showBadge, el => el.child(machineBadge(t, machine, knownRemotes)))
      .when(members.length > 0, el => el.child(h_flex().id(`helper-fold-${a.address}`).gap(2).flex_none().items_center()
        .text_size(11.5).text_color(folded ? (helperStatus === "scheduled" ? t.ansi4 : t[helperStatus] ?? t.dim) : t.dim)
        .when(!forced, btn => btn.h(18).px(3).rounded(4).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(toggle).tooltip(folded ? "Show helpers" : "Hide helpers"))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))
        .when(folded, btn => btn.child(String(members.length)))))
      .when(isHovered, el => el.child(
        h_flex().id(`mention-btn-${a.address}`).h(18).px(5).rounded(4).flex_none().items_center().justify_center()
          .bg(isInserted ? withAlpha(t.done, "24") : withAlpha(t.accent, "1f"))
          .text_size(11).font_semibold().text_color(isInserted ? t.done : t.accent).cursor_pointer()
          .hover(s => s.bg(withAlpha(t.accent, "36")))
          .tooltip(isInserted ? "已插入当前输入框" : `将 ${a.address} 插入当前输入框`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.insertMention(a.address, a.space_name, displayName, cx); })
          .child(isInserted ? "✓" : "#"),
      ))
      .when(isHovered, el => el.child(
        div().id(`pin-${a.address}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(a.pinned ? "Unpin" : "Pin to the top")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.togglePin(a, cx);
          })
          .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(13))))
      .when(isHovered, el => el.child(
        h_flex().id(`archive-${a.address}`).flex_none().items_center().justify_center().rounded(4).cursor_pointer()
          .when(confirming, btn => btn.h(18).px(5).bg(withAlpha(t.blocked, "28")).text_size(10.5).font_semibold().text_color(t.blocked))
          .when(!confirming, btn => btn.p(2).text_color(t.dim).hover(s => s.bg(withAlpha(t.blocked, "1f")).text_color(t.blocked)))
          .tooltip(confirming ? "再次点击确认关闭并结束进程" : (busy ? "归档并关闭（运行中，需再点一次确认）" : "归档（关闭并结束进程）"))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.archiveAgent(a, shownStatus, cx);
          })
          .child(confirming ? "确认" : svg("mods/workspace-chrome/archive.svg").size(13))))
      .when(!isHovered, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration)))
      .child(mark(t, shownStatus, compactMark, schedInfo));
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed, compact, extraIndent = 0) {
    const pic = appIcon(k.program, 13, t);
    const isHovered = this.hovered === k.address;
    const isInserted = this.insertedAddr === k.address;
    const confirming = this.confirmArchive === k.address;
    const busy = status === "working" || status === "blocked";
    const displayName = k.name || k.template || k.program?.name || k.address;
    return h_flex().id(`helper-${parent}-${k.address}`).h(24).pl(24 + extraIndent).pr(8).gap(4).rounded(6).flex_none().items_center()
      .when(k.address === shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .tooltip(`${k.address} · ${displayName}`)
      .on_hover((over, cx) => {
        if (over) this.hovered = k.address;
        else {
          if (this.hovered === k.address) this.hovered = null;
          if (this.confirmArchive === k.address) this.confirmArchive = null;
        }
        cx.notify();
      })
      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(16).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(3).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(k.address === shown ? t.foreground : t.muted).child(displayName))
      .when(isHovered, el => el.child(
        h_flex().id(`helper-mention-${parent}-${k.address}`).h(16).px(4).rounded(4).flex_none().items_center().justify_center()
          .bg(isInserted ? withAlpha(t.done, "24") : withAlpha(t.accent, "1f"))
          .text_size(10).font_semibold().text_color(isInserted ? t.done : t.accent).cursor_pointer()
          .hover(s => s.bg(withAlpha(t.accent, "36")))
          .tooltip(isInserted ? "已插入当前输入框" : `将 ${k.address} 插入当前输入框`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.insertMention(k.address, "", displayName, cx); })
          .child(isInserted ? "✓" : "#"),
      ))
      .when(isHovered, el => el.child(
        h_flex().id(`helper-archive-${parent}-${k.address}`).flex_none().items_center().justify_center().rounded(4).cursor_pointer()
          .when(confirming, btn => btn.h(16).px(4).bg(withAlpha(t.blocked, "28")).text_size(10).font_semibold().text_color(t.blocked))
          .when(!confirming, btn => btn.p(1.5).text_color(t.dim).hover(s => s.bg(withAlpha(t.blocked, "1f")).text_color(t.blocked)))
          .tooltip(confirming ? "再次点击确认结束子 Agent" : (busy ? "归档并结束（运行中，需再点一次确认）" : "归档（关闭并结束进程）"))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.archiveSubAgent(k, status, cx); })
          .child(confirming ? "确认" : svg("mods/workspace-chrome/archive.svg").size(12)),
      ))
      .child(mark(t, status, compact, status === "scheduled" ? this.scheduled[k.address] : null));
  }

  rows(t, rail, snap = this.snapshot(rail)) {
    const { listed, helpers, top, now, knownRemotes, activeFilter } = snap;
    const mode = agentSortMode();
    const byUrgency = (a, b) => urgency(b.state) - urgency(a.state)
      || this.changed[b.agent.address].at - this.changed[a.agent.address].at
      || b.agent.seq - a.agent.seq;

    const visible = activeFilter === "all" || rail
      ? top
      : top.filter(item => machineKey(item.machine) === activeFilter);

    const pinned = visible.filter(item => item.agent.pinned);
    const rest = visible.filter(item => !item.agent.pinned);

    if (mode === "priority" || mode === "machine") {
      pinned.sort(byUrgency);
      rest.sort(byUrgency);
    }

    const spaceOrder = new Map(spaces().map((s, idx) => [s.id, idx]));
    const spaceColors = shared("space.colors") ?? {};
    const groups = [];
    if (pinned.length) groups.push({ kind: "pinned", id: "pinned", label: "Pinned", members: pinned });

    if (mode === "machine") {
      const byMachine = new Map();
      for (const item of rest) {
        const key = machineKey(item.machine);
        if (!byMachine.has(key)) byMachine.set(key, { machine: item.machine, members: [] });
        byMachine.get(key).members.push(item);
      }
      for (const key of [LOCAL_KEY, ...knownRemotes]) {
        const bucket = byMachine.get(key);
        if (!bucket?.members.length) continue;

        const bySpace = new Map();
        for (const item of bucket.members) {
          const sid = item.agent.space;
          if (!bySpace.has(sid)) bySpace.set(sid, { id: sid, name: item.agent.space_name, members: [] });
          bySpace.get(sid).members.push(item);
        }
        const subGroups = [...bySpace.values()].map(sg => {
          sg.members.sort(byUrgency);
          sg.topUrgency = sg.members.reduce((best, m) => Math.max(best, urgency(m.state)), 0);
          return sg;
        });
        // Spaces with actively working/urgent agents float above scheduled, which float above idle.
        subGroups.sort((a, b) => (b.topUrgency > 1 ? b.topUrgency : 0) - (a.topUrgency > 1 ? a.topUrgency : 0)
          || (spaceOrder.get(a.id) ?? 999) - (spaceOrder.get(b.id) ?? 999));

        const orderedMembers = subGroups.flatMap(sg => sg.members);
        groups.push({
          kind: "machine",
          id: `machine-${key}`,
          machine: bucket.machine,
          label: machineLabel(bucket.machine),
          members: orderedMembers,
          subGroups,
        });
      }
    } else if (mode === "priority") {
      for (const item of rest) {
        const section = item.state ?? "idle";
        const id = `status-${section}`;
        if (groups.at(-1)?.id === id) groups.at(-1).members.push(item);
        else groups.push({ kind: "status", id, label: sections[section], state: section, members: [item] });
      }
    } else {
      for (const item of rest) {
        const id = `space-${item.agent.space}`;
        if (groups.at(-1)?.id === id) groups.at(-1).members.push(item);
        else groups.push({ kind: "space", id, spaceId: item.agent.space, label: item.agent.space_name, machine: item.machine, members: [item] });
      }
    }

    const ordered = groups.flatMap(group => group.members);
    setAgentOrder(ordered.map(({ agent }) => agent.address));

    // Narrow rail: fixed cell centered in the rail with a crisp machine color bar on the left.
    if (rail) return ordered.map(({ agent: a, machine }, i) => {
      const tone = machineTone(t, machine, knownRemotes);
      const shownStatus = this.displayStatus(a);
      const schedInfo = shownStatus === "scheduled" ? this.scheduled[a.address] : null;
      return h_flex().flex_none().justify_center().child(h_flex().id(`agent-${a.address}`).w(40).h(26).px(2).gap(3)
        .rounded(6).flex_none().items_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .tooltip(`[${machineLabel(machine)}] ${a.space_name} · ${a.tab_name}${schedInfo ? ` · Waiting on ${schedInfo.label}` : ""}`)
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .child(div().w(2).h(12).rounded_full().flex_none().bg(tone))
        .child(h_flex().flex_1().min_w(0).justify_end().child(appIcon(a.program, 15, t) ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
        .child(mark(t, shownStatus, true, schedInfo)));
    });

    if (!ordered.length && activeFilter !== "all") {
      const label = activeFilter === LOCAL_KEY ? "Local" : activeFilter;
      return [div().px(10).py(8).text_size(12).text_color(t.dim).child(`No active agents on ${label}.`)];
    }

    const titles = labelsFor(ordered.map(({ agent }) => agent));
    const shown = focused()?.agent;
    const choices = helperChoices();

    const renderAgentWithKids = (a, rowOpts, extraIndent = 0) => {
      const kids = helpers.get(a.address);
      const forced = kids.some(k => k.status === "blocked");
      const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
      return [
        this.row(t, a, titles.get(a.address), kids, now, { ...rowOpts, folded, forced, knownRemotes }),
        ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, rowOpts.compactMark, extraIndent))),
      ];
    };

    return groups.flatMap((group, groupIndex) => {
      const { kind, id, label, members, state, machine, subGroups, spaceId } = group;

      if (kind === "machine") {
        const tone = machineTone(t, machine, knownRemotes);
        const open = !this.machineFolded.has(id);
        const blockedCount = members.filter(m => m.state === "blocked").length;
        const workingCount = members.filter(m => m.state === "working").length;
        const scheduledCount = members.filter(m => m.state === "scheduled").length;
        const header = h_flex().id(`agent-section-${id}`).mt(groupIndex === 0 ? 0 : 8).mb(2).h(26).px(8).gap(6).flex_none().items_center()
          .rounded(7).bg(withAlpha(tone, "14")).border(1).border_color(withAlpha(tone, "33"))
          .hover(s => s.bg(withAlpha(tone, "20"))).cursor_pointer()
          .on_click((_e, cx) => this.toggleMachineFold(id, cx))
          .child(svg(`mods/workspace-chrome/${machineGlyph(machine)}.svg`).size(12).flex_none().text_color(tone))
          .child(div().text_size(11.5).font_semibold().text_color(tone).truncate().child(label))
          .child(div().text_size(11).text_color(t.dim).child(String(members.length)))
          .child(div().flex_1())
          .when(blockedCount > 0, el => el.child(h_flex().h(17).px(5).rounded(4).items_center().bg(withAlpha(t.blocked, "24")).text_size(10).font_semibold().text_color(t.blocked).child(`${blockedCount} needs you`)))
          .when(blockedCount === 0 && workingCount > 0, el => el.child(h_flex().gap(4).items_center().text_size(10.5).text_color(t.working)
            .child(svg("mods/workspace-chrome/spinner.svg").size(10).text_color(t.working).spin(900))
            .child(`${workingCount} working`)))
          .when(blockedCount === 0 && workingCount === 0 && scheduledCount > 0, el => el.child(h_flex().gap(4).items_center().text_size(10.5).text_color(t.ansi4)
            .tooltip("Waiting on scheduled cron/timer tasks")
            .child(svg("mods/workspace-chrome/clock.svg").size(10).text_color(t.ansi4))
            .child(`${scheduledCount} scheduled`)))
          .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).text_color(t.dim));

        if (!open) return [header];

        const useSpaceSubGroups = subGroups.length > 1 || (subGroups[0]?.members.length ?? 0) > 1;
        const bodyItems = useSpaceSubGroups
          ? subGroups.flatMap((sg, sgIdx) => {
              const sgKey = `space-${sg.id}`;
              const sgOpen = !this.spaceFolded.has(sgKey);
              const dotFill = markFill(t, spaceColors[sg.id] ?? DEFAULT_COLOR);
              const sgTop = sg.members.reduce((best, m) => urgency(m.state) > urgency(best) ? m.state : best, null);
              const subHeader = h_flex().id(`agent-subspace-${sg.id}`).mt(sgIdx === 0 ? 1 : 4).h(22).pl(6).pr(8).gap(6).flex_none().items_center()
                .rounded(5).hover(s => s.bg(t.hover)).cursor_pointer()
                .on_click((_e, cx) => this.toggleSpaceFold(sgKey, cx))
                .child(div().size(6).rounded_full().flex_none().bg(dotFill))
                .child(div().text_size(11).font_medium().text_color(t.muted).truncate().child(sg.name))
                .child(div().text_size(10.5).text_color(t.dim).child(String(sg.members.length)))
                .child(div().flex_1())
                .when(!sgOpen && sgTop && sgTop !== "idle", el => el.child(mark(t, sgTop, true)))
                .when(!sgOpen, el => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(11).text_color(t.dim)));

              return [
                subHeader,
                ...(sgOpen ? sg.members.flatMap(({ agent: a }) =>
                  renderAgentWithKids(a, { showBadge: false, showSpace: false, indented: true, compactMark: true }, 6)) : []),
              ];
            })
          : members.flatMap(({ agent: a }) =>
              renderAgentWithKids(a, { showBadge: false, showSpace: true, indented: false, compactMark: true }, 0));

        const body = v_flex().id(`agent-machine-body-${id}`).ml(9).pl(4).border_l(1.5).border_color(withAlpha(tone, "30")).gap(1)
          .children(bodyItems);
        return [header, body];
      }

      // Priority / Grouped by space / Pinned sections
      const idle = kind === "status" && state === "idle";
      const open = idle ? this.idleOpen : !this.folded.has(id);
      const topStatus = members.reduce((best, m) => urgency(m.state) > urgency(best) ? m.state : best, null);
      const headerColor = idle ? t.muted : state === "scheduled" ? t.ansi4 : t[state] ?? t.dim;
      const header = h_flex().id(`agent-section-${id}`).mt(groupIndex === 0 ? 0 : 4).h(26).px(8).gap(6).flex_none().items_center().text_size(11.5)
        .text_color(headerColor)
        .when(kind === "space", el => el.child(div().size(6).rounded_full().flex_none().bg(markFill(t, spaceColors[spaceId] ?? DEFAULT_COLOR))))
        .when(kind === "status" && state === "scheduled", el => el.child(svg("mods/workspace-chrome/clock.svg").size(11.5).flex_none().text_color(t.ansi4)))
        .child(div().font_medium().truncate().child(label))
        .when(kind === "space", el => el.child(machineBadge(t, machine, knownRemotes)))
        .when(kind === "status" || !open, el => el.child(div().text_color(t.dim).child(String(members.length))))
        .rounded(7).hover(s => s.bg(t.hover)).cursor_pointer()
        .on_click((_e, cx) => {
          if (idle) {
            this.idleOpen = !open;
            if (this.persist) localStorage.setItem("idle.open", String(this.idleOpen));
          } else if (open) this.folded.add(id);
          else this.folded.delete(id);
          cx.notify();
        })
        .child(div().flex_1())
        .when(!open && kind === "space" && topStatus && topStatus !== "idle", el => el.child(mark(t, topStatus, true)))
        .when(!open || idle, el => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(13).text_color(t.dim)));

      const showBadge = kind === "status" || kind === "pinned";
      const showSpace = kind !== "space";
      return [
        header,
        ...(open ? members.flatMap(({ agent: a }) =>
          renderAgentWithKids(a, { showBadge, showSpace, indented: false, compactMark: kind !== "space" }, 0)) : []),
      ];
    });
  }
}
