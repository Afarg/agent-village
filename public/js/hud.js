import { store, isDummyAgent, isStale, isOverdue, isSnoozed, sinceLabel } from "./store.js";
import { PARTS, builtinPartDataUrl } from "./decor/parts.js";
import { resolveDecor } from "./decor/themes.js";
import { contextBlockHtml, contextForDisplay, showContextTarget, tickContextElapsed } from "./contexts.js";
import { unreadOf, isShownUnread, closedAgent, projectKeyOf, openAgent } from "./unread.js";
import { currentLayout } from "./layout.js";

const STATUS_LABEL = {
  idle: "待機中",
  assigned: "割当済み",
  working: "作業中",
  done: "完了",
  error: "エラー",
};

// img_to_pixcel_app/docs/design/06-multi-angle-input.md §2 の表記に合わせる。
const VIEW_LABEL = { front: "正面", diagonal_left: "斜め(左向き)", diagonal_right: "斜め(右向き)", side: "横向き", back: "後ろ向き" };

// UI-only, not persisted: which agents' permission-wait dropdown (§5.4 of
// docs/design/06-permission-wait-bubble.md) the user has expanded. renderAgentList()
// rebuilds the whole list on every store event, so this survives that rebuild
// the same way store.selectedAgentId does for the row-selection state.
const expandedPermissionRows = new Set();

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtKB(bytes) {
  return `${Math.floor(bytes / 1024)}KB`;
}

// ------------------------------------------------------------ requests ---
async function postFile(url, fieldName, file) {
  const fd = new FormData();
  fd.append(fieldName, file);
  const res = await fetch(url, { method: "POST", body: fd });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `アップロードに失敗しました（HTTP ${res.status}）`);
  return body;
}

// Animation bundle upload (docs/design/07-directional-animation-support.md §3.2):
// a whole folder's worth of files under one field name. `file.name` (not
// webkitRelativePath) is passed explicitly so the server sees plain
// basenames even though the input used webkitdirectory.
async function postFiles(url, fieldName, files) {
  const fd = new FormData();
  for (const file of files) fd.append(fieldName, file, file.name);
  const res = await fetch(url, { method: "POST", body: fd });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `アップロードに失敗しました（HTTP ${res.status}）`);
  return body;
}

async function deleteAsset(url) {
  const res = await fetch(url, { method: "DELETE" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || "リセットに失敗しました");
  }
  return res.json().catch(() => ({}));
}

async function patchJson(url, payload) {
  const res = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `更新に失敗しました（HTTP ${res.status}）`);
  return body;
}

async function putJson(url, payload) {
  const res = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `保存に失敗しました（HTTP ${res.status}）`);
  return body;
}

async function postJson(url, payload) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `作成に失敗しました（HTTP ${res.status}）`);
  return body;
}

// ---------------------------------------------------- view switcher ---
// Hidden-attribute toggle at whole-page scope (the sidebar tabs are in dock.js): "オフィス" (office map + sidebar) vs.
// "レポート" (docs/design/08-report-history.md) vs. "構成"
// (docs/design/10-config-overview.md) — independent full-width screens, not
// squeezed into the 360px sidebar.
const VIEW_ELEMENTS = { office: "hud-main", reports: "reports-view", config: "config-view" };

function initViewSwitcher() {
  const buttons = document.querySelectorAll("#view-switcher .tab-btn");
  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      buttons.forEach((b) => b.classList.toggle("active", b === btn));
      for (const [view, id] of Object.entries(VIEW_ELEMENTS)) document.getElementById(id).hidden = btn.dataset.view !== view;
      document.dispatchEvent(new CustomEvent("village:view", { detail: { view: btn.dataset.view } }));
    });
  });
}

// ------------------------------------------------------- agent list ---
// Grouped by assigned room (docs/design/13-room-groups-and-stale.md §1): a
// header per room carries the "needs you" marks (permission waits, errors,
// unread) so a folded room still shows what is inside it.
const GROUPS_KEY = "agentVillage.roomGroups";
let groupOpen = null; // roomId -> boolean, only for rooms toggled (or opened by a selection)

function readAllGroupState() {
  try {
    const all = JSON.parse(localStorage.getItem(GROUPS_KEY) || "{}");
    return all && typeof all === "object" ? all : {};
  } catch {
    return {};
  }
}

function groupState() {
  if (!groupOpen) {
    const mine = readAllGroupState()[projectKeyOf()];
    groupOpen = mine && typeof mine === "object" ? mine : {};
  }
  return groupOpen;
}

function saveGroupState() {
  try {
    const all = readAllGroupState();
    all[projectKeyOf()] = groupOpen;
    localStorage.setItem(GROUPS_KEY, JSON.stringify(all));
  } catch {
    // storage blocked — the open/closed state lasts for this page only
  }
}

// Rooms in rooms.json order, then the generic desk, then the break room.
function roomOrder() {
  const r = store.rooms;
  if (!r) return [];
  return [...r.rooms.map((x) => x.id), "generic", r.breakRoom.id];
}

export function agentGroups() {
  const order = roomOrder();
  const byRoom = new Map();
  for (const a of store.getAgents()) {
    if (!byRoom.has(a.roomId)) byRoom.set(a.roomId, { roomId: a.roomId, label: a.roomLabel, agents: [] });
    byRoom.get(a.roomId).agents.push(a);
  }
  const rank = (id) => (order.includes(id) ? order.indexOf(id) : order.length);
  return [...byRoom.values()]
    .sort((x, y) => rank(x.roomId) - rank(y.roomId) || x.label.localeCompare(y.label, "ja"))
    .map((g) => ({ ...g, agents: g.agents.sort((a, b) => a.displayName.localeCompare(b.displayName, "ja")) }));
}

function isGroupOpen(g) {
  const st = groupState();
  if (typeof st[g.roomId] === "boolean") return st[g.roomId];
  return !g.agents.every(isDummyAgent); // dummy-only rooms start folded
}

// Opens the room holding a just-selected agent so the selection stays visible.
function revealAgentGroup(agentId) {
  const a = store.getAgent(agentId);
  if (!a) return;
  const g = agentGroups().find((x) => x.roomId === a.roomId);
  if (g && !isGroupOpen(g)) {
    groupState()[g.roomId] = true;
    saveGroupState();
  }
}

function groupHeadHtml(g, open) {
  const now = Date.now();
  const waiting = g.agents.filter((a) => a.pendingPermission).length;
  const errors = g.agents.filter((a) => a.status === "error").length;
  const stale = g.agents.filter((a) => isStale(a, now)).length;
  const busy = g.agents.filter((a) => (a.status === "working" || a.status === "assigned") && !isDummyAgent(a) && !isStale(a, now)).length;
  let unread = 0;
  let unreadError = false;
  for (const a of g.agents) {
    const c = unreadOf(a.agentId);
    if (c && c.total) {
      unread += c.total;
      unreadError ||= c.error > 0;
    }
  }
  // Agents in the free room because no room could be decided (design 21 §7.4).
  const unassigned = g.agents.filter((a) => a.unassigned).length;
  const review = g.agents.filter((a) => a.roomCheck === "review").length;
  const attention = waiting || errors || unread;
  const marks = [
    review ? `<span class="rg-mark rg-review" title="説明文から決めた部屋です。合っているか確かめてください">要確認 ${review}</span>` : "",
    unassigned ? `<span class="rg-mark rg-unassigned" title="部屋が決まっていないので、フリー部屋で働いています。エージェントを選んで部屋を決めてください">部屋未設定 ${unassigned}</span>` : "",
    busy ? `<span class="rg-mark rg-busy" title="作業中の人数">作業中 ${busy}</span>` : "",
    waiting ? `<span class="rg-mark rg-wait" title="許可を待っている人数">🔒${waiting}</span>` : "",
    errors ? `<span class="rg-mark rg-error" title="エラーの人数">⚠${errors}</span>` : "",
    stale ? `<span class="rg-mark rg-stale" title="長く更新のない作業中の人数">応答なし？${stale}</span>` : "",
    unread ? `<span class="count-badge${unreadError ? " error" : ""}" title="未読の報告 ${unread}件">${unread}</span>` : "",
  ].join("");
  return `<button type="button" class="room-group-head${attention ? " attention" : ""}${unreadError || errors ? " attention-error" : ""}" aria-expanded="${open}">
      <span class="rg-caret">${open ? "▾" : "▸"}</span>
      <span class="rg-label">${escapeHtml(g.label)}</span>
      <span class="rg-count">${g.agents.length}人</span>
      <span class="rg-marks">${marks}</span>
    </button>`;
}

function staleHint(a) {
  return `最終更新から ${sinceLabel(a.updatedAt)}、終了の記録が届いていません。Claude Code 側で作業が止まった可能性があります。`;
}

function agentRowHtml(a) {
  const thumbUrl = a.iconUrl || a.spriteUrl;
  const thumbStyle = thumbUrl ? `background-image:url('${thumbUrl}')` : `background-color:${a.paletteMain || "#94b0c2"}`;
  const pp = a.pendingPermission;
  const expanded = !!pp && expandedPermissionRows.has(a.agentId);
  const statusHtml = isStale(a)
    ? `<span class="status-label stale" title="${escapeHtml(staleHint(a))}"><span class="status-dot status-stale"></span> 応答なし？（${sinceLabel(a.updatedAt)}）</span>`
    : `<span class="status-label"><span class="status-dot status-${a.status}"></span> ${STATUS_LABEL[a.status] || a.status}${isOverdue(a) && isSnoozed(a) ? ' <span class="snoozed" title="「まだ作業中」として応答なし？の表示を止めています">確認済み</span>' : ""}</span>`;
  return `
      <li class="list-item ${a.agentId === store.selectedAgentId ? "selected" : ""}" data-agent-id="${a.agentId}">
        <span class="thumb" style="${thumbStyle}"></span>
        <span>
          <div class="name">${escapeHtml(a.displayName)}${pp ? ` <span class="pp-dot" title="許可を待っています"></span>` : ""}${unreadBadgeHtml(a.agentId)}</div>
          <div class="role">${escapeHtml(a.roomLabel)} ${"★".repeat(a.modelStars || 0)}</div>
        </span>
        ${statusHtml}
        ${pp ? `<button class="pp-caret" type="button" aria-expanded="${expanded}" aria-label="権限待ちの詳細を開閉">${expanded ? "▾" : "▸"}</button>` : ""}
        ${
          pp
            ? `<div class="pp-dropdown" ${expanded ? "" : "hidden"}>${pp.kind === "question" ? "❓ 質問への回答を待っています" : pp.kind === "plan" ? "📝 計画の承認を待っています" : `🔒 <b>${escapeHtml(pp.tool)}</b> の実行許可を待っています`} ・ <span class="pp-elapsed" data-requested-at="${escapeHtml(pp.requestedAt)}">00:00</span>経過</div>`
            : ""
        }
      </li>`;
}

function renderAgentList() {
  const listEl = document.getElementById("agent-list");
  const scrollTop = listEl.scrollTop;

  listEl.innerHTML = agentGroups()
    .map((g) => {
      const open = isGroupOpen(g);
      return `<li class="room-group" data-room-id="${escapeHtml(g.roomId)}">
        ${groupHeadHtml(g, open)}
        <ul class="room-group-items" ${open ? "" : "hidden"}>${g.agents.map(agentRowHtml).join("")}</ul>
      </li>`;
    })
    .join("");
  listEl.scrollTop = scrollTop;

  listEl.querySelectorAll(".room-group-head").forEach((btn) => {
    btn.addEventListener("click", () => {
      const roomId = btn.closest(".room-group").dataset.roomId;
      const g = agentGroups().find((x) => x.roomId === roomId);
      groupState()[roomId] = !isGroupOpen(g);
      saveGroupState();
      renderAgentList();
    });
  });

  listEl.querySelectorAll(".list-item").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest(".pp-caret")) return;
      store.select(el.dataset.agentId);
    });
  });

  listEl.querySelectorAll(".pp-caret").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const li = btn.closest(".list-item");
      const agentId = li.dataset.agentId;
      const dropdown = li.querySelector(".pp-dropdown");
      const willExpand = dropdown.hidden;
      dropdown.hidden = !willExpand;
      btn.setAttribute("aria-expanded", String(willExpand));
      btn.textContent = willExpand ? "▾" : "▸";
      if (willExpand) expandedPermissionRows.add(agentId);
      else expandedPermissionRows.delete(agentId);
    });
  });
}

function unreadBadgeHtml(agentId) {
  const c = unreadOf(agentId);
  if (!c || !c.total) return "";
  return ` <span class="count-badge${c.error ? " error" : ""}" title="未読の報告 ${c.total}件">${c.total}</span>`;
}

function tickPermissionElapsed() {
  document.querySelectorAll(".pp-elapsed").forEach((span) => {
    const requestedAt = span.dataset.requestedAt;
    if (!requestedAt) return;
    const secs = Math.max(0, Math.floor((Date.now() - new Date(requestedAt).getTime()) / 1000));
    const mm = String(Math.floor(secs / 60)).padStart(2, "0");
    const ss = String(secs % 60).padStart(2, "0");
    span.textContent = `${mm}:${ss}`;
  });
}

// ---- clothing color and work room (design 19 §7.2) -----------------------------
const COLOR_NAMES = { red: "赤", blue: "青", green: "緑", yellow: "黄", purple: "紫", magenta: "赤紫", orange: "橙", pink: "桃", cyan: "水色" };
let lookColors = null; // [{ key, main }] from /api/looks
let lookStarters = []; // [{ id, spriteUrl }] bundled characters, in the order they are handed out
async function loadLookColors() {
  if (lookColors) return lookColors;
  try {
    const res = await fetch("/api/looks");
    const body = res.ok ? await res.json() : {};
    lookColors = body.colors || [];
    lookStarters = body.starters || [];
  } catch {
    lookColors = [];
  }
  return lookColors;
}

// Standard characters only: a character with its own image has no clothes to color.
function lookColorHtml(agent, currentKey, resetLabel) {
  if (agent.starter && agent.starter.used) return `<p class="hint">標準の画像を使っているので、服の色は変えられません。下の「見た目」で「色の人形にする」を選ぶと、色を選べます。</p>`;
  if (agent.spriteUrl || agent.animation) return `<p class="hint">自分の画像を使っているので、服の色は変えられません。</p>`;
  const chips = (lookColors || [])
    .map((c) => `<button type="button" class="look-chip${currentKey === c.key ? " on" : ""}" data-look-color="${escapeHtml(c.key)}" style="--chip:${escapeHtml(c.main)}" aria-pressed="${currentKey === c.key}" title="${escapeHtml(COLOR_NAMES[c.key] || c.key)}" aria-label="${escapeHtml(COLOR_NAMES[c.key] || c.key)}"></button>`)
    .join("");
  return `<div class="look-chips">${chips}<button type="button" class="btn look-reset" data-look-color=""${currentKey ? "" : " disabled"}>${escapeHtml(resetLabel)}</button></div>`;
}

function lookRoomHtml(currentId, autoLabel) {
  const rooms = (store.rooms && store.rooms.rooms) || [];
  const opts = rooms.map((r) => `<option value="${escapeHtml(r.id)}"${r.id === currentId ? " selected" : ""}>${escapeHtml(r.label)}</option>`).join("");
  return `<select class="look-room" aria-label="働く部屋"><option value=""${currentId ? "" : " selected"}>${escapeHtml(autoLabel)}</option>${opts}</select>`;
}

function agentLookHtml(agent) {
  const look = agent.look || {};
  const auto = agent.kind === "temporary" ? "自動（エージェントの種類で決まる）" : agent.defRoom ? "定義ファイルの部屋（room:）" : "自動（名前と説明のキーワードで決まる）";
  return `
    <div class="look-editor" data-look-for="agent">
      <div class="at-label">服の色</div>
      ${lookColorHtml(agent, look.color, agent.defColor ? "定義ファイルの色に戻す" : "自動の色に戻す")}
      <div class="at-label">働く部屋</div>
      ${lookRoomHtml(look.room, auto)}
      <div class="appearance-notes">ここで選んだものが、定義ファイル（.claude/agents/）の指定より優先されます。定義ファイルは書き換えません。選んだ部屋を削除すると、元の決め方に戻ります。部屋を決められないエージェントは、フリー部屋で働きます。</div>
      <div class="look-msg" role="status"></div>
    </div>`;
}

// Saves on every choice. `url` is the agent's or the conversation's look API.
// The panel is redrawn when the saved look comes back, so the message is kept
// here and shown again for a few seconds.
let lookMsg = { url: null, cls: "", text: "", until: 0 };
function attachLookHandlers(url) {
  const box = document.querySelector("#agent-detail-panel .look-editor");
  if (!box) return;
  const show = (cls, text, ms) => {
    lookMsg = { url, cls, text, until: Date.now() + ms };
    const el = document.querySelector("#agent-detail-panel .look-msg");
    if (el) {
      el.className = `look-msg ${cls}`;
      el.textContent = text;
    }
  };
  if (lookMsg.url === url && Date.now() < lookMsg.until) show(lookMsg.cls, lookMsg.text, lookMsg.until - Date.now());
  const save = async (patch) => {
    show("appearance-notes", "保存中…", 10000);
    try {
      await putJson(url, patch);
      show("appearance-success", "✓ 保存しました", 4000);
    } catch (err) {
      show("appearance-error", err.message, 8000);
    }
  };
  for (const b of box.querySelectorAll("[data-look-color]")) b.addEventListener("click", () => save({ color: b.dataset.lookColor || null }));
  box.querySelector(".look-room")?.addEventListener("change", (e) => save({ room: e.target.value || null }));
  const nameBtn = box.querySelector(".look-name-save");
  if (nameBtn) {
    const input = box.querySelector(".look-name");
    const send = () => save({ name: input.value.trim() || null });
    nameBtn.addEventListener("click", send);
    input.addEventListener("keydown", (e) => e.key === "Enter" && send());
    box.querySelector(".look-name-reset")?.addEventListener("click", () => save({ name: null }));
  }
}

function agentRenameHtml(agent) {
  return `
    <div class="row">
      <input type="text" id="agent-name-input" value="${escapeHtml(agent.displayName)}" />
      <button class="btn" id="agent-name-save-btn" type="button">変更</button>
    </div>
    <div class="appearance-notes">
      名前を変更するとエージェントのID（ファイル名）も変わります。他のエージェントの指示文やドキュメント内で
      この名前が直接参照されている場合、そちらは自動更新されません。必要に応じて手動で確認してください。
    </div>
    <div id="agent-name-msg"></div>
  `;
}

function attachAgentRenameHandlers(agentId) {
  const input = document.getElementById("agent-name-input");
  const btn = document.getElementById("agent-name-save-btn");
  const msg = document.getElementById("agent-name-msg");
  if (!btn) return;

  btn.addEventListener("click", async () => {
    const newName = input.value.trim();
    if (!newName) {
      msg.innerHTML = `<div class="appearance-error">名前を入力してください</div>`;
      return;
    }
    btn.disabled = true;
    msg.innerHTML = `<div class="appearance-notes">変更中…</div>`;
    try {
      const data = await patchJson(`/api/agents/${agentId}/name`, { name: newName });
      msg.innerHTML = `<div class="appearance-success">✓ 変更しました${data.warning ? `<br>${escapeHtml(data.warning)}` : ""}</div>`;
      if (data.agentId) store.select(data.agentId);
    } catch (err) {
      msg.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
    } finally {
      btn.disabled = false;
    }
  });
}

function agentAppearanceEditorHtml(agent) {
  const c = store.rooms?.constraints?.characterSprite;
  const notes = c
    ? `PNG形式・正方形（縦横同じpx数）・${c.minSize}〜${c.maxSize}px・${fmtKB(c.maxBytes)}以下。ドット絵がにじまないよう 16px/32px/64px など2の累乗サイズを推奨します。`
    : "";

  const previewStyle = agent.spriteUrl
    ? `background-image:url('${agent.spriteUrl}')`
    : `background-color:${agent.paletteMain || "#94b0c2"}`;

  return `
    <div class="appearance-editor">
      <div class="appearance-preview" style="${previewStyle}"></div>
      <div class="row">
        <input type="file" id="agent-sprite-file" accept="image/png" />
        <button class="btn" id="agent-sprite-upload-btn" type="button">差し替える</button>
        ${agent.spriteUrl && !agent.starter ? `<button class="btn btn-danger" id="agent-sprite-reset-btn" type="button">初期の見た目に戻す</button>` : ""}
      </div>
      ${starterChoiceHtml(agent)}
      <div class="appearance-notes">${notes}</div>
      <div id="agent-sprite-msg">${keptAssetMsg("agent-sprite-msg")}</div>
    </div>
  `;
}

// The bundled image (design 21 §10): kept unless "色の人形にする" is chosen.
// Shown only while the project has no image of its own for this character.
function starterChoiceHtml(agent) {
  const st = agent.starter;
  if (!st) return "";
  // Which bundled character (design 22): handed out automatically, or chosen here.
  const opts = lookStarters.map((s) => `<option value="${escapeHtml(s.id)}"${!st.auto && s.id === st.id ? " selected" : ""}>${escapeHtml(s.id)}</option>`).join("");
  // Not for the ★ conversations: they keep business-character-b (design 21 §10).
  const pick = lookStarters.length && agent.kind !== "session"
    ? `<label class="starter-pick">標準キャラ <select id="starter-pick"><option value=""${st.auto ? " selected" : ""}>おまかせ（自動で割り当て${st.auto ? `：${escapeHtml(st.id)}` : ""}）</option>${opts}</select></label>`
    : "";
  return `<div class="starter-choice" role="radiogroup" aria-label="初期の見た目">
      <label><input type="radio" name="starter-look" value="starter"${st.plain ? "" : " checked"}> 標準の画像（${escapeHtml(st.id)}${st.auto ? "・自動で割り当て" : ""}）</label>
      <label><input type="radio" name="starter-look" value="plain"${st.plain ? " checked" : ""}> 色の人形にする（服の色を選べます）</label>
      ${pick}
    </div>`;
}

function attachStarterChoice(agentId, msgEl) {
  const pick = document.getElementById("starter-pick");
  if (pick)
    pick.addEventListener("change", async () => {
      try {
        const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/look`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ starter: pick.value || null }) });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        keepAssetMsg("agent-sprite-msg", `<div class="appearance-success">✓ ${pick.value ? `${escapeHtml(pick.value)} にしました` : "自動の割り当てに戻しました"}</div>`);
      } catch (err) {
        if (msgEl) msgEl.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      }
    });
  document.querySelectorAll('input[name="starter-look"]').forEach((r) =>
    r.addEventListener("change", async () => {
      try {
        const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/look`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plain: r.value === "plain" }) });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        keepAssetMsg("agent-sprite-msg", `<div class="appearance-success">✓ ${r.value === "plain" ? "色の人形にしました" : "標準の画像にしました"}</div>`);
      } catch (err) {
        if (msgEl) msgEl.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      }
    }),
  );
}

function attachAgentAppearanceHandlers(agentId) {
  const fileInput = document.getElementById("agent-sprite-file");
  const uploadBtn = document.getElementById("agent-sprite-upload-btn");
  const resetBtn = document.getElementById("agent-sprite-reset-btn");
  const msgEl = document.getElementById("agent-sprite-msg");
  if (!uploadBtn) return;
  attachStarterChoice(agentId, msgEl);

  uploadBtn.addEventListener("click", async () => {
    const file = fileInput.files[0];
    if (!file) {
      msgEl.innerHTML = `<div class="appearance-error">ファイルを選択してください</div>`;
      return;
    }
    uploadBtn.disabled = true;
    msgEl.innerHTML = `<div class="appearance-notes">アップロード中…</div>`;
    try {
      await postFile(`/api/agents/${agentId}/sprite`, "sprite", file);
      fileInput.value = "";
      renderAgentDetail(); // the redraw may have waited for the upload (fileChosen)
      keepAssetMsg("agent-sprite-msg", `<div class="appearance-success">✓ 差し替えました</div>`);
    } catch (err) {
      msgEl.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
    } finally {
      uploadBtn.disabled = false;
    }
  });

  if (resetBtn) {
    resetBtn.addEventListener("click", async () => {
      resetBtn.disabled = true;
      try {
        await deleteAsset(`/api/agents/${agentId}/sprite`);
        msgEl.innerHTML = `<div class="appearance-success">✓ 初期の見た目に戻しました</div>`;
      } catch (err) {
        msgEl.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      } finally {
        resetBtn.disabled = false;
      }
    });
  }
}

function agentAnimationEditorHtml(agent) {
  const c = store.rooms?.constraints?.characterAnimation;
  const notes = c
    ? `ani_convert_app（PixelAnimator）が出力したフォルダ一式（anim-manifest.json を含む）をそのまま選択してください。フレームはPNG・正方形・${c.minSize}〜${c.maxSize}px、バンドル合計${fmtKB(c.maxTotalBytes)}以下。設定するとこちらが見た目より優先されます。`
    : "";

  const viewNames = agent.animation ? Object.keys(agent.animation.views) : [];
  const own = agent.animation && !(agent.starter && agent.starter.used);
  const summary = agent.starter && agent.starter.used
    ? `<div class="appearance-notes">標準のアニメーション（${escapeHtml(agent.starter.id)}）を使っています。アップロードすると、こちらに置き換わります。</div>`
    : viewNames.length
    ? `<div class="appearance-notes">現在のアングル: ${viewNames.map((v) => VIEW_LABEL[v] || v).join("・")}</div>`
    : `<div class="appearance-notes">未設定（静止画のみ）</div>`;

  return `
    <div class="appearance-editor">
      ${summary}
      <div class="row">
        <input type="file" id="agent-anim-files" webkitdirectory multiple />
        <button class="btn" id="agent-anim-upload-btn" type="button">アップロード</button>
        ${own ? `<button class="btn btn-danger" id="agent-anim-reset-btn" type="button">アニメーションを解除</button>` : ""}
      </div>
      <div class="appearance-notes">${notes}</div>
      <div id="agent-anim-msg">${keptAssetMsg("agent-anim-msg")}</div>
    </div>
  `;
}

function attachAgentAnimationHandlers(agentId) {
  const filesInput = document.getElementById("agent-anim-files");
  const uploadBtn = document.getElementById("agent-anim-upload-btn");
  const resetBtn = document.getElementById("agent-anim-reset-btn");
  const msgEl = document.getElementById("agent-anim-msg");
  if (!uploadBtn) return;

  uploadBtn.addEventListener("click", async () => {
    const files = Array.from(filesInput.files || []);
    if (!files.length) {
      msgEl.innerHTML = `<div class="appearance-error">フォルダを選択してください</div>`;
      return;
    }
    uploadBtn.disabled = true;
    msgEl.innerHTML = `<div class="appearance-notes">アップロード中…</div>`;
    try {
      await postFiles(`/api/agents/${agentId}/animation`, "files", files);
      filesInput.value = "";
      renderAgentDetail(); // the redraw may have waited for the upload (fileChosen)
      keepAssetMsg("agent-anim-msg", `<div class="appearance-success">✓ アニメーションを設定しました</div>`);
    } catch (err) {
      msgEl.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
    } finally {
      uploadBtn.disabled = false;
    }
  });

  if (resetBtn) {
    resetBtn.addEventListener("click", async () => {
      resetBtn.disabled = true;
      try {
        await deleteAsset(`/api/agents/${agentId}/animation`);
        msgEl.innerHTML = `<div class="appearance-success">✓ アニメーションを解除しました</div>`;
      } catch (err) {
        msgEl.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
        resetBtn.disabled = false;
      }
    });
  }
}

// ------------------------------------------- reports by context (12 §3.3) ---
// The detail panel is rebuilt on every store event, so the fetched contexts
// are cached here and re-inserted; only #agent-contexts is redrawn when a
// fetch completes.
const CONTEXT_PAGE = 5;
let agentContexts = { agentId: null, contexts: [], nextBefore: null, loading: false, error: null };
let agentEditOpen = false;
// The 報告 section folds (it can be long; the look editors are below it).
// The choice is kept across agents and reloads.
const REPORTS_OPEN_KEY = "agentVillage.reportsOpen";
let reportsOpen = (() => {
  try {
    return localStorage.getItem(REPORTS_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
})();
function setReportsOpen(on) {
  reportsOpen = on;
  try {
    localStorage.setItem(REPORTS_OPEN_KEY, on ? "1" : "0");
  } catch {
    // storage blocked: kept while the page is open
  }
}
let contextsFetchSeq = 0;

function agentContextsHtml(agent) {
  const st = agentContexts;
  if (st.agentId !== agent.agentId || (st.loading && !st.contexts.length)) return '<p class="hint">読み込み中…</p>';
  if (st.error) return `<p class="hint">読み込みに失敗しました: ${escapeHtml(st.error)}</p>`;
  if (!st.contexts.length) return '<p class="hint">まだ報告はありません</p>';
  return (
    st.contexts.map((ctx) => contextBlockHtml(contextForDisplay(ctx, agent), { isUnread: isShownUnread, jump: "list" })).join("") +
    (st.nextBefore ? `<button class="btn ctx-more" id="agent-contexts-more" type="button" ${st.loading ? "disabled" : ""}>さらに前の作業を表示</button>` : "")
  );
}

function redrawAgentContexts() {
  const el = document.getElementById("agent-contexts");
  const agent = store.selectedAgentId ? store.getAgent(store.selectedAgentId) : null;
  if (!el || !agent) return;
  el.innerHTML = agentContextsHtml(agent);
  attachAgentContextsHandlers();
}

function attachAgentContextsHandlers() {
  document.getElementById("agent-contexts-more")?.addEventListener("click", () => loadAgentContexts(agentContexts.agentId, { reset: false }));
}

// reset: first page (or refresh keeping as many contexts as are shown);
// otherwise append the next CONTEXT_PAGE older ones.
async function loadAgentContexts(agentId, { reset, keepCount = false, page = CONTEXT_PAGE } = {}) {
  const seq = ++contextsFetchSeq;
  if (reset && !keepCount) agentContexts = { agentId, contexts: [], nextBefore: null, loading: true, error: null };
  else agentContexts.loading = true;
  const limit = keepCount ? Math.max(CONTEXT_PAGE, agentContexts.contexts.length) : page;
  const params = new URLSearchParams({ agentId, limit: String(limit) });
  if (!reset && agentContexts.nextBefore) params.set("before", agentContexts.nextBefore);
  try {
    const res = await fetch(`/api/reports/contexts?${params}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    if (seq !== contextsFetchSeq) return;
    agentContexts = {
      agentId,
      contexts: reset ? body.contexts : [...agentContexts.contexts, ...body.contexts],
      nextBefore: body.nextBefore,
      loading: false,
      error: null,
    };
  } catch (err) {
    if (seq !== contextsFetchSeq) return;
    agentContexts = { ...agentContexts, agentId, loading: false, error: err.message };
  }
  redrawAgentContexts();
}

// Coming from the report monitor (docs/design/18 §2): select the agent and
// bring that context up, loading older ones until it is there.
const JUMP_PAGE = 50; // the API's maximum
const JUMP_MAX_PAGES = 20;
let jumpSeq = 0;

async function openContext(agentId, seq) {
  const mine = ++jumpSeq;
  if (!store.getAgent(agentId)) return;
  openAgent(agentId);
  if (seq === null) return;
  const panel = document.getElementById("agent-detail-panel");
  // The 報告 section may be folded: a jump to a report opens it.
  setReportsOpen(true);
  const fold = panel.querySelector(".agent-reports");
  if (fold) fold.open = true;
  const has = () => agentContexts.agentId === agentId && agentContexts.contexts.some((c) => c.reports.some((r) => r.seq === seq));
  if (!has()) await loadAgentContexts(agentId, { reset: true, page: JUMP_PAGE });
  for (let i = 0; i < JUMP_MAX_PAGES && !has(); i++) {
    if (mine !== jumpSeq || agentContexts.agentId !== agentId || agentContexts.error || !agentContexts.nextBefore) return;
    await loadAgentContexts(agentId, { reset: false, page: JUMP_PAGE });
  }
  if (mine === jumpSeq && store.selectedAgentId === agentId) showContextTarget(panel, seq);
}

// ------------------------------------------ 応答なし？ help (13 §6.1) ---
// What to check and do when an agent shows 応答なし？, right where it shows.
// The panel is rebuilt on every store event, so the two-step reset confirm,
// the last message and the fetched investigation paths live here.
const SNOOZE_HOUR_MS = 60 * 60000;
let staleConfirmFor = null; // agentId whose "待機中に戻す" asks for confirmation
let staleMsg = { agentId: null, html: "" };
const investigateCache = new Map(); // `${agentId}|${updatedAt}` -> data | "loading" | { error }

function fmtStamp(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function investigateHtml(agent) {
  const v = investigateCache.get(`${agent.agentId}|${agent.updatedAt}`);
  if (!v || v === "loading") return '<p class="hint">読み込み中…</p>';
  if (v.error) return `<p class="hint">読み込めませんでした: ${escapeHtml(v.error)}</p>`;
  const row = (label, val, note = "") =>
    `<div class="sh-inv-row"><span class="sh-inv-label">${label}</span>${val ? `<code>${escapeHtml(val)}</code>` : `<span class="hint">${note || "なし"}</span>`}</div>`;
  return [
    row("作業 ID", v.taskId),
    row("状態ファイル", v.stateFile),
    row("人が読む履歴", v.humanLog),
    row("機械用ログ", v.machineLogLatest || (v.machineLogEnabled ? "" : ""), v.machineLogEnabled ? `まだありません（${v.machineLogDir}）` : "記録がオフです（構成画面で設定）"),
    row("会話記録", v.transcriptPath, "機械用ログに記録がありません"),
    '<div class="cfg-note">場所だけを表示しています。中身はエディタや <code>jq</code> などで開いてください。</div>',
  ].join("");
}

async function loadInvestigate(agent) {
  const key = `${agent.agentId}|${agent.updatedAt}`;
  if (investigateCache.has(key)) return;
  investigateCache.set(key, "loading");
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agent.agentId)}/investigate`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    investigateCache.set(key, body);
  } catch (err) {
    investigateCache.set(key, { error: err.message });
  }
  const el = document.getElementById("sh-investigate-body");
  if (el && store.selectedAgentId === agent.agentId) el.innerHTML = investigateHtml(agent);
}

function staleHelpHtml(agent) {
  const confirming = staleConfirmFor === agent.agentId;
  const msg = staleMsg.agentId === agent.agentId ? staleMsg.html : "";
  return `<section class="stale-help" id="stale-help">
    <div class="sh-title">⏸ 応答なし？ — 最終更新から ${sinceLabel(agent.updatedAt)}（${escapeHtml(fmtStamp(agent.updatedAt))}）</div>
    <p class="sh-lead">終了の記録が届いていません。次の順に確かめてください。</p>
    <ol class="sh-steps">
      <li><b>Claude Code の画面を見る</b>
        <ul>
          <li>まだ動いている（長い作業）→
            <button class="btn" type="button" id="sh-snooze-hour">まだ作業中: 1時間後に再確認</button>
            <button class="btn" type="button" id="sh-snooze-task">この作業では知らせない</button></li>
          <li>入力待ち・エラーで止まっている → Claude Code 側で対応してください（ここからは操作できません）</li>
        </ul>
      </li>
      <li><b>作業が終わっている／中断した</b>（Esc で止めた・/clear した・ターミナルを閉じた など）→
        ${
          confirming
            ? `<span class="sh-confirm">本当に戻しますか？ <button class="btn btn-danger" type="button" id="sh-reset-yes">戻す</button> <button class="btn" type="button" id="sh-reset-no">やめる</button></span>`
            : `<button class="btn" type="button" id="sh-reset">待機中に戻す</button>`
        }
        <div class="cfg-note">状態ファイルを「待機中」に書き換え、報告履歴と機械用ログに記録を残します。</div>
      </li>
      <li><b>長い作業でよく出る</b> → しきい値を長くする
        <div class="sh-row">最終更新から <input type="number" id="sh-min" min="1" max="1440" step="1" value="${Math.round(store.staleAfterMs / 60000)}" aria-label="応答なし？にするまでの分数" /> 分で表示
          <button class="btn" type="button" id="sh-min-save">保存</button>
          <button class="link-btn" type="button" id="sh-open-config">構成画面で設定 ›</button></div>
      </li>
    </ol>
    <div id="sh-msg">${msg}</div>
    <details class="sh-investigate" id="sh-investigate"${investigateOpen ? " open" : ""}>
      <summary>調べるための情報（作業 ID・機械用ログ・会話記録の場所）</summary>
      <div id="sh-investigate-body">${investigateHtml(agent)}</div>
    </details>
  </section>`;
}

let investigateOpen = false;

function setStaleMsg(agentId, html) {
  staleMsg = { agentId, html };
  const el = document.getElementById("sh-msg");
  if (el) el.innerHTML = html;
}

// Brings up 構成 and puts the cursor in its threshold field.
export function openStaleSettings() {
  document.querySelector('#view-switcher .tab-btn[data-view="config"]')?.click();
  let tries = 0;
  const t = setInterval(() => {
    const input = document.getElementById("stale-min");
    if (input || ++tries > 50) {
      clearInterval(t);
      if (input) {
        document.getElementById("cfg-village")?.scrollIntoView({ block: "start" });
        input.focus();
      }
    }
  }, 100);
}

function attachStaleHelpHandlers(agent) {
  const id = agent.agentId;
  const on = (elId, fn) => document.getElementById(elId)?.addEventListener("click", fn);
  on("sh-snooze-hour", () => store.snoozeStale(id, SNOOZE_HOUR_MS));
  on("sh-snooze-task", () => store.snoozeStale(id, null));
  on("sh-reset", () => {
    staleConfirmFor = id;
    renderAgentDetail();
  });
  on("sh-reset-no", () => {
    staleConfirmFor = null;
    renderAgentDetail();
  });
  on("sh-reset-yes", async () => {
    staleConfirmFor = null;
    try {
      await postJson(`/api/agents/${encodeURIComponent(id)}/reset-idle`, {});
      setStaleMsg(id, "");
    } catch (err) {
      setStaleMsg(id, `<div class="appearance-error">${escapeHtml(err.message)}</div>`);
      renderAgentDetail();
    }
  });
  on("sh-min-save", async () => {
    const n = Number(document.getElementById("sh-min").value);
    if (!Number.isInteger(n) || n < 1 || n > 1440) {
      setStaleMsg(id, `<div class="appearance-error">1〜1440 の整数で入力してください</div>`);
      return;
    }
    try {
      const res = await fetch("/api/village-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ display: { staleAfterMinutes: n } }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      store.setStaleAfterMinutes(body.settings.display.staleAfterMinutes);
      setStaleMsg(id, `<div class="appearance-success">✓ ${n}分に変更しました</div>`);
    } catch (err) {
      setStaleMsg(id, `<div class="appearance-error">${escapeHtml(err.message)}</div>`);
    }
  });
  on("sh-open-config", openStaleSettings);
  document.getElementById("sh-investigate")?.addEventListener("toggle", (e) => {
    investigateOpen = e.target.open;
    if (investigateOpen) loadInvestigate(agent);
  });
  if (investigateOpen) loadInvestigate(agent);
}

// A main conversation (design 19 §6.3) has no definition file: no image, no
// report history. Its name, color and room are kept with the conversation's
// record (§7.2) and are gone when the conversation ends.
function sessionDetailHtml(agent) {
  const look = agent.look || {};
  return `<p class="hint">メインの会話です。報告の履歴には入りません。</p>
    ${agent.pendingPermission ? `<p class="hint">許可や質問への回答は、「操作待ち」タブか、会話を開いている端末で行います。</p>` : ""}
    <div class="look-editor" data-look-for="session">
      <div class="at-label">名前</div>
      <div class="row"><input type="text" class="look-name" maxlength="40" value="${escapeHtml(look.named ? agent.displayName : "")}" placeholder="${escapeHtml(look.named ? "" : agent.displayName)}" aria-label="会話の名前" />
        <button class="btn look-name-save" type="button">変更</button>
        <button class="btn look-name-reset" type="button"${look.named ? "" : " disabled"}>元に戻す</button></div>
      <div class="appearance-notes">名前を付けない間は、最後の指示の先頭40文字が名前になります。付けた名前は、次の指示が来ても変わりません。会話が終わると消えます。</div>
      <div class="at-label">服の色</div>
      ${lookColorHtml(agent, look.color, "標準の色に戻す")}
      <div class="at-label">作業する部屋</div>
      ${lookRoomHtml(look.room, "フリー部屋")}
      <div class="look-msg" role="status"></div>
    </div>
    <details class="agent-edit main-look-edit" ${mainLookOpen ? "open" : ""}>
      <summary>見た目・アニメーションを変更する（メインの会話すべて）</summary>
      <p class="hint">このプロジェクトのメインの会話（★）すべてに使われます。会話が終わっても残ります。一覧のアイコンにもなります。</p>
      <h4>見た目</h4>
      ${agentAppearanceEditorHtml(agent)}
      <h4>アニメーション（まばたき・歩行）</h4>
      ${agentAnimationEditorHtml(agent)}
    </details>`;
}
let mainLookOpen = false;
const MAIN_LOOK_ID = "_main"; // server/src/lib/projectContext.js

// docs/design/21 §7.4: an agent in the free room because no room could be
// decided. The room is chosen right here; the same choice as 働く部屋 below.
function unassignedHtml(agent) {
  if (!agent.unassigned) return "";
  const why = agent.missingRoom
    ? `定義ファイルの <code>room: ${escapeHtml(agent.missingRoom)}</code> の部屋が、この事務所にありません。`
    : "名前と説明から、働く部屋を決められませんでした。";
  const rooms = ((store.rooms && store.rooms.rooms) || []).filter((r) => r.kind !== "free");
  return `<section class="unassigned-help" id="unassigned-help">
    <div class="ua-title">📍 部屋が決まっていません</div>
    <p>${why}そのため<b>フリー部屋</b>で働いています。働く部屋を選んでください。</p>
    <div class="row"><select id="ua-room" aria-label="働く部屋を選ぶ"><option value="">部屋を選ぶ…</option>${rooms.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label)}</option>`).join("")}</select></div>
    <p class="hint">選んだ部屋はダッシュボードに保存され、定義ファイルは書き換えません。定義ファイルに <code>room: 部屋のID</code> と書いて決めることもできます。</p>
    <button class="link-btn" type="button" data-open-assign>🗂 全員の部屋をまとめて見直す ›</button>
    <div id="ua-msg" role="status"></div>
  </section>`;
}

// §8.3: the room was decided from the description only — ask to confirm it.
function reviewHtml(agent) {
  if (agent.roomCheck !== "review") return "";
  const rooms = (store.rooms && store.rooms.rooms) || [];
  return `<section class="unassigned-help review-help" id="review-help">
    <div class="ua-title">🔍 部屋を確認してください</div>
    <p>説明文から <b>${escapeHtml(agent.roomLabel)}</b> に決めました。合っていれば「この部屋でよい」を押してください。違うときは部屋を選んでください。</p>
    <div class="row"><button class="btn btn-primary" type="button" id="rv-ok">この部屋でよい</button>
      <select id="rv-room" aria-label="別の部屋を選ぶ"><option value="">別の部屋を選ぶ…</option>${rooms.filter((r) => r.id !== agent.roomId).map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label)}</option>`).join("")}</select></div>
    <p class="hint">選んだ部屋はダッシュボードに保存され、定義ファイルは書き換えません。</p>
    <button class="link-btn" type="button" data-open-assign>🗂 全員の部屋をまとめて見直す ›</button>
    <div id="rv-msg" role="status"></div>
  </section>`;
}

function attachReviewHandlers(agent) {
  const ok = document.getElementById("rv-ok");
  if (!ok) return;
  const save = async (room) => {
    const msg = document.getElementById("rv-msg");
    try {
      await putJson(`/api/agents/${encodeURIComponent(agent.agentId)}/look`, { room });
    } catch (err) {
      if (msg) msg.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
    }
  };
  ok.addEventListener("click", () => save(agent.roomId));
  document.getElementById("rv-room").addEventListener("change", (e) => e.target.value && save(e.target.value));
}

function attachUnassignedHandlers(agent) {
  const sel = document.getElementById("ua-room");
  if (!sel) return;
  sel.addEventListener("change", async () => {
    if (!sel.value) return;
    const msg = document.getElementById("ua-msg");
    sel.disabled = true;
    try {
      await putJson(`/api/agents/${encodeURIComponent(agent.agentId)}/look`, { room: sel.value });
    } catch (err) {
      sel.disabled = false;
      if (msg) msg.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
    }
  });
}

// A subagent without a definition file (Claude Code's own Explore, Plan, …):
// shown while it works; only its color and room can be set (design 21 §7.3).
function temporaryDetailHtml(agent) {
  return `<p class="hint">${agent.temporary === "builtin" ? "Claude Code に最初から入っているエージェントです。" : "定義ファイル（.claude/agents/）のないエージェントです。"}作業している間だけ表示されます。名前と画像は変えられません。</p>
    <h4>服の色と働く部屋</h4>
    ${agentLookHtml(agent)}`;
}

// A file chosen for upload but not sent yet would be lost by a redraw (a main
// conversation's status changes often), so the panel waits until it is sent.
let detailShownFor = null;
// The result of an image upload stays a few seconds: the upload itself makes
// the panel redraw (like lookMsg for the look editor).
let assetMsg = { elId: null, html: "", until: 0 };
function keepAssetMsg(elId, html) {
  assetMsg = { elId, html, until: Date.now() + 5000 };
  const el = document.getElementById(elId);
  if (el) el.innerHTML = html;
}
const keptAssetMsg = (elId) => (assetMsg.elId === elId && Date.now() < assetMsg.until ? assetMsg.html : "");
function fileChosen(panel) {
  return [...panel.querySelectorAll("#agent-sprite-file, #agent-anim-files")].some((i) => i.files && i.files.length);
}

// A fold's open/closed state is recorded on the click on its summary: the
// "toggle" event fires later, and the panel may have been redrawn by then
// (the new fold's own toggle would undo the choice).
function onFoldClick(details, record) {
  const summary = details && details.querySelector(":scope > summary");
  if (!summary) return;
  summary.addEventListener("click", (e) => {
    if (e.target.closest("button")) return; // buttons in the summary (一覧 ↗ …)
    record(!details.open);
  });
  // Opened or closed another way (keyboard, a script): recorded too, unless
  // this panel was already replaced (a late event from the old fold).
  details.addEventListener("toggle", () => {
    if (details.isConnected) record(details.open);
  });
}

function renderAgentDetail() {
  const panel = document.getElementById("agent-detail-panel");
  const agent = store.selectedAgentId ? store.getAgent(store.selectedAgentId) : null;
  if (agent && detailShownFor === agent.agentId && fileChosen(panel)) return;
  detailShownFor = agent ? agent.agentId : null;

  if (!agent) {
    if (agentContexts.agentId) closedAgent(agentContexts.agentId);
    agentContexts = { agentId: null, contexts: [], nextBefore: null, loading: false, error: null };
    panel.classList.add("empty");
    panel.innerHTML = `<p class="hint">キャラクター、または一覧の項目をクリックすると詳細が表示されます。</p>`;
    return;
  }

  panel.classList.remove("empty");

  const toolsHtml = (agent.tools || []).map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join("");
  if (agentContexts.agentId !== agent.agentId) loadAgentContexts(agent.agentId, { reset: true });

  const scrollTop = panel.scrollTop;
  // A conversation's name being typed survives the redraw (its status changes often).
  const typing = panel.querySelector(".look-name");
  const kept = typing && typing.dataset.for === agent.agentId ? { value: typing.value, focused: document.activeElement === typing, edited: typing.dataset.edited === "1" } : null;
  panel.innerHTML = `
    <h3>${escapeHtml(agent.displayName)}</h3>
    <div class="meta">
      ${escapeHtml(agent.roomLabel)} ・ ${isStale(agent) ? `応答なし？（${sinceLabel(agent.updatedAt)}）` : STATUS_LABEL[agent.status] || agent.status}
      ${agent.model ? ` ・ ${escapeHtml(agent.model)} ${"★".repeat(agent.modelStars || 0)}` : ""}
    </div>
    ${isStale(agent) ? staleHelpHtml(agent) : ""}
    ${unassignedHtml(agent)}
    ${reviewHtml(agent)}
    <div class="description">${escapeHtml(agent.description || "(説明なし)")}</div>
    ${toolsHtml ? `<div class="tools">${toolsHtml}</div>` : ""}
    ${agent.task ? `<div class="meta">現在のタスク: ${escapeHtml(agent.task.title)}</div>` : ""}
    ${agent.pendingPermission ? `<div class="meta">🔒 権限待ち: ${escapeHtml(agent.pendingPermission.tool)}</div>` : ""}

    ${agent.kind === "session" ? sessionDetailHtml(agent) : agent.kind === "temporary" ? temporaryDetailHtml(agent) : `<details class="agent-reports" ${reportsOpen ? "open" : ""}>
      <summary><h4 class="ctx-title">報告（作業ごと）
        <button type="button" class="ctx-jump" data-jump="list" data-agent-id="${escapeHtml(agent.agentId)}" title="このエージェントの報告をレポート画面で見る">一覧 ↗</button>
        <button type="button" class="ctx-jump" data-jump="timeline" data-agent-id="${escapeHtml(agent.agentId)}" title="このエージェントの作業をタイムラインで見る">タイムライン ↗</button>
      </h4></summary>
      <div id="agent-contexts">${agentContextsHtml(agent)}</div>
    </details>

    <details class="agent-edit" ${agentEditOpen ? "open" : ""}>
      <summary>名前・見た目・アニメーションを変更する</summary>
      <h4>名前</h4>
      ${agentRenameHtml(agent)}

      <h4>服の色と働く部屋</h4>
      ${agentLookHtml(agent)}

      <h4>見た目</h4>
      ${agentAppearanceEditorHtml(agent)}

      <h4>アニメーション（まばたき・歩行）</h4>
      ${agentAnimationEditorHtml(agent)}
    </details>`}
  `;
  if (!lookColors) loadLookColors().then(() => renderAgentDetail());
  if (agent.kind === "session") {
    const input = panel.querySelector(".look-name");
    input.dataset.for = agent.agentId;
    input.addEventListener("input", () => (input.dataset.edited = "1"));
    if (kept && kept.edited) {
      input.value = kept.value;
      input.dataset.edited = "1";
      if (kept.focused) input.focus();
    }
    attachLookHandlers(`/api/sessions/${encodeURIComponent(agent.sessionId)}/look`);
    onFoldClick(panel.querySelector(".main-look-edit"), (open) => (mainLookOpen = open));
    attachAgentAppearanceHandlers(MAIN_LOOK_ID);
    attachAgentAnimationHandlers(MAIN_LOOK_ID);
    panel.scrollTop = scrollTop;
    return;
  }
  attachUnassignedHandlers(agent);
  attachReviewHandlers(agent);
  if (agent.kind === "temporary") {
    attachLookHandlers(`/api/agents/${encodeURIComponent(agent.agentId)}/look`);
    if (isStale(agent)) attachStaleHelpHandlers(agent);
    panel.scrollTop = scrollTop;
    return;
  }
  onFoldClick(panel.querySelector(".agent-edit"), (open) => (agentEditOpen = open));
  // Recorded on the click itself: "toggle" fires later, and the panel may have
  // been redrawn by then (its own toggle would undo the choice).
  onFoldClick(panel.querySelector(".agent-reports"), setReportsOpen);
  attachAgentContextsHandlers();

  attachAgentRenameHandlers(agent.agentId);
  attachLookHandlers(`/api/agents/${encodeURIComponent(agent.agentId)}/look`);
  attachAgentAppearanceHandlers(agent.agentId);
  attachAgentAnimationHandlers(agent.agentId);
  if (isStale(agent)) attachStaleHelpHandlers(agent);
  panel.scrollTop = scrollTop;
}

// -------------------------------------------------------- room list ---
function allRooms() {
  if (!store.rooms) return [];
  return [
    { id: store.rooms.breakRoom.id, label: store.rooms.breakRoom.label, tileUrl: store.rooms.breakRoom.tileUrl, tileUrls: store.rooms.breakRoom.tileUrls, isBreak: true },
    ...store.rooms.rooms.map((r) => ({ id: r.id, label: r.label, tileUrl: r.tileUrl, tileUrls: r.tileUrls, keywords: r.keywords, isBreak: false, isFree: r.kind === "free" })),
  ];
}

// List thumbnail: the legacy whole-room image if set, else the room's floor part.
function roomThumbUrl(room) {
  if (room.tileUrl) return room.tileUrl;
  const floor = resolveDecor(store.findRoom(room.id) || { id: room.id }).floor;
  if (floor && floor.startsWith("custom:")) return store.customParts("floor").find((p) => p.id === floor)?.url || null;
  return floor ? builtinPartDataUrl(floor) : null;
}

function renderRoomList() {
  const listEl = document.getElementById("room-list");
  const rooms = allRooms();

  listEl.innerHTML = rooms
    .map((r) => {
      const thumbUrl = roomThumbUrl(r);
      const thumbStyle = thumbUrl ? `background-image:url('${thumbUrl}');background-size:auto` : `background-color:var(--plaster)`;
      const occupants = store
        .getAgents()
        .filter((a) => (r.isBreak ? a.status === "idle" || a.status === "error" : a.roomId === r.id && a.status !== "idle"));
      return `
      <li class="list-item ${r.id === store.selectedRoomId ? "selected" : ""}" data-room-id="${r.id}">
        <span class="thumb" style="${thumbStyle}"></span>
        <span>
          <div class="name">${escapeHtml(r.label)}</div>
          <div class="role">${occupants.length}体在室</div>
        </span>
      </li>`;
    })
    .join("");

  listEl.querySelectorAll(".list-item").forEach((el) => {
    el.addEventListener("click", () => store.selectRoom(el.dataset.roomId));
  });
}

function roomRenameHtml(room) {
  return `
    <div class="row">
      <input type="text" id="room-name-input" value="${escapeHtml(room.label)}" />
      <button class="btn" id="room-name-save-btn" type="button">変更</button>
    </div>
    <div id="room-name-msg"></div>
  `;
}

function attachRoomRenameHandlers(roomId) {
  const input = document.getElementById("room-name-input");
  const btn = document.getElementById("room-name-save-btn");
  const msg = document.getElementById("room-name-msg");
  if (!btn) return;

  btn.addEventListener("click", async () => {
    const newLabel = input.value.trim();
    if (!newLabel) {
      msg.innerHTML = `<div class="appearance-error">名前を入力してください</div>`;
      return;
    }
    btn.disabled = true;
    msg.innerHTML = `<div class="appearance-notes">変更中…（保存すると画面が再読み込みされます）</div>`;
    try {
      await patchJson(`/api/rooms/${roomId}`, { label: newLabel });
      // Reload is triggered globally by the server's rooms-changed SSE event.
    } catch (err) {
      msg.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      btn.disabled = false;
    }
  });
}

function roomDeleteHtml(room) {
  if (room.isBreak) {
    return `<div class="appearance-notes">休憩所は削除できません。</div>`;
  }
  if (room.isFree) {
    return `<div class="appearance-notes">フリー部屋は削除できません。部屋が決まっていないエージェントが働く部屋です。</div>`;
  }
  return `
    <div class="row">
      <button class="btn btn-danger" id="room-delete-btn" type="button">この部屋を削除</button>
    </div>
    <div id="room-delete-msg"></div>
  `;
}

function attachRoomDeleteHandlers(roomId) {
  const btn = document.getElementById("room-delete-btn");
  const msg = document.getElementById("room-delete-msg");
  if (!btn) return;

  let confirming = false;
  btn.addEventListener("click", async () => {
    if (!confirming) {
      confirming = true;
      btn.textContent = "本当に削除しますか？（もう一度押すと削除）";
      msg.innerHTML = `<div class="appearance-error">この部屋にいるエージェントは、次に条件に合う部屋か、フリー部屋へ自動的に移動します。</div>`;
      return;
    }
    btn.disabled = true;
    try {
      await fetch(`/api/rooms/${roomId}`, { method: "DELETE" }).then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || "削除に失敗しました");
      });
      // Reload is triggered globally by the server's rooms-changed SSE event.
    } catch (err) {
      msg.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      btn.disabled = false;
      confirming = false;
      btn.textContent = "この部屋を削除";
    }
  });
}

// One whole-room image per office layout (docs/design/14-desktop-layout.md §4):
// the mobile (square) and desktop (wide) cells have different proportions.
const TILE_LAYOUTS = [
  { layout: "wide", label: "デスクトップ用（横長）" },
  { layout: "square", label: "モバイル用（正方形）" },
];

function roomAppearanceEditorHtml(room) {
  const c = store.rooms?.constraints?.roomTile;
  const urls = room.tileUrls || { [currentLayout]: room.tileUrl };
  const rows = TILE_LAYOUTS.map(({ layout, label }) => {
    const url = urls[layout];
    const rec = c?.recommendedByLayout?.[layout];
    const previewStyle = url ? `background-image:url('${url}')` : `background-color:var(--plaster)`;
    return `
      <div class="tile-layout" data-layout="${layout}">
        <div class="tile-layout-head">${label}${layout === currentLayout ? ' <span class="chip">表示中</span>' : ""}${rec ? ` ・ 推奨 ${rec.w}×${rec.h}px` : ""}</div>
        <div class="row">
          <div class="appearance-preview tile-preview-${layout}" style="${previewStyle}"></div>
          <input type="file" class="room-tile-file" accept="image/png" />
          <button class="btn room-tile-upload-btn" type="button">差し替える</button>
          ${url ? '<button class="btn btn-danger room-tile-reset-btn" type="button">外す</button>' : ""}
        </div>
        <div class="room-tile-msg"></div>
      </div>`;
  }).join("");
  const notes = c
    ? `PNG形式・${c.minSize}〜${c.maxSize}px・${fmtKB(c.maxBytes)}以下。推奨サイズと比率が違うと引き伸ばされます。画像がない配置では、内装の部品で組み立てた部屋を表示します（もう一方の画像は使いません）。`
    : "";

  return `
    <div class="appearance-editor">
      ${rows}
      <div class="appearance-notes">${notes}</div>
    </div>
  `;
}

function attachRoomAppearanceHandlers(roomId) {
  document.querySelectorAll("#room-detail-panel .tile-layout").forEach((box) => attachRoomTileHandlers(roomId, box));
}

function attachRoomTileHandlers(roomId, box) {
  const { layout } = box.dataset;
  const fileInput = box.querySelector(".room-tile-file");
  const uploadBtn = box.querySelector(".room-tile-upload-btn");
  const resetBtn = box.querySelector(".room-tile-reset-btn");
  const msgEl = box.querySelector(".room-tile-msg");
  if (!uploadBtn) return;

  uploadBtn.addEventListener("click", async () => {
    const file = fileInput.files[0];
    if (!file) {
      msgEl.innerHTML = `<div class="appearance-error">ファイルを選択してください</div>`;
      return;
    }
    uploadBtn.disabled = true;
    msgEl.innerHTML = `<div class="appearance-notes">アップロード中…</div>`;
    try {
      await postFile(`/api/rooms/${roomId}/tile?layout=${layout}`, "tile", file);
      msgEl.innerHTML = `<div class="appearance-success">✓ 差し替えました</div>`;
    } catch (err) {
      msgEl.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
    } finally {
      uploadBtn.disabled = false;
    }
  });

  if (resetBtn) {
    resetBtn.addEventListener("click", async () => {
      resetBtn.disabled = true;
      try {
        await deleteAsset(`/api/rooms/${roomId}/tile?layout=${layout}`);
        msgEl.innerHTML = `<div class="appearance-success">✓ 画像を外しました</div>`;
      } catch (err) {
        msgEl.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      } finally {
        resetBtn.disabled = false;
      }
    });
  }
}

// ------------------------------------------------------- room decor ---
// docs/design/09-ai-office-redesign.md §7: one row per slot, each with a
// dropdown (built-in + uploaded parts) and a drop target for a new PNG.
const DECOR_ROW_LABEL = {
  floor: "床",
  wall: "壁",
  rug: "敷物",
  wall1: "壁飾り（左）",
  wall2: "壁飾り（中央）",
  wall3: "壁飾り（右）",
  desk: "机（全台共通）",
  chair: "椅子（全台共通）",
  side1: "脇置き（左）",
  side2: "脇置き（右）",
};
const TOP_LEVEL_DECOR = new Set(["floor", "wall", "rug"]);

// Survives the panel rebuild that the resulting room-decor SSE event triggers.
let decorFlash = null; // { roomId, html }

function setDecorFlash(roomId, html) {
  decorFlash = { roomId, html };
  const el = document.getElementById("decor-msg");
  if (el) el.innerHTML = html;
}

function decorValue(decor, slotId) {
  return TOP_LEVEL_DECOR.has(slotId) ? decor[slotId] : decor.slots[slotId];
}

function decorSpecNote(spec) {
  const size = spec.exact ? `${spec.w}×${spec.h}px` : `最大${spec.w}×${spec.h}px`;
  return spec.opaque ? `${size}・透過不可` : size;
}

function partOptions(category) {
  const builtin = PARTS.filter((p) => p.category === category).map((p) => ({ id: p.id, label: p.label, thumb: builtinPartDataUrl(p.id) }));
  const custom = store.customParts(category).map((p) => ({ id: p.id, label: `アップロード: ${p.name}`, thumb: p.url }));
  return { builtin, custom };
}

function roomDecorEditorHtml(room) {
  const lib = store.decor;
  if (!lib) return `<p class="hint">部品ライブラリを読み込み中…</p>`;
  const raw = store.findRoom(room.id);
  const current = resolveDecor(raw);
  const defaults = resolveDecor({ id: room.id });

  const rows = lib.slots
    .filter((slot) => !(room.isBreak && slot.id === "chair")) // the break room's table has no chairs
    .map((slot) => {
      const spec = lib.spec[slot.category];
      const value = decorValue(current, slot.id);
      const def = decorValue(defaults, slot.id);
      const { builtin, custom } = partOptions(slot.category);
      const selected = [...builtin, ...custom].find((o) => o.id === value);
      const opt = (o) =>
        `<option value="${escapeHtml(o.id)}" ${o.id === value ? "selected" : ""}>${escapeHtml(o.label)}${o.id === def ? "（既定）" : ""}</option>`;
      const label = room.isBreak && slot.id === "desk" ? "テーブル" : DECOR_ROW_LABEL[slot.id];
      return `
        <div class="decor-row" data-slot="${slot.id}" data-category="${slot.category}">
          <div class="decor-thumb">${selected ? `<img src="${escapeHtml(selected.thumb)}" alt="" />` : `<span>なし</span>`}</div>
          <div class="decor-main">
            <div class="decor-head">
              <span class="decor-label">${label}</span>
              <span class="decor-spec">${decorSpecNote(spec)}</span>
              <button class="btn decor-upload-btn" type="button" title="PNGをこの行にドラッグ＆ドロップしても登録できます">画像…</button>
            </div>
            <select class="decor-select" data-slot="${slot.id}" title="${escapeHtml(selected ? selected.label : "なし")}">
              ${slot.nullable ? `<option value="" ${value ? "" : "selected"}>なし${def ? "" : "（既定）"}</option>` : ""}
              <optgroup label="標準の部品">${builtin.map(opt).join("")}</optgroup>
              ${custom.length ? `<optgroup label="アップロードした部品">${custom.map(opt).join("")}</optgroup>` : ""}
            </select>
          </div>
        </div>
      `;
    })
    .join("");

  const customAll = Object.entries(lib.custom).flatMap(([category, parts]) => parts.map((p) => ({ ...p, category })));
  const libraryHtml = customAll.length
    ? `<details class="decor-library">
        <summary>アップロードした部品（${customAll.length}）</summary>
        <ul>
          ${customAll
            .map(
              (p) => `<li><img src="${escapeHtml(p.url)}" alt="" /><span>${escapeHtml(lib.spec[p.category].label)}: ${escapeHtml(p.name)}</span>
                <button class="btn btn-danger decor-delete-btn" data-category="${p.category}" data-name="${escapeHtml(p.name)}" type="button">削除</button></li>`
            )
            .join("")}
        </ul>
        <div class="appearance-notes">削除すると、その部品を使っている部屋は既定の部品に戻ります。</div>
      </details>`
    : "";

  const flash = decorFlash && decorFlash.roomId === room.id ? decorFlash.html : "";
  return `
    <div class="decor-editor">
      ${rows}
      <input type="file" id="decor-file" accept="image/png" hidden />
      <div class="appearance-notes">PNG形式・${fmtKB(lib.maxBytes)}以下。行に画像をドラッグ＆ドロップするか「画像…」で選ぶと、規格を確認してから登録し、その場所に置きます。</div>
      <div id="decor-msg">${flash}</div>
      <div class="row">
        <button class="btn" id="decor-reset-btn" type="button" ${raw && raw.decor ? "" : "disabled"}>この部屋を初期状態に戻す</button>
      </div>
      ${libraryHtml}
    </div>
  `;
}

async function putRoomDecor(roomId, changes) {
  const res = await fetch(`/api/rooms/${roomId}/decor`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ changes }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `保存に失敗しました（HTTP ${res.status}）`);
  return body;
}

async function uploadDecorToSlot(roomId, slotId, category, file) {
  if (!file) return;
  setDecorFlash(roomId, `<div class="appearance-notes">「${escapeHtml(file.name)}」を確認しています…</div>`);
  try {
    const { part } = await postFile(`/api/decor/${category}`, "image", file);
    await store.refreshDecor(); // so the new part is in the dropdown before the room points at it
    await putRoomDecor(roomId, { [slotId]: part.id });
    setDecorFlash(roomId, `<div class="appearance-success">✓ 登録して「${escapeHtml(DECOR_ROW_LABEL[slotId])}」に置きました</div>`);
  } catch (err) {
    setDecorFlash(roomId, `<div class="appearance-error">${escapeHtml(err.message)}</div>`);
  }
}

function attachRoomDecorHandlers(roomId) {
  const fileInput = document.getElementById("decor-file");
  if (!fileInput) return;
  let pendingRow = null;

  for (const select of document.querySelectorAll("#room-detail-panel .decor-select")) {
    select.addEventListener("change", async () => {
      select.disabled = true;
      try {
        await putRoomDecor(roomId, { [select.dataset.slot]: select.value || null });
        setDecorFlash(roomId, "");
      } catch (err) {
        setDecorFlash(roomId, `<div class="appearance-error">${escapeHtml(err.message)}</div>`);
        select.disabled = false;
      }
    });
  }

  for (const row of document.querySelectorAll("#room-detail-panel .decor-row")) {
    const { slot, category } = row.dataset;
    row.querySelector(".decor-upload-btn").addEventListener("click", () => {
      pendingRow = { slot, category };
      fileInput.value = "";
      fileInput.click();
    });
    row.addEventListener("dragover", (ev) => {
      if (!ev.dataTransfer || !Array.from(ev.dataTransfer.types).includes("Files")) return;
      ev.preventDefault();
      row.classList.add("drag-over");
    });
    row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
    row.addEventListener("drop", (ev) => {
      ev.preventDefault();
      row.classList.remove("drag-over");
      uploadDecorToSlot(roomId, slot, category, ev.dataTransfer.files[0]);
    });
  }

  fileInput.addEventListener("change", () => {
    if (pendingRow) uploadDecorToSlot(roomId, pendingRow.slot, pendingRow.category, fileInput.files[0]);
  });

  const resetBtn = document.getElementById("decor-reset-btn");
  resetBtn.addEventListener("click", async () => {
    resetBtn.disabled = true;
    try {
      await deleteAsset(`/api/rooms/${roomId}/decor`);
      setDecorFlash(roomId, `<div class="appearance-success">✓ 初期状態に戻しました</div>`);
    } catch (err) {
      setDecorFlash(roomId, `<div class="appearance-error">${escapeHtml(err.message)}</div>`);
      resetBtn.disabled = false;
    }
  });

  for (const btn of document.querySelectorAll("#room-detail-panel .decor-delete-btn")) {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await deleteAsset(`/api/decor/${btn.dataset.category}/${btn.dataset.name}`);
        setDecorFlash(roomId, `<div class="appearance-success">✓ 部品「${escapeHtml(btn.dataset.name)}」を削除しました</div>`);
      } catch (err) {
        setDecorFlash(roomId, `<div class="appearance-error">${escapeHtml(err.message)}</div>`);
        btn.disabled = false;
      }
    });
  }
}

function renderRoomDetail() {
  const panel = document.getElementById("room-detail-panel");
  const room = store.selectedRoomId ? allRooms().find((r) => r.id === store.selectedRoomId) : null;

  if (!room) {
    panel.classList.add("empty");
    panel.innerHTML = `<p class="hint">部屋をクリックすると名前や見た目を編集できます。</p>`;
    return;
  }

  panel.classList.remove("empty");
  const keywordsHtml = room.isFree
    ? `<div class="meta">部屋が決まっていないエージェントが働く部屋です。ここにエージェントがいるときは、そのエージェントの働く部屋を決めてください（エージェントの詳細で選べます）。メインの会話（★）も、部屋を選ばない間はここで作業します。</div>`
    : room.keywords?.length
      ? `<div class="meta">判定キーワード: ${room.keywords.map((k) => escapeHtml(k)).join(", ")}</div>`
      : "";

  const scrollTop = panel.scrollTop;
  panel.innerHTML = `
    <h3>${escapeHtml(room.label)}</h3>
    ${keywordsHtml}

    <h4>名前</h4>
    ${roomRenameHtml(room)}

    <h4>内装</h4>
    ${roomDecorEditorHtml(room)}

    <h4>背景画像（全面・旧方式）</h4>
    ${roomAppearanceEditorHtml(room)}

    <h4>削除</h4>
    ${roomDeleteHtml(room)}
  `;

  attachRoomRenameHandlers(room.id);
  attachRoomDecorHandlers(room.id);
  attachRoomAppearanceHandlers(room.id);
  attachRoomDeleteHandlers(room.id);
  panel.scrollTop = scrollTop;
}

// -------------------------------------------------------- room add ---
function initRoomAddForm() {
  const toggleBtn = document.getElementById("room-add-toggle-btn");
  const form = document.getElementById("room-add-form");
  const labelInput = document.getElementById("room-add-label");
  const keywordsInput = document.getElementById("room-add-keywords");
  const submitBtn = document.getElementById("room-add-submit-btn");
  const cancelBtn = document.getElementById("room-add-cancel-btn");
  const msg = document.getElementById("room-add-msg");

  toggleBtn.addEventListener("click", () => {
    form.hidden = !form.hidden;
    if (!form.hidden) labelInput.focus();
  });

  cancelBtn.addEventListener("click", () => {
    form.hidden = true;
    labelInput.value = "";
    keywordsInput.value = "";
    msg.innerHTML = "";
  });

  submitBtn.addEventListener("click", async () => {
    const label = labelInput.value.trim();
    if (!label) {
      msg.innerHTML = `<div class="appearance-error">部屋名を入力してください</div>`;
      return;
    }
    const keywords = keywordsInput.value
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);

    submitBtn.disabled = true;
    msg.innerHTML = `<div class="appearance-notes">作成中…</div>`;
    try {
      await postJson("/api/rooms", { label, keywords });
      // Reload is triggered globally by the server's rooms-changed SSE event.
    } catch (err) {
      msg.innerHTML = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      submitBtn.disabled = false;
    }
  });
}

// -------------------------------------------------------- connection ---
function renderConnection(connected) {
  const badge = document.getElementById("conn-status");
  badge.textContent = connected ? "接続中" : "切断";
  badge.className = `badge ${connected ? "badge-online" : "badge-offline"}`;
}

export function initHud() {
  initViewSwitcher();
  initRoomAddForm();
  document.addEventListener("village:jump", (e) => {
    if (e.detail.to === "office") openContext(e.detail.agentId, e.detail.seq);
  });

  store.subscribe((type, data) => {
    if (type === "select" && data.agentId) revealAgentGroup(data.agentId);
    if (["snapshot", "agent-change", "agent-removed", "select", "asset-change", "stale-changed"].includes(type)) {
      renderAgentList();
      renderAgentDetail();
    }
    if (["rooms", "select-room", "asset-change", "snapshot", "agent-change", "agent-removed", "room-decor", "decor-library"].includes(type)) {
      renderRoomList();
    }
    // The room panel holds dropdowns and file pickers, so it's only rebuilt
    // when something it shows changed — not on every agent status update,
    // which would close an open dropdown mid-selection.
    const roomDetailChanged =
      ["rooms", "select-room", "snapshot", "decor-library"].includes(type) ||
      (type === "asset-change" && data.assetKind === "room") ||
      (type === "room-decor" && data.roomIds.includes(store.selectedRoomId));
    if (roomDetailChanged) {
      if (type === "select-room") decorFlash = null;
      renderRoomDetail();
    }
    if (type === "connection") {
      renderConnection(store.connected);
    }
    if (type === "rooms") renderAgentList();
    if (type === "unread-changed") {
      renderAgentList();
      redrawAgentContexts();
    }
    if (type === "report-added" && data.agentId === agentContexts.agentId) {
      loadAgentContexts(data.agentId, { reset: true, keepCount: true });
    }
  });

  setInterval(() => {
    const el = document.getElementById("server-time");
    el.textContent = store.serverTime ? `最終更新: ${new Date(store.serverTime).toLocaleTimeString("ja-JP")}` : "";
    tickPermissionElapsed();
    tickContextElapsed();
  }, 1000);

  renderConnection(false);
}
