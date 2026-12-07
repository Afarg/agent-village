// レポートモニター(docs/design/08-report-history.md) — 全エージェントの
// 永続履歴(agents/logs/<agentId>.ndjson 経由、GET /api/reports)を横断表示する、
// office画面とは独立した専用ビュー。hud.js の進捗ログ描画(.log-entry/.level-*)を
// そのまま流用する。
// 同じエージェントの同じ作業（コンテキスト）が続く行は、薄い枠の区画に
// まとめ、作業の開始時刻を見出しにする(docs/design/12 §3.3)。
import { store } from "./store.js";
import { escapeHtml, contextBlockHtml, showContextTarget } from "./contexts.js";
import { isShownUnread, openedAgent, closedAgent } from "./unread.js";
import { initTimeline, setTimelineActive, setTimelineAgent } from "./timeline.js";

const LEVELS = ["info", "warn", "error", "result"];

const filters = {
  agentId: "",
  levels: new Set(LEVELS),
  q: "",
};

let nextCursor = null;
let rows = []; // newest first, as shown
let loading = false;
let fetchToken = 0;
let mode = "list"; // list | timeline (docs/design/18-timeline-and-navigation.md)
let jumpToken = 0;
let wasConnected = false;

function displayNameFor(agentId) {
  const agent = store.getAgent(agentId);
  return agent ? agent.displayName : agentId;
}

function matchesFilter(entry) {
  if (filters.agentId && entry.agentId !== filters.agentId) return false;
  if (!filters.levels.has(entry.level)) return false;
  if (filters.q && !entry.text.toLowerCase().includes(filters.q)) return false;
  return true;
}

// Consecutive rows of one agent's one context -> one block.
function groupRows(list) {
  const blocks = [];
  for (const entry of list) {
    const last = blocks[blocks.length - 1];
    if (last && last.agentId === entry.agentId && last.taskId === (entry.taskId ?? null)) last.reports.push(entry);
    else blocks.push({ agentId: entry.agentId, taskId: entry.taskId ?? null, startedAt: entry.taskStartedAt || null, state: "none", reports: [entry] });
  }
  return blocks;
}

function renderRows() {
  const listEl = document.getElementById("reports-list");
  listEl.classList.toggle("empty", rows.length === 0);
  listEl.innerHTML = rows.length
    ? groupRows(rows)
        .map((b) => contextBlockHtml(b, { isUnread: isShownUnread, agentLabel: displayNameFor(b.agentId), fullTime: !b.startedAt, jump: "office" }))
        .join("")
    : `<p class="hint">まだ報告はありません</p>`;
}

// Filtering to one agent shows its reports, so they count as read (§4).
function readFilteredAgent() {
  if (filters.agentId && mode === "list" && !document.getElementById("reports-view").hidden) openedAgent(filters.agentId);
}

function buildQuery({ cursor } = {}) {
  const params = new URLSearchParams();
  if (filters.agentId) params.set("agentId", filters.agentId);
  if (filters.levels.size < LEVELS.length) params.set("level", Array.from(filters.levels).join(","));
  if (filters.q) params.set("q", filters.q);
  if (cursor != null) params.set("cursor", String(cursor));
  params.set("limit", "50");
  return params.toString();
}

function renderAgentOptions() {
  const select = document.getElementById("reports-agent-filter");
  const current = select.value;
  const agents = store.getAgents().sort((a, b) => a.displayName.localeCompare(b.displayName, "ja"));
  select.innerHTML =
    `<option value="">すべてのエージェント</option>` +
    agents.map((a) => `<option value="${a.agentId}">${escapeHtml(a.displayName)}</option>`).join("");
  select.value = current;
}

async function fetchPage({ reset }) {
  // A reset always wins: it carries newer filters than whatever is in flight.
  if (loading && !reset) return;
  const token = ++fetchToken;
  loading = true;
  const listEl = document.getElementById("reports-list");
  const loadMoreBtn = document.getElementById("reports-load-more-btn");

  try {
    const res = await fetch(`/api/reports?${buildQuery({ cursor: reset ? null : nextCursor })}`);
    const body = await res.json();
    if (token !== fetchToken) return;
    if (!res.ok) throw new Error(body.error || "取得に失敗しました");

    nextCursor = body.nextCursor;
    loadMoreBtn.hidden = mode !== "list" || nextCursor == null;

    rows = reset ? body.reports : [...rows, ...body.reports];
    renderRows();
  } catch (err) {
    if (token !== fetchToken) return;
    listEl.innerHTML = `<p class="hint">読み込みに失敗しました: ${escapeHtml(err.message)}</p>`;
  } finally {
    if (token === fetchToken) loading = false;
  }
}

function refetch() {
  nextCursor = null;
  return fetchPage({ reset: true });
}

// ------------------------------------------------------ list / timeline ---
const MODE_KEY = "agentVillage.reportsMode";

function setMode(next) {
  mode = next;
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // storage blocked — the choice lasts for this page only
  }
  applyMode();
}

function applyMode() {
  const isList = mode === "list";
  document.querySelectorAll("#reports-mode button").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
    b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  });
  document.getElementById("reports-list-filters").hidden = !isList;
  document.getElementById("reports-list").hidden = !isList;
  document.getElementById("reports-load-more-btn").hidden = !isList || nextCursor == null;
  document.getElementById("timeline-controls").hidden = isList;
  document.getElementById("timeline").hidden = isList;
  const onScreen = !document.getElementById("reports-view").hidden;
  setTimelineActive(!isList && onScreen);
  if (isList && onScreen) {
    readFilteredAgent();
    renderRows();
  } else if (onScreen && filters.agentId) closedAgent(filters.agentId);
}

function setAgentFilter(agentId) {
  if (filters.agentId && filters.agentId !== agentId) closedAgent(filters.agentId);
  filters.agentId = agentId;
  document.getElementById("reports-agent-filter").value = agentId;
  setTimelineAgent(agentId);
  readFilteredAgent();
}

// Coming from the office's detail panel (docs/design/18 §2). Level and
// keyword filters are cleared: they could hide the very report asked for.
const JUMP_MAX_PAGES = 40;

async function openFromOffice({ to, agentId, seq }) {
  const mine = ++jumpToken;
  clearTimeout(searchDebounce);
  filters.levels = new Set(LEVELS);
  filters.q = "";
  document.querySelectorAll(".reports-level-cb").forEach((cb) => (cb.checked = true));
  document.getElementById("reports-search-input").value = "";
  // Filter first: showing the view then reads this agent, not the previous one.
  setAgentFilter(agentId);
  setMode(to);
  document.querySelector('#view-switcher .tab-btn[data-view="reports"]').click();
  await refetch();
  if (to !== "list" || seq === null) return;
  const has = () => rows.some((r) => r.seq === seq);
  for (let i = 0; i < JUMP_MAX_PAGES && !has() && nextCursor != null; i++) {
    if (mine !== jumpToken || filters.agentId !== agentId) return;
    await fetchPage({ reset: false });
  }
  if (mine === jumpToken && mode === "list") showContextTarget(document.getElementById("reports-list"), seq);
}

function prependRow(entry) {
  rows = [entry, ...rows];
  renderRows();
}

let searchDebounce = null;

function initFilterControls() {
  document.getElementById("reports-agent-filter").addEventListener("change", (e) => {
    setAgentFilter(e.target.value);
    refetch();
  });

  document.querySelectorAll("#reports-mode button").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));

  document.querySelectorAll(".reports-level-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (cb.checked) filters.levels.add(cb.value);
      else filters.levels.delete(cb.value);
      refetch();
    });
  });

  document.getElementById("reports-search-input").addEventListener("input", (e) => {
    const value = e.target.value;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      filters.q = value.trim().toLowerCase();
      refetch();
    }, 300);
  });

  document.getElementById("reports-load-more-btn").addEventListener("click", () => fetchPage({ reset: false }));
}

export function initReports() {
  renderAgentOptions();
  initFilterControls();
  initTimeline();
  try {
    if (localStorage.getItem(MODE_KEY) === "timeline") mode = "timeline";
  } catch {
    // storage blocked
  }
  applyMode();
  refetch();
  document.addEventListener("village:view", applyMode);
  document.addEventListener("village:jump", (e) => {
    if (e.detail.to === "list" || e.detail.to === "timeline") openFromOffice(e.detail);
  });

  store.subscribe((type, data) => {
    if (type === "report-added" && matchesFilter(data.entry)) {
      prependRow(data.entry);
    }
    if (type === "snapshot" || type === "agent-change" || type === "agent-removed") {
      renderAgentOptions();
    }
    if (type === "unread-changed" && mode === "list" && !document.getElementById("reports-view").hidden) renderRows();
    if (type === "connection") {
      // SSE reconnects can miss report-added events during the gap — self-heal
      // by resyncing the current page, same idea as store.init() does for
      // agents/rooms on reconnect.
      if (data.connected && !wasConnected) refetch();
      wasConnected = data.connected;
    }
  });
}
