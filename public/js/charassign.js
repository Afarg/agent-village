// 「キャラの割り当て」の表（docs/design/22-auto-character-assignment.md §5・§6）。
// プロジェクトの全エージェントと、使うキャラ（一覧のアイコン・オフィスのアニメーション）を
// 一覧にし、おまかせ（ビジネス → 足りなければカジュアル → 動物）で割り当てたり、
// 1人ずつ選んだりして、まとめて保存する。保存先は agents/config/appearance.json
// （定義ファイルは書き換えない）。アニメーションをクリックすると、大きく見られる。

import { store, isDummyAgent } from "./store.js";

let starters = []; // [{ id, spriteUrl, iconUrl, animation }] in the order they are handed out
let plan = new Map(); // agentId -> starter id おまかせ would give (from the server, not saved)
let draft = new Map(); // agentId -> value chosen in the table: "" (おまかせ), starter id, "plain"
let redo = false;
let onlyMarked = false;
let message = "";
let timer = null;
let tick = 0;

const MAIN_DEFAULT = "business-character-b"; // the ★ conversations (design 21 §10)

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Agents with a definition. Conversations, built-ins at work and showcase
// characters are left out (they have no definition to give a character to).
function rows() {
  return store
    .getAgents()
    .filter((a) => a.kind !== "session" && a.kind !== "temporary" && !isDummyAgent(a))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, "ja"));
}

// What the agent uses now: own | plain | definition | chosen | auto | none
function current(a) {
  const st = a.starter;
  if (!st && (a.spriteUrl || a.animation)) return { kind: "own" };
  if (st && st.plain) return { kind: "plain", id: st.id };
  if (st) return { kind: st.source || (st.auto ? "auto" : "chosen"), id: st.id };
  return { kind: "none" };
}

function initialValue(a) {
  const cur = current(a);
  if (cur.kind === "own") return "own";
  if (cur.kind === "plain") return "plain";
  if (cur.kind === "auto" || cur.kind === "none") return "";
  return cur.id;
}

const valueOf = (a) => (draft.has(a.agentId) ? draft.get(a.agentId) : initialValue(a));

// The character the row will use (null: colored figure / own image / none).
function target(a) {
  const v = valueOf(a);
  if (v === "own" || v === "plain") return null;
  if (v === "") {
    if (plan.has(a.agentId)) return plan.get(a.agentId);
    const cur = current(a);
    return cur.kind === "auto" ? cur.id : null;
  }
  return v;
}

// "new" (gets a character by おまかせ), "changed" (chosen in the table), or ""
function markOf(a) {
  const v = valueOf(a);
  const cur = current(a);
  if (v !== initialValue(a)) return "changed";
  if (v === "" && plan.has(a.agentId) && plan.get(a.agentId) !== cur.id) return "new";
  return "";
}

const HOW = {
  own: ["自分の画像", "own"],
  plain: ["色の人形", "plain"],
  definition: ["定義の look:", "ok"],
  chosen: ["画面で選んだ", "ok"],
  auto: ["自動", "auto"],
  none: ["未割り当て", "new"],
};

function starterById(id) {
  return starters.find((s) => s.id === id) || null;
}

// Frames of the front view (or the first view): { idle: [...], walk: [...] }
function framesOf(animation) {
  const views = animation && animation.views;
  if (!views) return null;
  const v = views.front || Object.values(views)[0];
  return v && v.idle && v.idle.length ? { idle: v.idle, walk: v.walk && v.walk.length ? v.walk : v.idle.slice(0, 1) } : null;
}

// What a row shows: { icon, frames, name }
function showOf(a) {
  const t = target(a);
  if (t) {
    const s = starterById(t);
    return { icon: s && s.iconUrl ? s.iconUrl : s && s.spriteUrl, frames: s && framesOf(s.animation), name: t };
  }
  const v = valueOf(a);
  if (v === "own") return { icon: a.iconUrl || a.spriteUrl, frames: framesOf(a.animation), name: "" };
  return { icon: null, frames: null, name: "" };
}

function selectHtml(a) {
  const v = valueOf(a);
  if (v === "own") return `<select class="as-room ca-pick" disabled aria-label="${escapeHtml(a.displayName)} のキャラ"><option>自分の画像（変えない）</option></select>`;
  const auto = target(a) && v === "" ? `：${escapeHtml(target(a))}` : "";
  const opts = [`<option value=""${v === "" ? " selected" : ""}>おまかせ（自動${auto}）</option>`]
    .concat(starters.map((s) => `<option value="${escapeHtml(s.id)}"${v === s.id ? " selected" : ""}>${escapeHtml(s.id)}</option>`))
    .concat([`<option value="plain"${v === "plain" ? " selected" : ""}>色の人形にする</option>`]);
  return `<select class="as-room ca-pick" aria-label="${escapeHtml(a.displayName)} のキャラ">${opts.join("")}</select>`;
}

function iconHtml(a, show) {
  if (show.icon) return `<img class="ca-icon" src="${escapeHtml(show.icon)}" alt="">`;
  return `<span class="ca-icon ca-fig" style="--fig:${escapeHtml(a.paletteMain || "#94b0c2")}" title="色の人形"></span>`;
}

function animHtml(a, show) {
  if (!show.frames) return `<span class="ca-note">${valueOf(a) === "plain" ? "アニメーションなし（服の色を選べます）" : "アニメーションなし"}</span>`;
  const f = escapeHtml(JSON.stringify(show.frames));
  return `<button type="button" class="ca-anim-btn" data-preview="${escapeHtml(a.agentId)}" title="クリックで大きく見る" aria-label="${escapeHtml(a.displayName)} のアニメーションを大きく見る">
      <span class="ca-anim" data-mode="idle" data-frames="${f}"></span><span class="ca-anim" data-mode="walk" data-frames="${f}"></span></button>`;
}

function render() {
  const dialog = document.getElementById("charassign-dialog");
  if (!dialog) return;
  const all = rows();
  const list = onlyMarked ? all.filter((a) => markOf(a) || current(a).kind === "none") : all;
  const counts = { new: 0, auto: 0, definition: 0, chosen: 0, own: 0, plain: 0, none: 0 };
  for (const a of all) {
    const m = markOf(a);
    if (m === "new") counts.new++;
    else counts[current(a).kind]++;
  }
  // the same character on two or more rows (the ★ conversations count too)
  const uses = new Map([[MAIN_DEFAULT, 1]]);
  for (const a of all) {
    const t = target(a);
    if (t) uses.set(t, (uses.get(t) || 0) + 1);
  }
  const dup = [...uses.values()].filter((n) => n > 1).length;
  const changes = Object.keys(payload()).length;

  document.getElementById("charassign-body").innerHTML = `
    <p>エージェントごとに、使うキャラ（一覧のアイコン・オフィスのアニメーション）を決めます。<b>おまかせ</b>にすると、アプリに同梱した標準キャラを
      <b>ビジネス → 足りなければカジュアル → 動物</b> の順に、まだ使われていないものから配ります。
      決めたキャラはダッシュボードに保存され、定義ファイル（.claude/agents/）は書き換えません。アニメーションをクリックすると大きく見られます。</p>
    <div class="as-summary">エージェント ${all.length}人 ・ 新しく割り当て <b>${counts.new}</b> ・ 自動 ${counts.auto} ・ 定義の look: ${counts.definition} ・ 画面で選んだ ${counts.chosen} ・ 自分の画像 ${counts.own} ・ 色の人形 ${counts.plain}${counts.none ? ` ・ 未割り当て <b>${counts.none}</b>` : ""} ・ 同じキャラの重なり <b>${dup}</b>
      <label class="as-filter"><input type="checkbox" id="ca-redo"${redo ? " checked" : ""} /> 自動で割り当てたものも配り直す</label>
      <label class="as-filter ca-filter2"><input type="checkbox" id="ca-only"${onlyMarked ? " checked" : ""} /> 印の付いたものだけ表示</label></div>
    ${
      list.length
        ? `<table class="assign-table ca-table">
      <thead><tr><th>アイコン</th><th>エージェント</th><th>説明</th><th>アニメーション</th><th>キャラ</th><th>決め方</th></tr></thead>
      <tbody>${list
        .map((a) => {
          const show = showOf(a);
          const m = markOf(a);
          const [label, cls] = m === "new" ? ["🆕 新しく割り当て", "new"] : m === "changed" ? ["✎ 変更（未保存）", "new"] : HOW[current(a).kind];
          return `<tr data-agent-id="${escapeHtml(a.agentId)}"${m ? ` class="marked"` : ""}>
            <td>${iconHtml(a, show)}</td>
            <td class="as-name">${escapeHtml(a.displayName)}<div class="cfg-meta">${escapeHtml(a.roomLabel || "")}</div></td>
            <td class="as-desc" title="${escapeHtml(a.description || "")}">${escapeHtml((a.description || "").slice(0, 50))}${(a.description || "").length > 50 ? "…" : ""}</td>
            <td class="ca-anims">${animHtml(a, show)}</td>
            <td>${selectHtml(a)}</td>
            <td><span class="ca-how ${cls}">${label}</span></td>
          </tr>`;
        })
        .join("")}</tbody></table>`
        : `<p class="hint">${onlyMarked ? "印の付いたエージェントはいません。" : "エージェントがいません。Claude Code で /agents と打つと作れます。"}</p>`
    }
    <h3 class="ca-pool-title">同梱の標準キャラ（${starters.length}体・配る順）</h3>
    <div class="ca-pool">${starters
      .map((s) => {
        const n = uses.get(s.id) || 0;
        return `<span class="ca-pool-item${n ? " used" : ""}" title="${escapeHtml(s.id)}${s.id === MAIN_DEFAULT ? "（★ メインの会話）" : ""}"><img src="${escapeHtml(s.iconUrl || s.spriteUrl)}" alt=""><small>${escapeHtml(s.id.replace("-character", ""))}</small>${n ? `<small class="ca-used">使用中${n > 1 ? `×${n}` : ""}</small>` : ""}</span>`;
      })
      .join("")}</div>
    <p class="cfg-meta">★ メインの会話は、この表とは別に ${MAIN_DEFAULT} を使います（会話の詳細の「見た目・アニメーションを変更する」から変更）。</p>
    <div id="charassign-msg" role="status">${message}</div>`;
  const save = document.getElementById("charassign-save");
  save.disabled = !changes;
  save.textContent = changes ? `まとめて決める（${changes}件の変更）` : "まとめて決める";
  paintFrames();
}

// What "まとめて決める" saves: only rows that change.
function payload() {
  const looks = {};
  for (const a of rows()) {
    const v = valueOf(a);
    const m = markOf(a);
    if (!m) continue;
    if (v === "") {
      const t = target(a);
      looks[a.agentId] = t ? `auto:${t}` : "auto";
    } else if (v !== "own") looks[a.agentId] = v;
  }
  return looks;
}

async function loadPlan() {
  try {
    const res = await fetch(`/api/agents/looks/plan?redo=${redo ? 1 : 0}`);
    plan = new Map(Object.entries(res.ok ? (await res.json()).plan || {} : {}));
  } catch {
    plan = new Map();
  }
}

async function loadStarters() {
  if (starters.length) return;
  try {
    const res = await fetch("/api/looks");
    starters = res.ok ? (await res.json()).starters || [] : [];
  } catch {
    starters = [];
  }
}

async function saveAll() {
  const looks = payload();
  if (!Object.keys(looks).length) {
    message = `<div class="appearance-success">変更はありません</div>`;
    return;
  }
  const res = await fetch("/api/agents/looks", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ looks }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  draft = new Map();
  redo = false;
  await loadPlan();
  message = `<div class="appearance-success">✓ ${body.saved}人のキャラを決めました</div>`;
}

// ---- the small moving previews (one timer while a dialog is open) ----------
function frameFor(frames, mode) {
  if (mode === "walk") return frames.walk[Math.floor(tick / 3) % frames.walk.length];
  // blink for one beat every ~2.4 s, like the office
  return frames.idle.length > 1 && tick % 24 === 0 ? frames.idle[1] : frames.idle[0];
}

function paintFrames() {
  document.querySelectorAll("#charassign-dialog .ca-anim, #charpreview-dialog .ca-anim").forEach((el) => {
    let frames;
    try {
      frames = JSON.parse(el.dataset.frames);
    } catch {
      return;
    }
    const url = frameFor(frames, el.dataset.mode);
    if (el.dataset.shown !== url) {
      el.style.backgroundImage = `url('${url}')`;
      el.dataset.shown = url;
    }
  });
}

function startTimer() {
  if (timer) return;
  timer = setInterval(() => {
    tick++;
    paintFrames();
  }, 100);
}

function stopTimerIfClosed() {
  const a = document.getElementById("charassign-dialog");
  const b = document.getElementById("charpreview-dialog");
  if (timer && !(a && a.open) && !(b && b.open)) {
    clearInterval(timer);
    timer = null;
  }
}

// ---- the big preview (design 22 §6) -----------------------------------------
function openPreview(agentId) {
  const a = store.getAgent(agentId);
  const dialog = document.getElementById("charpreview-dialog");
  if (!a || !dialog) return;
  const show = showOf(a);
  if (!show.frames) return;
  const f = escapeHtml(JSON.stringify(show.frames));
  const still = (label, url) => `<figure class="cp-frame"><img src="${escapeHtml(url)}" alt=""><figcaption>${label}</figcaption></figure>`;
  document.getElementById("charpreview-title").textContent = `アニメーション: ${a.displayName}`;
  document.getElementById("charpreview-body").innerHTML = `
    <p class="cfg-meta">${show.name ? `キャラ: <b>${escapeHtml(show.name)}</b>` : "自分の画像・アニメーション"}（オフィスと同じ速さで動かしています）</p>
    <div class="cp-main">
      ${show.icon ? `<figure class="cp-frame"><img class="cp-icon" src="${escapeHtml(show.icon)}" alt=""><figcaption>一覧のアイコン</figcaption></figure>` : ""}
      <figure class="cp-frame"><span class="ca-anim cp-big" data-mode="idle" data-frames="${f}"></span><figcaption>待機（まばたき）</figcaption></figure>
      <figure class="cp-frame"><span class="ca-anim cp-big" data-mode="walk" data-frames="${f}"></span><figcaption>歩行</figcaption></figure>
    </div>
    <h3 class="ca-pool-title">1枚ずつ</h3>
    <div class="cp-stills">${show.frames.idle.map((u, i) => still(i ? "まばたき" : "立ち", u)).join("")}${show.frames.walk.map((u, i) => still(`歩行 ${i + 1}`, u)).join("")}</div>`;
  if (!dialog.open) dialog.showModal();
  startTimer();
  paintFrames();
}

// ---- the button's mark: agents with no character at all ----------------------
function updateButton() {
  const dot = document.querySelector("#char-assign-btn .char-btn-dot");
  if (!dot) return;
  const n = rows().filter((a) => current(a).kind === "none").length;
  dot.hidden = !n;
  dot.textContent = n ? String(n) : "";
}

export async function openCharAssign() {
  const dialog = document.getElementById("charassign-dialog");
  draft = new Map();
  redo = false;
  message = "";
  await Promise.all([loadStarters(), loadPlan()]);
  render();
  if (!dialog.open) dialog.showModal();
  startTimer();
}

export function initCharAssign() {
  const dialog = document.getElementById("charassign-dialog");
  const preview = document.getElementById("charpreview-dialog");
  if (!dialog) return;
  document.addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest("[data-open-charassign]")) openCharAssign();
  });
  dialog.addEventListener("click", async (e) => {
    if (e.target === dialog || e.target.closest(".charassign-close")) return dialog.close();
    const pv = e.target.closest("[data-preview]");
    if (pv) return openPreview(pv.dataset.preview);
    if (e.target.closest("#charassign-redo")) {
      // every おまかせ row: where the rule sends it now (not saved yet)
      for (const a of rows()) if (valueOf(a) !== "own" && valueOf(a) !== "plain" && (current(a).kind === "auto" || current(a).kind === "none")) draft.set(a.agentId, "");
      await loadPlan();
      message = `<div class="appearance-notes">おまかせの行き先を計算し直しました。「まとめて決める」で保存します。</div>`;
      return render();
    }
    if (e.target.closest("#charassign-save")) {
      const btn = e.target.closest("#charassign-save");
      btn.disabled = true;
      try {
        await saveAll();
      } catch (err) {
        message = `<div class="appearance-error">${escapeHtml(err.message)}</div>`;
      }
      render();
    }
  });
  dialog.addEventListener("change", async (e) => {
    if (e.target.id === "ca-only") {
      onlyMarked = e.target.checked;
      render();
    } else if (e.target.id === "ca-redo") {
      redo = e.target.checked;
      await loadPlan();
      message = "";
      render();
    } else if (e.target.classList.contains("ca-pick")) {
      draft.set(e.target.closest("tr").dataset.agentId, e.target.value);
      message = "";
      render();
    }
  });
  dialog.addEventListener("close", stopTimerIfClosed);
  if (preview) {
    preview.addEventListener("click", (e) => {
      if (e.target === preview || e.target.closest(".charpreview-close")) preview.close();
    });
    preview.addEventListener("close", stopTimerIfClosed);
  }
  // Agents change while the table is open (a save, a new agent, an upload).
  store.subscribe((type) => {
    if (type === "agent-change" || type === "agent-removed" || type === "snapshot") {
      updateButton();
      if (dialog.open) render();
    }
  });
  updateButton();
}
