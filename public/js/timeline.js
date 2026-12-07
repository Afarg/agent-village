// Timeline of the report monitor (docs/design/18-timeline-and-navigation.md §4):
// agents down the side (grouped by room), time across, one bar per context
// (one subagent run). Clicking a bar shows that run's reports underneath.
import { store } from "./store.js";
import { agentGroups } from "./hud.js";
import { escapeHtml, contextBlockHtml, contextForDisplay, fmtWhen, fmtDuration, jumpTo } from "./contexts.js";
import { isShownUnread } from "./unread.js";

const RANGE_KEY = "agentVillage.timelineRange";
const RANGES = ["today", "24h", "7d"];
const LABEL_W = 170; // px, same as --tl-label in style.css
const MIN_BAR = 8; // px: a run of a few seconds must still be clickable
const TICK_W = 64; // px: a label closer than this to the right edge goes left of its line
const MARK_GAP = 14; // px: marks of one kind closer than this are drawn once
const REFRESH_MS = 30000;
const FETCH_DELAY_MS = 400;
const HOUR = 3600000;
const WEEKDAY = ["日", "月", "火", "水", "木", "金", "土"];

let active = false;
let range = "today";
let agentFilter = "";
let data = null; // [{ agentId, contexts }] for the fetched range
let error = null;
let fetchToken = 0;
let fetchTimer = null;
let selected = new Set(); // first-report seq of each context shown in the detail

const keyOf = (ctx) => ctx.reports[0].seq;

// ---------------------------------------------------------------- range ---
// Local calendar days (Date handles days that are not 24h long).
function rangeWindow(now = new Date()) {
  const day = (offset) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime();
  if (range === "24h") return { from: now.getTime() - 24 * HOUR, to: now.getTime() };
  if (range === "7d") return { from: day(-6), to: day(1) };
  return { from: day(0), to: day(1) };
}

function ticks({ from, to }, trackW) {
  const out = [];
  const d = new Date(from);
  if (range === "7d") {
    for (d.setHours(0, 0, 0, 0); d.getTime() < to; d.setDate(d.getDate() + 1)) {
      out.push({ t: d.getTime(), label: `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAY[d.getDay()]})` });
    }
    return out;
  }
  const step = trackW < 520 ? 6 : 3;
  d.setMinutes(0, 0, 0);
  d.setHours(Math.floor(d.getHours() / step) * step);
  for (; d.getTime() < to; d.setHours(d.getHours() + step)) {
    if (d.getTime() < from) continue;
    const midnight = range === "24h" && d.getHours() === 0;
    out.push({ t: d.getTime(), label: midnight ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getHours()}:00` });
  }
  return out;
}

// ----------------------------------------------------------------- bars ---
function endOf(ctx, now) {
  if (ctx.state === "running") return now;
  return Date.parse(ctx.reports[ctx.reports.length - 1].ts);
}

// Runs that really overlap in time go to separate lanes. Runs that only touch
// because of the minimum bar width are merged into one "N回" bar instead.
function layoutBars(contexts, win, trackW, now) {
  const px = (t) => ((Math.min(Math.max(t, win.from), win.to) - win.from) / (win.to - win.from)) * trackW;
  const lanes = [];
  for (const ctx of contexts) {
    const start = Date.parse(ctx.startedAt);
    const end = Math.max(start, endOf(ctx, now));
    if (end < win.from || start > win.to) continue;
    let lane = lanes.find((l) => l.end <= start);
    if (!lane) lanes.push((lane = { end: 0, bars: [] }));
    lane.end = end;
    const left = Math.min(px(start), trackW - MIN_BAR);
    const right = Math.max(px(end), left + MIN_BAR);
    const prev = lane.bars[lane.bars.length - 1];
    if (prev && left < prev.right + 1) {
      prev.items.push(ctx);
      prev.right = Math.max(prev.right, right);
      prev.end = end;
    } else lane.bars.push({ items: [ctx], left, right, start, end });
  }
  return { lanes, px };
}

function barState(items) {
  if (items.some((c) => c.reports.some((r) => r.level === "error"))) return "error";
  if (items.some((c) => c.state === "running")) return "running";
  return items.every((c) => c.state === "done") ? "done" : "unknown";
}

const isPermission = (r) => r.level === "warn" && r.text.startsWith("許可待ち");
const STATE_LABEL = { done: "完了", running: "作業中", unknown: "終了の記録なし", error: "エラーあり" };

function barHtml(bar, win, px, name) {
  const { items } = bar;
  const reports = items.flatMap((c) => c.reports);
  const state = barState(items);
  const waits = reports.filter(isPermission);
  const alerts = reports.filter((r) => r.level === "error" || (r.level === "warn" && !isPermission(r)));
  const span = state === "unknown" ? "" : `（${fmtDuration(bar.end - bar.start)}）`;
  const title = [
    name,
    items.length > 1 ? `${fmtWhen(bar.start)} から ${items.length}回の作業` : `${fmtWhen(bar.start)} 開始${span}`,
    STATE_LABEL[state],
    waits.length ? `🔒 許可待ち ${waits.length}回` : "",
    alerts.length ? `⚠ 警告・エラー ${alerts.length}件` : "",
  ]
    .filter(Boolean)
    .join(" ・ ");
  const marks = [
    ["🔒", waits],
    ["⚠", alerts],
  ]
    .map(([icon, list]) => {
      let last = -Infinity;
      return list
        .map((r) => {
          const t = Date.parse(r.ts);
          if (t < win.from || t > win.to) return "";
          const x = px(t) - bar.left;
          if (x - last < MARK_GAP) return "";
          last = x;
          return `<span class="tl-mark" style="left:${x.toFixed(1)}px">${icon}</span>`;
        })
        .join("");
    })
    .join("");
  const width = bar.right - bar.left;
  const isSel = items.some((c) => selected.has(keyOf(c)));
  return `<button type="button" class="tl-bar ${state}${bar.start < win.from ? " cut" : ""}${isSel ? " selected" : ""}" aria-pressed="${isSel}"
      data-keys="${items.map(keyOf).join(",")}" style="left:${bar.left.toFixed(1)}px;width:${width.toFixed(1)}px"
      title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${items.length > 1 && width >= 28 ? `<span class="tl-n">${items.length}回</span>` : ""}${marks}</button>`;
}

// --------------------------------------------------------------- render ---
function shownAgents() {
  return (data || [])
    .filter((a) => !agentFilter || a.agentId === agentFilter)
    .map((a) => ({ ...a, contexts: a.contexts.map((c) => contextForDisplay(c, store.getAgent(a.agentId))) }));
}

// Same rooms and order as the office's agent list; reports of agents whose
// definition is gone come last.
function groupsOf(rows) {
  const byId = new Map(rows.map((r) => [r.agentId, r]));
  const groups = [];
  for (const g of agentGroups()) {
    const list = g.agents.filter((a) => byId.has(a.agentId)).map((a) => ({ ...byId.get(a.agentId), name: a.displayName, known: true }));
    list.forEach((a) => byId.delete(a.agentId));
    if (list.length) groups.push({ label: g.label, list });
  }
  if (byId.size) groups.push({ label: "今はいないエージェント", list: [...byId.values()].map((a) => ({ ...a, name: a.agentId, known: false })) });
  return groups;
}

function render() {
  if (!active) return;
  const chart = document.getElementById("timeline-chart");
  if (!data) {
    chart.innerHTML = `<p class="hint">${error ? `読み込みに失敗しました: ${escapeHtml(error)}` : "読み込み中…"}</p>`;
    return;
  }
  const now = Date.now();
  const win = rangeWindow(new Date(now));
  const cs = getComputedStyle(chart);
  const trackW = Math.max(240, Math.floor(chart.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - LABEL_W));

  let shown = 0;
  const body = groupsOf(shownAgents())
    .map((g) => {
      const rows = g.list
        .map((a) => {
          const { lanes, px } = layoutBars(a.contexts, win, trackW, now);
          if (!lanes.length) return "";
          shown++;
          const label = a.known
            ? `<button type="button" class="tl-name" data-agent-id="${escapeHtml(a.agentId)}" title="${escapeHtml(a.name)} の詳細をオフィス画面で見る">${escapeHtml(a.name)}</button>`
            : `<span class="tl-name" title="${escapeHtml(a.name)}">${escapeHtml(a.name)}</span>`;
          return `<div class="tl-row" data-agent-id="${escapeHtml(a.agentId)}">${label}<div class="tl-track">${lanes
            .map((l) => `<div class="tl-lane">${l.bars.map((b) => barHtml(b, win, px, a.name)).join("")}</div>`)
            .join("")}</div></div>`;
        })
        .join("");
      return rows ? `<div class="tl-group">${escapeHtml(g.label)}</div>${rows}` : "";
    })
    .join("");

  const at = (t) => (((t - win.from) / (win.to - win.from)) * trackW).toFixed(1);
  const tickList = ticks(win, trackW);
  const focusKeys = document.activeElement?.closest?.("#timeline-chart .tl-bar")?.dataset.keys;
  const { scrollTop } = chart;
  chart.innerHTML = `<div class="tl" style="width:${LABEL_W + trackW}px">
      <div class="tl-axis">${tickList.map((k) => `<span${trackW - at(k.t) < TICK_W ? ' class="end"' : ""} style="left:${at(k.t)}px">${k.label}</span>`).join("")}</div>
      <div class="tl-body">
        <div class="tl-grid" aria-hidden="true">${tickList.map((k) => `<i style="left:${at(k.t)}px"></i>`).join("")}<i class="now" style="left:${at(now)}px"></i></div>
        ${body}
      </div>
    </div>
    ${shown ? "" : '<p class="hint tl-empty">この期間の作業の記録はありません</p>'}`;
  chart.scrollTop = scrollTop;
  if (focusKeys) {
    const first = focusKeys.split(",")[0];
    [...chart.querySelectorAll(".tl-bar")].find((b) => b.dataset.keys.split(",").includes(first))?.focus({ preventScroll: true });
  }
  renderDetail();
}

function renderDetail() {
  const el = document.getElementById("timeline-detail");
  const hits = shownAgents().flatMap((a) => a.contexts.filter((c) => selected.has(keyOf(c))).map((ctx) => ({ agentId: a.agentId, ctx })));
  el.hidden = !hits.length;
  const { scrollTop } = el;
  el.innerHTML = hits.length
    ? `<button type="button" class="tl-close" aria-label="報告を閉じる">×</button>` +
      hits
        .reverse() // newest first, like every other report list
        .map(({ agentId, ctx }) =>
          contextBlockHtml(ctx, { isUnread: isShownUnread, agentLabel: store.getAgent(agentId)?.displayName || agentId, jump: "office", agentId })
        )
        .join("")
    : "";
  el.scrollTop = scrollTop;
}

// ----------------------------------------------------------------- data ---
async function load() {
  clearTimeout(fetchTimer);
  fetchTimer = null;
  const token = ++fetchToken;
  const { from, to } = rangeWindow();
  try {
    const res = await fetch(`/api/reports/timeline?${new URLSearchParams({ since: new Date(from).toISOString(), until: new Date(to).toISOString() })}`);
    const body = await res.json();
    if (token !== fetchToken) return;
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    data = body.agents;
    error = null;
  } catch (err) {
    if (token !== fetchToken) return;
    data = null;
    error = err.message;
  }
  render();
}

function loadSoon() {
  if (active && !fetchTimer) fetchTimer = setTimeout(load, FETCH_DELAY_MS);
}

export function setTimelineActive(on) {
  const was = active;
  active = on;
  if (on && !was) {
    render();
    load();
  }
}

export function setTimelineAgent(agentId) {
  if (agentFilter === agentId) return;
  agentFilter = agentId;
  selected = new Set();
  render();
}

function renderRange() {
  document.querySelectorAll("#timeline-range button").forEach((b) => {
    b.classList.toggle("active", b.dataset.range === range);
    b.setAttribute("aria-pressed", String(b.dataset.range === range));
  });
}

export function initTimeline() {
  try {
    const saved = localStorage.getItem(RANGE_KEY);
    if (RANGES.includes(saved)) range = saved;
  } catch {
    // storage blocked
  }
  renderRange();

  document.getElementById("timeline-range").addEventListener("click", (e) => {
    const next = e.target.closest("button")?.dataset.range;
    if (!next || next === range) return;
    range = next;
    try {
      localStorage.setItem(RANGE_KEY, range);
    } catch {
      // storage blocked — the choice lasts for this page only
    }
    selected = new Set();
    renderRange();
    load();
  });

  const chart = document.getElementById("timeline-chart");
  chart.addEventListener("click", (e) => {
    const name = e.target.closest("button.tl-name");
    if (name) return jumpTo("office", name.dataset.agentId);
    const bar = e.target.closest(".tl-bar");
    if (!bar) return;
    const keys = bar.dataset.keys.split(",").map(Number);
    selected = keys.some((k) => selected.has(k)) ? new Set() : new Set(keys);
    document.getElementById("timeline-detail").scrollTop = 0;
    render();
    // The detail takes height from the chart; keep the clicked bar in sight.
    chart.querySelector(".tl-bar.selected")?.scrollIntoView({ block: "nearest" });
  });
  document.getElementById("timeline-detail").addEventListener("click", (e) => {
    if (!e.target.closest(".tl-close")) return;
    selected = new Set();
    render();
  });

  // Bars are laid out in px (minimum width, merging), so width changes redraw.
  let lastW = 0;
  new ResizeObserver(() => {
    if (chart.clientWidth === lastW) return;
    lastW = chart.clientWidth;
    render();
  }).observe(chart);

  // Running bars grow, and "24時間" / midnight move the window itself.
  setInterval(() => active && load(), REFRESH_MS);

  let wasConnected = false;
  store.subscribe((type, d) => {
    if (type === "report-added") loadSoon();
    if (["snapshot", "agent-change", "agent-removed", "stale-changed", "rooms"].includes(type)) render();
    if (type === "connection") {
      // A server restart renumbers seq, so the selection may mean other runs.
      if (d.connected && !wasConnected) {
        selected = new Set();
        loadSoon();
      }
      wasConnected = d.connected;
    }
  });
}
