// 「部屋の割り振り」の表（docs/design/21-starter-kit-and-room-fixes.md §8.4）。
// プロジェクトの全エージェントと、いま入っている部屋・その理由・印を一覧にし、
// まとめて部屋を決める。保存先は agents/config/appearance.json（定義ファイルは
// 書き換えない）。部屋を足すと画面が読み込み直されるので、選んだ内容を先に保存し、
// 読み込み後に表を開き直す。

import { store, isDummyAgent } from "./store.js";

const REOPEN_KEY = "agentVillage.reopenAssign";
const HOW_LABEL = {
  chosen: "選んだ部屋",
  name: "名前から",
  description: "説明文から",
  none: "決まらない",
};

let onlyMarked = false;
let draft = new Map(); // agentId -> roomId chosen in the table (not saved yet)
let message = "";

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Agents with a definition (and built-ins at work). Conversations are the
// user's own seats, showcase characters are not real agents.
function rows() {
  return store
    .getAgents()
    .filter((a) => a.kind !== "session" && !isDummyAgent(a))
    .sort((a, b) => rank(a) - rank(b) || a.displayName.localeCompare(b.displayName, "ja"));
}
const rank = (a) => (a.roomCheck === "unassigned" ? 0 : a.roomCheck === "review" ? 1 : 2);

function why(a) {
  if (a.missingRoom) return `定義の room: ${a.missingRoom} の部屋がない`;
  if (a.roomHow === "chosen") return a.look && a.look.room ? "画面で選んだ部屋" : "定義の room:";
  return HOW_LABEL[a.roomHow] || "";
}

function mark(a) {
  if (a.roomCheck === "unassigned") return `<span class="as-mark unassigned">📍 部屋未設定</span>`;
  if (a.roomCheck === "review") return `<span class="as-mark review">🔍 要確認</span>`;
  return `<span class="as-mark ok">✓</span>`;
}

function roomOptions(selected) {
  const rooms = (store.rooms && store.rooms.rooms) || [];
  return rooms.map((r) => `<option value="${escapeHtml(r.id)}"${r.id === selected ? " selected" : ""}>${escapeHtml(r.label)}</option>`).join("");
}

function render() {
  const dialog = document.getElementById("assign-dialog");
  if (!dialog) return;
  const all = rows();
  const list = onlyMarked ? all.filter((a) => a.roomCheck) : all;
  const unassigned = all.filter((a) => a.roomCheck === "unassigned").length;
  const review = all.filter((a) => a.roomCheck === "review").length;
  // What is being typed into "＋ 部屋を足す" survives the redraw.
  const keep = ["as-add-label", "as-add-keywords"].map((id) => [id, document.getElementById(id)?.value || ""]);
  const changed = [...draft].filter(([id, room]) => {
    const a = store.getAgent(id);
    return a && (room !== a.roomId || a.roomCheck);
  }).length;

  document.getElementById("assign-body").innerHTML = `
    <p>エージェントごとに、働く部屋を決めます。いまの部屋は、名前と説明から自動で決めたものです。
      <b>📍 部屋未設定</b>（決まらなかった）と <b>🔍 要確認</b>（説明文から決めた）を確かめて、「まとめて決める」を押してください。
      選んだ部屋はダッシュボードに保存され、定義ファイル（.claude/agents/）は書き換えません。</p>
    <div class="as-summary">エージェント ${all.length}人 ・ 部屋未設定 <b>${unassigned}</b> ・ 要確認 <b>${review}</b>
      <label class="as-filter"><input type="checkbox" id="as-only"${onlyMarked ? " checked" : ""} /> 印の付いたものだけ表示</label></div>
    ${unassigned >= 3 ? `<div class="setup-banner warn">部屋が決まらないエージェントが ${unassigned}人います。合う部屋がないときは、下の「＋ 部屋を足す」で役割に合う部屋を作ってください。</div>` : ""}
    ${
      list.length
        ? `<table class="assign-table">
      <thead><tr><th>エージェント</th><th>説明</th><th>部屋</th><th>理由</th><th></th></tr></thead>
      <tbody>${list
        .map((a) => {
          const sel = draft.has(a.agentId) ? draft.get(a.agentId) : a.roomId;
          return `<tr data-agent-id="${escapeHtml(a.agentId)}"${a.roomCheck ? ` class="marked"` : ""}>
            <td class="as-name">${escapeHtml(a.displayName)}${a.kind === "temporary" ? ` <span class="cfg-meta">（最初から入っている）</span>` : ""}</td>
            <td class="as-desc" title="${escapeHtml(a.description || "")}">${escapeHtml((a.description || "").slice(0, 60))}${(a.description || "").length > 60 ? "…" : ""}</td>
            <td><select class="as-room" aria-label="${escapeHtml(a.displayName)} の部屋">${roomOptions(sel)}</select></td>
            <td class="as-why">${escapeHtml(why(a))}</td>
            <td>${mark(a)}</td>
          </tr>`;
        })
        .join("")}</tbody></table>`
        : `<p class="hint">${onlyMarked ? "印の付いたエージェントはいません。" : "エージェントがいません。Claude Code で /agents と打つと作れます。"}</p>`
    }
    <div class="as-add">
      <input type="text" id="as-add-label" placeholder="新しい部屋の名前（例: 文書部屋）" />
      <input type="text" id="as-add-keywords" placeholder="判定キーワード（カンマ区切り、任意）" />
      <button class="btn" type="button" id="as-add-btn">＋ 部屋を足す</button>
    </div>
    <div id="assign-msg" role="status">${message}</div>`;
  for (const [id, value] of keep) document.getElementById(id).value = value;
  const save = document.getElementById("assign-save");
  save.disabled = !list.length;
  save.textContent = changed ? `まとめて決める（${changed}件の変更）` : "まとめて決める";
}

// What "まとめて決める" saves: every row shown, so the 要確認 ones become
// confirmed too. A row already decided by the screen or room: with the same
// room is left alone.
function payload() {
  const rooms = {};
  for (const tr of document.querySelectorAll("#assign-body tr[data-agent-id]")) {
    const id = tr.dataset.agentId;
    const a = store.getAgent(id);
    const room = tr.querySelector(".as-room").value;
    if (!a || (a.roomHow === "chosen" && a.roomId === room)) continue;
    rooms[id] = room;
  }
  return rooms;
}

async function saveAll() {
  const rooms = payload();
  if (!Object.keys(rooms).length) {
    message = `<div class="appearance-success">変更はありません</div>`;
    render();
    return true;
  }
  const res = await fetch("/api/agents/rooms", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rooms }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  draft = new Map();
  message = `<div class="appearance-success">✓ ${body.saved}人の部屋を決めました</div>`;
  return true;
}

async function addRoom() {
  const label = document.getElementById("as-add-label").value.trim();
  const keywords = document.getElementById("as-add-keywords").value.split(/[,、]/).map((s) => s.trim()).filter(Boolean);
  if (!label) {
    message = `<div class="appearance-error">部屋の名前を入力してください</div>`;
    return render();
  }
  try {
    await saveAll(); // the page reloads when the room is added
    try {
      sessionStorage.setItem(REOPEN_KEY, "1");
    } catch {
      // storage blocked: the table just does not reopen by itself
    }
    const res = await fetch("/api/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label, keywords }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    message = `<div class="appearance-notes">部屋を足しました。画面を読み込み直します…</div>`;
    render();
  } catch (err) {
    try {
      sessionStorage.removeItem(REOPEN_KEY);
    } catch {
      // ignore
    }
    message = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
    render();
  }
}

export function openAssign() {
  const dialog = document.getElementById("assign-dialog");
  draft = new Map();
  message = "";
  render();
  if (!dialog.open) dialog.showModal();
}

export function initAssign() {
  const dialog = document.getElementById("assign-dialog");
  if (!dialog) return;
  document.addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest("[data-open-assign]")) openAssign();
  });
  dialog.addEventListener("click", async (e) => {
    if (e.target === dialog || e.target.closest(".assign-close")) return dialog.close();
    if (e.target.closest("#as-add-btn")) return addRoom();
    if (e.target.closest("#assign-save")) {
      const btn = e.target.closest("#assign-save");
      btn.disabled = true;
      try {
        await saveAll();
      } catch (err) {
        message = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      }
      render();
    }
  });
  dialog.addEventListener("change", (e) => {
    if (e.target.id === "as-only") {
      onlyMarked = e.target.checked;
      render();
    } else if (e.target.classList.contains("as-room")) {
      draft.set(e.target.closest("tr").dataset.agentId, e.target.value);
      message = "";
      render();
    }
  });
  // Agents change while the table is open (a save, a rename, a new agent).
  store.subscribe((type) => {
    if (dialog.open && (type === "agent-change" || type === "agent-removed")) render();
  });
  let reopen = false;
  try {
    reopen = sessionStorage.getItem(REOPEN_KEY) === "1";
    sessionStorage.removeItem(REOPEN_KEY);
  } catch {
    // ignore
  }
  if (reopen) openAssign();
}
