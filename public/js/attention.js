// 操作待ち: everything that waits for the user, across all projects, with
// 許可 / 拒否 right in the list (docs/design/19-multi-project-and-approval.md §5.6-§5.7).
//
// Cards are kept per request and never rebuilt while shown, so a half-typed
// reason survives updates. Buttons are dead for a moment whenever a card
// appears or moves: a click meant for one request must not land on another.
import { showTab, setTabLabelHTML, isTabVisible } from "./dock.js";
import { store } from "./store.js";
import { notify, setAttentionCount } from "./alerts.js";
import { pageUrlFor } from "./api.js";
import { focusTerminal } from "./terminal.js";

const LOCK_MS = 700;
const DONE_MS = 3000;
const TOAST_MS = 8000;

let data = { waits: [], idle: [], settings: { enabled: false, subagentWaitSec: 60 }, access: "ok", accessMessage: null };
let loaded = false;
let loadSeq = 0;
let known = new Set(); // request ids already announced
let toastTimer = null;
const cards = new Map(); // key -> { el, sig, item, lockTimer }
const finished = new Map(); // requestId -> { item, text, error }
const busy = new Set();

const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.className = v;
    else if (k === "onclick") el.addEventListener("click", v);
    else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
  return out;
}

// ---- what is being approved ----------------------------------------------------
// Characters that are invisible or reorder text could make a command look like
// another one; show them as [U+202E]. Newlines and tabs stay as they are.
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
export function visible(text) {
  return String(text)
    .replace(/\r\n/g, "\n")
    .replace(HIDDEN, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}]`);
}

const FIELDS = {
  command: "コマンド",
  file_path: "対象のファイル",
  notebook_path: "対象のファイル",
  url: "開く URL",
  old_string: "変更前",
  new_string: "変更後",
  content: "書き込む内容",
  prompt: "指示",
  description: "Claude の説明",
};

// Known fields first with a label; everything else as JSON, so nothing is left out.
function inputView(input) {
  const rest = { ...input };
  const rows = [];
  for (const [key, label] of Object.entries(FIELDS)) {
    if (typeof rest[key] !== "string") continue;
    rows.push(h("div", { class: "at-label" }, label), h("pre", { class: "at-code", tabindex: "0" }, visible(rest[key]) || "（空）"));
    delete rest[key];
  }
  if (Object.keys(rest).length) rows.push(h("div", { class: "at-label" }, rows.length ? "そのほかの指定" : "内容"), h("pre", { class: "at-code", tabindex: "0" }, visible(JSON.stringify(rest, null, 2))));
  return h("div", { class: "at-input" }, ...rows);
}

// ---- actions ---------------------------------------------------------------------
const SENT = {
  permission: { allow: "許可を送りました。", deny: (m) => `拒否${m ? "と理由" : ""}を送りました。端末で先に許可していた場合は、止まりません。` },
  question: { allow: "回答を送りました。", deny: (m) => `答えずに断ることを${m ? "理由と一緒に" : ""}送りました。` },
  plan: { allow: "計画の承認を送りました。この後の書き込みは、1件ずつ許可を求めてきます。", deny: () => "修正の依頼を送りました。Claude が計画を書き直します。" },
};

async function answer(item, behavior, message, answers) {
  if (busy.has(item.requestId)) return;
  busy.add(item.requestId);
  setButtons(cards.get(item.requestId));
  // "sent", not "done": the terminal may have said yes already (design 19 §8).
  const sent = SENT[item.kind] || SENT.permission;
  let text = behavior === "allow" ? sent.allow : behavior === "deny" ? sent.deny(message) : null;
  let error = false;
  try {
    await api("POST", `/api/attention/${encodeURIComponent(item.requestId)}/answer`, { behavior, inputHash: item.inputHash, ...(message ? { message } : {}), ...(answers ? { answers } : {}) });
  } catch (err) {
    text = err.message;
    error = true;
  }
  busy.delete(item.requestId);
  if (text) {
    finished.set(item.requestId, { item, text, error });
    setTimeout(() => {
      finished.delete(item.requestId);
      render();
    }, error ? DONE_MS * 2 : DONE_MS);
  }
  render();
  load();
}

async function openProject(project, btn, hash = "") {
  if (project.current) {
    document.querySelector('#view-switcher .tab-btn[data-view="office"]')?.click();
    return;
  }
  btn.disabled = true;
  try {
    if (!project.registered) await api("POST", "/api/projects", { path: project.path });
    // Opens that project in this browser tab (design 19 §6.2).
    const r = await api("POST", "/api/projects/switch", { path: project.path });
    window.location.assign((r.url || pageUrlFor(project.pid, false)) + hash);
  } catch (err) {
    btn.disabled = false;
    say(err.message, true);
  }
}

async function dismiss(body) {
  try {
    await api("POST", "/api/attention/dismiss", body);
  } catch (err) {
    say(err.message, true);
  }
  load();
}

async function saveSettings(patch) {
  try {
    data.settings = (await api("PUT", "/api/approvals/settings", patch)).settings;
    say("保存しました", false);
  } catch (err) {
    say(err.message, true);
  }
  renderSettings();
  load();
}

function say(text, isError) {
  const el = $("attention-msg");
  el.textContent = text;
  el.className = isError ? "appearance-error" : "appearance-success";
  el.hidden = false;
  clearTimeout(say.timer);
  say.timer = setTimeout(() => (el.hidden = true), 6000);
}

// ---- cards -------------------------------------------------------------------------
function elapsed(iso) {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}時間${Math.floor((s % 3600) / 60)}分`;
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function head(project, name, since) {
  const label = project.registered || project.current ? project.label : `${project.label}（未登録）`;
  return h(
    "div",
    { class: "at-head" },
    h("button", { type: "button", class: "at-project", title: `${project.path}\n${project.current ? "オフィスを開く" : project.registered ? "このプロジェクトに切り替える" : "登録して、このプロジェクトに切り替える"}`, onclick: (e) => openProject(project, e.currentTarget) }, visible(label)),
    h("span", { class: "at-name" }, visible(name)),
    h("span", { class: "at-time", "data-since": since }, elapsed(since))
  );
}

const nameOf = (w) => w.agentType || w.sessionTitle || "メインの会話";

// Where the conversation runs (design 19 §7): a dashboard terminal can be opened
// from here; a terminal outside the dashboard can only be named.
function terminalLine(item) {
  if (item.terminalId) {
    const go = (e) => {
      if (!item.project.current) return openProject(item.project, e.currentTarget, `#terminal=${item.terminalId}`);
      if (!focusTerminal(item.terminalId)) say("その会話の端末のタブは、もう閉じられています", true);
    };
    return h("div", { class: "at-term" }, h("button", { type: "button", class: "btn at-open-term", onclick: go, title: "この会話が動いている、ダッシュボードの端末のタブを開きます" }, "⌨ 会話の端末を開く"));
  }
  if (data.access !== "ok") return null;
  return h("div", { class: "at-term at-outside", title: item.project.path }, `ダッシュボードの外の端末（PowerShell など）で動いている会話です。題名とフォルダ（${visible(item.project.path)}）で探してください`);
}

// AskUserQuestion: one block per question; multiSelect gives checkboxes. The
// last choice of each is free text (「その他」). Returns { el, read } where read()
// is the answers object, or a message saying what is missing.
let formSeq = 0;
function questionForm(input) {
  const blocks = [];
  const el = h("div", { class: "at-questions" });
  const msgEl = h("div", { class: "at-form-msg", role: "alert" });
  for (const q of Array.isArray(input.questions) ? input.questions : []) {
    if (!q || typeof q.question !== "string") continue;
    const name = `atq-${++formSeq}`;
    const multi = q.multiSelect === true;
    const box = h("fieldset", { class: "at-question" }, h("legend", { class: "at-label" }, visible(q.header ? `${q.header}: ${q.question}` : q.question)));
    const choices = [];
    for (const o of Array.isArray(q.options) ? q.options : []) {
      if (!o || typeof o.label !== "string") continue;
      const input = h("input", { type: multi ? "checkbox" : "radio", name, value: o.label });
      choices.push(input);
      box.append(h("label", { class: "at-choice" }, input, h("span", { class: "at-choice-label" }, visible(o.label)), o.description ? h("span", { class: "at-choice-desc" }, visible(o.description)) : null));
    }
    const otherPick = h("input", { type: multi ? "checkbox" : "radio", name, value: "", "aria-label": "その他" });
    const other = h("input", { type: "text", class: "at-other-input", maxlength: "1000", placeholder: "その他（自由に入力）", "aria-label": `その他の回答: ${q.question}` });
    other.addEventListener("input", () => (otherPick.checked = other.value.trim() !== ""));
    box.append(h("label", { class: "at-choice at-other" }, otherPick, other));
    blocks.push({ q, choices, otherPick, other });
    box.addEventListener("change", () => (msgEl.textContent = ""));
    el.append(box);
  }
  const read = () => {
    const answers = {};
    for (const { q, choices, otherPick, other } of blocks) {
      const picked = choices.filter((c) => c.checked).map((c) => c.value);
      if (otherPick.checked && other.value.trim()) picked.push(other.value.trim());
      // Several choices are joined with ", " — what the terminal sends too (§7 検証 P).
      if (!picked.length) return `「${q.question}」に答えてください`;
      answers[q.question] = picked.join(", ");
    }
    return blocks.length ? answers : "質問を読み取れませんでした。端末で答えてください";
  };
  return { el, read, msg: msgEl };
}

function waitCard(w) {
  const who = w.agentType ? `サブエージェント${w.sessionTitle ? `（会話: ${w.sessionTitle}）` : ""}` : "メインの会話";
  const el = h("div", { class: "at-card", "data-request-id": w.requestId }, head(w.project, nameOf(w), w.requestedAt));
  const sub = h("div", { class: "at-sub" }, `${visible(who)}・${visible(w.tool || "（不明）")}`);
  el.append(sub);
  const term = w.agentType ? null : terminalLine(w);
  if (!w.answerable) {
    const what = { question: "質問への回答を待っています。", plan: "計画の承認を待っています。", permission: "実行の許可を待っています。" }[w.kind];
    el.append(h("div", { class: "at-sub" }, `${what}会話を開いている端末で答えてください。`));
    if (term) el.append(term);
    if (!w.connected && data.access === "ok") el.append(h("div", { class: "at-actions" }, h("button", { type: "button", class: "btn", onclick: () => dismiss({ requestId: w.requestId }) }, "一覧から消す")));
    return el;
  }
  if (w.expiresAt) sub.append(h("span", { class: "at-left", "data-until": w.expiresAt }, leftText(w.expiresAt)));
  if (w.kind === "question") return questionCard(el, w, term);
  if (w.kind === "plan") return planCard(el, w, term);

  const reason = h("input", { type: "text", class: "at-reason-input", maxlength: "500", placeholder: "例: 先にテストを直して", "aria-label": "拒否の理由（なくても送れます）" });
  const main = h("div", { class: "at-actions" });
  const deny = h("div", { class: "at-deny", hidden: true });
  const toggle = (on) => {
    main.hidden = on;
    deny.hidden = !on;
    if (on) reason.focus();
    lock(cards.get(w.requestId));
  };
  main.append(
    h("button", { type: "button", class: "btn at-allow", "data-act": "allow", onclick: () => answer(w, "allow") }, "許可"),
    h("button", { type: "button", class: "btn at-no", "data-act": "deny", onclick: () => toggle(true) }, "拒否"),
    h("button", { type: "button", class: "btn", "data-act": "release", title: "画面では答えず、端末の確認画面で答えます", onclick: () => answer(w, "release") }, "端末で答える")
  );
  deny.append(
    h("div", { class: "at-label" }, "拒否の理由（なくても送れます）"),
    reason,
    h(
      "div",
      { class: "at-actions" },
      h("button", { type: "button", class: "btn at-no", "data-act": "deny-send", onclick: () => answer(w, "deny", reason.value.trim()) }, "拒否を送る"),
      h("button", { type: "button", class: "btn", "data-act": "deny-back", onclick: () => toggle(false) }, "戻る")
    )
  );
  el.append(inputView(w.input), main, deny);
  if (term) el.append(term);
  return el;
}

const releaseBtn = (w) => h("button", { type: "button", class: "btn", "data-act": "release", title: "画面では答えず、端末の確認画面で答えます", onclick: () => answer(w, "release") }, "端末で答える");

function questionCard(el, w, term) {
  const form = questionForm(w.input);
  const msg = form.msg;
  const send = () => {
    const a = form.read();
    if (typeof a === "string") {
      msg.textContent = a;
      return;
    }
    msg.textContent = "";
    answer(w, "allow", null, a);
  };
  el.append(
    h("div", { class: "at-sub" }, "質問に答えてください。"),
    form.el,
    msg,
    h("div", { class: "at-actions" }, h("button", { type: "button", class: "btn at-allow", "data-act": "answer", onclick: send }, "回答を送る"), releaseBtn(w))
  );
  if (term) el.append(term);
  return el;
}

// ExitPlanMode: the whole plan, then 進める (allow with the original input, §3 M)
// or 修正を頼む (deny with what to change, §3 N).
function planCard(el, w, term) {
  const plan = typeof w.input.plan === "string" ? w.input.plan : JSON.stringify(w.input, null, 2);
  const reason = h("textarea", { class: "at-reason-input at-plan-reason", maxlength: "2000", rows: "3", placeholder: "例: テストを先に書く手順を足して", "aria-label": "直してほしいところ" });
  const main = h("div", { class: "at-actions" });
  const fix = h("div", { class: "at-deny", hidden: true });
  const toggle = (on) => {
    main.hidden = on;
    fix.hidden = !on;
    if (on) reason.focus();
    lock(cards.get(w.requestId));
  };
  main.append(
    h("button", { type: "button", class: "btn at-allow", "data-act": "allow", onclick: () => answer(w, "allow") }, "この計画で進める"),
    h("button", { type: "button", class: "btn at-no", "data-act": "deny", onclick: () => toggle(true) }, "修正を頼む"),
    releaseBtn(w)
  );
  fix.append(
    h("div", { class: "at-label" }, "直してほしいところ"),
    reason,
    h(
      "div",
      { class: "at-actions" },
      h("button", { type: "button", class: "btn at-no", "data-act": "deny-send", onclick: () => answer(w, "deny", reason.value.trim() ? `計画の修正をお願いします: ${reason.value.trim()}` : "計画の修正をお願いします") }, "修正の依頼を送る"),
      h("button", { type: "button", class: "btn", "data-act": "deny-back", onclick: () => toggle(false) }, "戻る")
    )
  );
  el.append(h("div", { class: "at-label" }, "計画"), h("pre", { class: "at-code at-plan", tabindex: "0" }, visible(plan) || "（空）"), main, fix);
  if (term) el.append(term);
  return el;
}

function idleCard(s) {
  return h(
    "div",
    { class: "at-card at-idle" },
    head(s.project, s.sessionTitle || "新しい会話", s.since),
    s.terminalId ? terminalLine(s) : null,
    data.access === "ok" ? h("button", { type: "button", class: "at-x", "aria-label": "一覧から消す", title: "一覧から消す（会話はそのまま残ります）", onclick: () => dismiss({ sessionId: s.sessionId }) }, "×") : null
  );
}

const doneCard = (f) => h("div", { class: `at-card at-done${f.error ? " error" : ""}`, role: "status" }, `${visible(f.item.project.label)}・${visible(nameOf(f.item))}: ${f.text}`);

const leftText = (iso) => `・あと${Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 1000))}秒で端末に移ります`;

// ---- rendering -----------------------------------------------------------------------
function setButtons(card) {
  if (!card) return;
  const off = !!card.lockTimer || busy.has(card.key);
  for (const b of card.el.querySelectorAll("[data-act]")) b.disabled = off;
}

function lock(card) {
  if (!card) return;
  clearTimeout(card.lockTimer);
  card.lockTimer = setTimeout(() => {
    card.lockTimer = null;
    setButtons(card);
  }, LOCK_MS);
  setButtons(card);
}

const lockAll = () => cards.forEach(lock);

function renderGroup(id, entries) {
  const box = $(id);
  box.parentElement.hidden = entries.length === 0;
  let at = box.firstElementChild;
  for (const [key, sig, build] of entries) {
    let card = cards.get(key);
    if (!card || card.sig !== sig) {
      const el = build();
      if (card) {
        clearTimeout(card.lockTimer);
        if (at === card.el) at = el;
        card.el.replaceWith(el);
      }
      card = { key, sig, el, lockTimer: null, top: null };
      cards.set(key, card);
    }
    if (card.el === at) at = at.nextElementSibling;
    else box.insertBefore(card.el, at);
  }
}

function render() {
  const before = new Map([...cards.values()].map((c) => [c, c.el.isConnected ? c.el.getBoundingClientRect().top : null]));
  const waits = data.waits.filter((w) => !finished.has(w.requestId));
  const open = [...waits.filter((w) => w.answerable).map((w) => ({ at: w.requestedAt, w })), ...[...finished.values()].map((f) => ({ at: f.item.requestedAt, f, w: f.item }))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const proj = (p) => JSON.stringify([p.path, p.label, p.registered, p.current]);
  const groups = [
    ["attention-open", open.map(({ w, f }) => (f ? [w.requestId, `done:${f.text}`, () => doneCard(f)] : [w.requestId, `open:${w.inputHash}:${w.sessionTitle}:${w.terminalId}:${proj(w.project)}`, () => waitCard(w)]))],
    ["attention-terminal", waits.filter((w) => !w.answerable).map((w) => [w.requestId, `term:${w.connected}:${data.access}:${w.sessionTitle}:${w.terminalId}:${proj(w.project)}`, () => waitCard(w)])],
    ["attention-idle", data.idle.map((s) => [`idle:${s.sessionId}`, `${s.since}:${s.sessionTitle}:${data.access}:${s.terminalId}:${proj(s.project)}`, () => idleCard(s)])],
  ];
  const keep = new Set(groups.flatMap(([, entries]) => entries.map((e) => e[0])));
  for (const [key, card] of cards) {
    if (keep.has(key)) continue;
    clearTimeout(card.lockTimer);
    card.el.remove();
    cards.delete(key);
  }
  for (const [id, entries] of groups) renderGroup(id, entries);
  for (const card of cards.values()) {
    const was = before.get(card);
    if (was === undefined || was === null || Math.abs(was - card.el.getBoundingClientRect().top) > 1) lock(card);
    else setButtons(card);
  }

  const n = waits.length;
  $("attention-empty").hidden = keep.size > 0 || !loaded;
  const btn = $("attention-btn");
  btn.classList.toggle("has", n > 0);
  btn.querySelector("b").textContent = n;
  btn.setAttribute("aria-label", `操作待ち ${n}件`);
  btn.title = n ? `${n}件が、あなたの操作を待っています（全プロジェクト）` : "操作を待っているものはありません（全プロジェクト）";
  setTabLabelHTML("attention", `操作待ち${n ? ` <span class="count-badge">${n}</span>` : ""}`);
  setAttentionCount(n);
  renderNote();
}

function renderNote() {
  const note = $("attention-note");
  let text = "";
  if (data.access !== "ok") text = `会話の名前と内容の表示、画面からの許可・拒否は、今の開き方では使えません。${data.accessMessage || ""}`;
  else if (!data.settings.enabled && data.waits.some((w) => w.kind === "permission")) text = "下の「画面からの許可・拒否」をオンにすると、次の許可待ちから、ここで答えられます。";
  note.textContent = text;
  note.hidden = !text;
}

function renderSettings() {
  const { enabled, subagentWaitSec } = data.settings;
  const usable = data.access === "ok";
  const box = $("approval-enabled");
  box.checked = enabled;
  box.disabled = !usable;
  const sec = $("approval-wait");
  if (document.activeElement !== sec) sec.value = subagentWaitSec;
  sec.disabled = !usable;
  $("approval-wait-save").disabled = !usable;
  $("approval-state").textContent = enabled ? "オン" : "オフ";
}

// ---- new arrivals ------------------------------------------------------------------------
function announce(fresh) {
  if (!fresh.length) return;
  const w = fresh[fresh.length - 1];
  const what = { question: "質問への回答", plan: "計画の承認", permission: `${w.tool} の許可` }[w.kind];
  for (const x of fresh) {
    // alerts.js already notifies for the characters of the project on screen.
    if (x.project.current && x.agentType && store.getAgents().some((a) => a.pendingPermission && (a.agentId === x.agentType || a.displayName === x.agentType))) continue;
    notify(`wait-${x.requestId}`, `🔒 ${x.project.label}`, `${nameOf(x)} が${x.kind === "permission" ? `${x.tool} の許可` : x.kind === "plan" ? "計画の承認" : "質問への回答"}を待っています`, openList);
  }
  if (isTabVisible("attention")) return;
  const toast = $("attention-toast");
  toast.textContent = visible(`${w.project.label}の「${nameOf(w)}」が、${what}を待っています${fresh.length > 1 ? `（ほか${fresh.length - 1}件）` : ""}。押すと内容を開きます。`);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.hidden = true), TOAST_MS);
}

function openList() {
  $("attention-toast").hidden = true;
  document.querySelector('#view-switcher .tab-btn[data-view="office"]')?.click();
  showTab("attention");
}

async function load() {
  const seq = ++loadSeq;
  let next;
  try {
    next = await api("GET", "/api/attention");
  } catch {
    return; // offline: keep the last list; reconnecting loads again
  }
  if (seq !== loadSeq) return; // a newer answer is on its way
  data = next;
  // The conversation characters' names (design 19 §6.3); this page passed the token check.
  store.setSessionTitles(data.titles);
  const fresh = data.waits.filter((w) => !known.has(w.requestId));
  known = new Set(data.waits.map((w) => w.requestId));
  const first = !loaded;
  loaded = true;
  render();
  renderSettings();
  if (!first) announce(fresh);
  if (!data.waits.length) $("attention-toast").hidden = true;
}

export function initAttention() {
  $("attention-btn").addEventListener("click", openList);
  $("attention-toast").addEventListener("click", openList);
  $("approval-enabled").addEventListener("change", (e) => saveSettings({ enabled: e.target.checked }));
  $("approval-wait-save").addEventListener("click", () => saveSettings({ subagentWaitSec: $("approval-wait").value.trim() === "" ? null : Number($("approval-wait").value) }));
  // The list just came into view under the pointer.
  document.addEventListener("dock:activate", (e) => {
    if (e.detail.id === "attention") lockAll();
  });
  store.subscribe((type) => {
    if (type === "attention-changed" || (type === "connection" && store.connected)) load();
  });
  setInterval(() => {
    for (const el of document.querySelectorAll("#tab-attention [data-since]")) el.textContent = elapsed(el.dataset.since);
    for (const el of document.querySelectorAll("#tab-attention [data-until]")) el.textContent = leftText(el.dataset.until);
  }, 1000);
  load();
}
