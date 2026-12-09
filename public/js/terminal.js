// Embedded terminals — docs/design/17-dashboard-terminal.md.
//
// Each tab shows one server-side pseudo-terminal (claude or a shell) through
// xterm.js over a WebSocket. Tabs live in the dock (dock.js) and can be moved
// between the bottom panel and the sidebar; moving only re-fits the xterm, the
// process on the server keeps running.
import { registerTab, unregisterTab, setTabLabel, showTab, setAddHandler, toggleBottom, bottomShown, resetLayout } from "./dock.js";

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const NARROW_COLS = 80;
const views = new Map(); // id -> view
let status = null;

// ---- small helpers --------------------------------------------------------------
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error || `HTTP ${res.status}`);
    err.reason = json.reason;
    throw err;
  }
  return json;
}

// A <dialog> built on demand; resolves with the clicked button's value (or null).
function ask({ title, html, buttons, input }) {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "term-dialog";
    dlg.innerHTML = `<form method="dialog" class="term-dialog-inner">
      <h2>${esc(title)}</h2>
      <div class="term-dialog-body">${html || ""}</div>
      ${input ? `<input type="text" class="term-dialog-input" maxlength="40" value="${esc(input.value || "")}" aria-label="${esc(input.label)}" />` : ""}
      <div class="term-dialog-buttons">${buttons
        .map((b) => `<button type="submit" class="btn${b.primary ? " primary" : ""}${b.danger ? " danger" : ""}" value="${esc(b.value)}"${b.needs ? ` data-needs="${esc(b.needs)}" disabled` : ""}>${esc(b.label)}</button>`)
        .join("")}</div>
    </form>`;
    document.body.appendChild(dlg);
    const field = dlg.querySelector(".term-dialog-input");
    dlg.querySelectorAll("[data-needs]").forEach((btn) => {
      const box = dlg.querySelector(`#${btn.dataset.needs}`);
      if (box) box.addEventListener("change", () => (btn.disabled = !box.checked));
    });
    dlg.addEventListener("close", () => {
      const v = dlg.returnValue || null;
      dlg.remove();
      resolve(v && field ? { value: v, text: field.value } : v);
    });
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.close("");
    });
    dlg.showModal();
    (field || dlg.querySelector(".btn.primary") || dlg.querySelector("button"))?.focus();
    if (field) field.select();
  });
}

function toast(text) {
  const el = document.getElementById("term-toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), 6000);
}

// ---- one terminal tab -------------------------------------------------------------
function makePanel(info) {
  const el = document.createElement("div");
  el.className = "tab-panel term-panel";
  el.dataset.term = info.id;
  el.innerHTML = `<div class="term-host"></div>
    <div class="term-narrow" hidden>狭いと表示が崩れます（広げてください）</div>
    <div class="term-overlay" hidden></div>`;
  return el;
}

function tabLabel(info) {
  return `${info.kind === "claude" ? "⌨" : "›"} ${info.title}`;
}

function addView(info, { activate = false, area } = {}) {
  if (views.has(info.id)) return views.get(info.id);
  const el = makePanel(info);
  const v = { id: info.id, info, el, term: null, fit: null, ws: null, closing: false, retry: 0, exited: !info.alive };
  views.set(info.id, v);
  applyLook(v); // panel background before xterm exists
  registerTab({
    id: info.id,
    label: tabLabel(info),
    el,
    kind: "term",
    closable: true,
    area,
    activate,
    onClose: () => closeTerminal(v),
    onRename: () => renameTerminal(v),
  });
  // xterm can only measure its font once visible, so it is created lazily.
  v.ro = new ResizeObserver(() => {
    if (!el.offsetParent) return;
    if (!v.term) createXterm(v);
    else fitView(v);
  });
  v.ro.observe(el);
  return v;
}

// ---- look: font size and colors (design 19 §7.2) -------------------------------------
// Kept in this browser for every project; applied to every open terminal at once.
const LOOK_KEY = "agentVillage.terminalLook";
const SIZES = { s: { label: "小", px: 12 }, m: { label: "中", px: 13 }, l: { label: "大", px: 16 } };
const THEMES = {
  dark: { label: "黒", theme: { background: "#14100c", foreground: "#f5e9d3", cursor: "#e8a33d", cursorAccent: "#14100c", selectionBackground: "rgba(232, 163, 61, 0.35)" } },
  navy: { label: "紺", theme: { background: "#0f1a2e", foreground: "#e6edf7", cursor: "#e8a33d", cursorAccent: "#0f1a2e", selectionBackground: "rgba(120, 170, 255, 0.35)" } },
  light: {
    label: "白",
    // Pale ANSI colors are darkened so text written for a dark background stays readable.
    theme: { background: "#fbf8f2", foreground: "#2a2018", cursor: "#b5651d", cursorAccent: "#fbf8f2", selectionBackground: "rgba(181, 101, 29, 0.3)", black: "#2a2018", white: "#6b6258", brightBlack: "#7a6f64", brightWhite: "#3a3029", yellow: "#8a5d00", brightYellow: "#755000", cyan: "#0f6e78", brightCyan: "#0b5a62", green: "#2f6b1f", brightGreen: "#28591a" },
  },
};
export function terminalLook() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(LOOK_KEY) || "{}") || {};
  } catch {
    // broken value: the defaults
  }
  return { size: SIZES[saved.size] ? saved.size : "m", theme: THEMES[saved.theme] ? saved.theme : "dark" };
}

function applyLook(v) {
  const look = terminalLook();
  v.el.style.background = THEMES[look.theme].theme.background;
  if (!v.term) return;
  v.term.options.fontSize = SIZES[look.size].px;
  v.term.options.theme = THEMES[look.theme].theme;
  fitView(v); // a new font size means new rows and columns
}

export function setTerminalLook(patch) {
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify({ ...terminalLook(), ...patch }));
  } catch {
    // private mode: this page only
  }
  for (const v of views.values()) applyLook(v);
}

// Other browser tabs follow.
window.addEventListener("storage", (e) => {
  if (e.key === LOOK_KEY) for (const v of views.values()) applyLook(v);
});

function lookItems() {
  const look = terminalLook();
  const mark = (on) => (on ? "✓ " : "　");
  return [
    { note: "文字の大きさ" },
    ...Object.entries(SIZES).map(([k, s]) => ({ label: `${mark(look.size === k)}${s.label}（${s.px}px）`, run: () => setTerminalLook({ size: k }) })),
    { note: "配色" },
    ...Object.entries(THEMES).map(([k, t]) => ({ label: `${mark(look.theme === k)}${t.label}`, run: () => setTerminalLook({ theme: k }) })),
  ];
}

function createXterm(v) {
  const look = terminalLook();
  const term = new window.Terminal({
    allowProposedApi: true, // unicode11 addon
    cursorBlink: true,
    fontFamily: '"Cascadia Mono", Consolas, Menlo, "MS Gothic", monospace',
    fontSize: SIZES[look.size].px,
    scrollback: 5000,
    macOptionIsMeta: true,
    macOptionClickForcesSelection: true,
    theme: THEMES[look.theme].theme,
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new window.WebLinksAddon.WebLinksAddon((e, uri) => window.open(uri, "_blank", "noopener")));
  const uni = new window.Unicode11Addon.Unicode11Addon();
  term.loadAddon(uni);
  term.unicode.activeVersion = "11";
  term.open(v.el.querySelector(".term-host"));
  v.term = term;
  v.fit = fit;

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // Ctrl+` toggles the panel, as in VS Code
    if (e.ctrlKey && e.key === "`") {
      toggleBottom();
      return false;
    }
    // Ctrl+Shift+C copies (Ctrl+C stays "interrupt" for claude/the shell).
    // Ctrl+Shift+V and Cmd+V paste through the browser's own paste event.
    if (!IS_MAC && e.ctrlKey && e.shiftKey && (e.key === "C" || e.key === "c")) {
      const sel = term.getSelection();
      if (sel) navigator.clipboard?.writeText(sel).catch(() => {});
      return false;
    }
    if (!IS_MAC && e.ctrlKey && e.shiftKey && (e.key === "V" || e.key === "v")) return false; // let the paste event through
    return true;
  });
  // Right click: copy when something is selected, otherwise paste (like Windows Terminal).
  v.el.querySelector(".term-host").addEventListener("contextmenu", async (e) => {
    e.preventDefault();
    const sel = term.getSelection();
    try {
      if (sel) {
        await navigator.clipboard.writeText(sel);
        term.clearSelection();
      } else {
        const text = await navigator.clipboard.readText();
        if (text) term.paste(text);
      }
    } catch {
      toast(IS_MAC ? "コピーは Cmd+C、貼り付けは Cmd+V を使ってください" : "コピーは Ctrl+Shift+C、貼り付けは Ctrl+Shift+V を使ってください");
    }
  });
  term.onData((d) => send(v, { t: "in", d }));
  term.onResize(({ cols, rows }) => {
    send(v, { t: "resize", cols, rows });
    updateNarrow(v);
  });
  fitView(v);
  connect(v);
}

function fitView(v) {
  if (!v.fit || !v.el.offsetParent) return;
  try {
    v.fit.fit();
  } catch {
    // not measurable yet
  }
  updateNarrow(v);
}

function updateNarrow(v) {
  const narrow = v.term && v.info.kind === "claude" && v.term.cols < NARROW_COLS;
  v.el.querySelector(".term-narrow").hidden = !narrow;
}

function send(v, msg) {
  if (v.ws && v.ws.readyState === WebSocket.OPEN) v.ws.send(JSON.stringify(msg));
}

function overlay(v, html) {
  const el = v.el.querySelector(".term-overlay");
  el.hidden = !html;
  el.innerHTML = html || "";
}

function connect(v) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/api/terminal?id=${encodeURIComponent(v.id)}`);
  v.ws = ws;
  ws.onopen = () => {
    v.retry = 0;
    if (!v.exited) overlay(v, "");
    send(v, { t: "resize", cols: v.term.cols, rows: v.term.rows });
  };
  ws.onmessage = (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (m.t === "replay") {
      v.term.reset();
      v.term.write(m.d);
    } else if (m.t === "out") {
      v.term.write(m.d);
    } else if (m.t === "info" && m.terminal) {
      v.info = m.terminal;
      setTabLabel(v.id, tabLabel(v.info));
    } else if (m.t === "exit") {
      v.exited = true;
      showExited(v, m.code);
    }
  };
  ws.onclose = async (ev) => {
    if (v.closing || ev.code === 4000) return;
    // The server may have restarted (terminal gone) or the network blipped.
    overlay(v, `<div class="term-overlay-box">再接続中…</div>`);
    const delay = Math.min(5000, 500 * 2 ** v.retry++);
    setTimeout(async () => {
      if (v.closing) return;
      try {
        const { terminals } = await api("GET", "/api/terminals");
        if (!terminals.some((t) => t.id === v.id)) {
          overlay(v, `<div class="term-overlay-box">このターミナルはもうありません（ダッシュボードのサーバーが再起動した可能性があります）。<div class="term-overlay-actions"><button type="button" class="btn" data-act="dismiss">タブを閉じる</button></div></div>`);
          v.el.querySelector('[data-act="dismiss"]').onclick = () => dropView(v);
          return;
        }
      } catch {
        // server unreachable: keep retrying
      }
      connect(v);
    }, delay);
  };
}

function showExited(v, code) {
  const again = v.info.kind === "claude" ? "もう一度起動（前回の続き）" : "もう一度開く";
  overlay(
    v,
    `<div class="term-overlay-box">終了しました${code ? `（コード ${esc(code)}）` : ""}。
      <div class="term-overlay-actions"><button type="button" class="btn primary" data-act="again">${again}</button><button type="button" class="btn" data-act="close">タブを閉じる</button></div></div>`,
  );
  v.el.querySelector('[data-act="again"]').onclick = async () => {
    const area = document.getElementById("hud-sidebar").contains(v.el) ? "side" : "bottom";
    await dropView(v);
    openTerminal(v.info.kind, v.info.kind === "claude" ? "continue" : "new", area);
  };
  v.el.querySelector('[data-act="close"]').onclick = () => dropView(v);
}

async function dropView(v) {
  v.closing = true;
  try {
    v.ws?.close();
  } catch {
    // ignore
  }
  v.ro?.disconnect();
  v.term?.dispose();
  views.delete(v.id);
  unregisterTab(v.id);
  try {
    await api("DELETE", `/api/terminals/${encodeURIComponent(v.id)}`);
  } catch {
    // already gone
  }
}

async function closeTerminal(v) {
  if (!v.exited) {
    const what = v.info.kind === "claude" ? "Claude Code の会話" : "シェル";
    const ok = await ask({
      title: `「${v.info.title}」を閉じますか？`,
      html: `<p>${what}を終了します。作業の途中であれば、そこで止まります。</p>`,
      buttons: [
        { label: "キャンセル", value: "" },
        { label: "終了して閉じる", value: "yes", primary: true, danger: true },
      ],
    });
    if (ok !== "yes") return;
  }
  await dropView(v);
}

async function renameTerminal(v) {
  const r = await ask({ title: "タブの名前", input: { label: "タブの名前", value: v.info.title }, buttons: [{ label: "キャンセル", value: "" }, { label: "変更する", value: "ok", primary: true }] });
  if (!r || r.value !== "ok" || !r.text.trim()) return;
  try {
    const { terminal } = await api("PATCH", `/api/terminals/${encodeURIComponent(v.id)}`, { title: r.text });
    v.info = terminal;
    setTabLabel(v.id, tabLabel(terminal));
  } catch (err) {
    toast(err.message);
  }
}

async function openTerminal(kind, mode, area) {
  try {
    const { terminal } = await api("POST", "/api/terminals", { kind, mode, cols: 120, rows: 30 });
    addView(terminal, { activate: true, area });
    showTab(terminal.id);
  } catch (err) {
    toast(err.message);
  }
}

// ---- menus ------------------------------------------------------------------------------
function launchItems(area) {
  return [
    { label: "⌨ 新しい会話（claude）", run: () => openTerminal("claude", "new", area) },
    { label: "⌨ 前回の会話の続き（claude --continue）", run: () => openTerminal("claude", "continue", area) },
    { label: `› ${status.shellLabel} を開く`, run: () => openTerminal("shell", "new", area) },
  ];
}

function popMenu(anchor, items) {
  document.getElementById("term-pop-menu")?.remove();
  const menu = document.createElement("div");
  menu.id = "term-pop-menu";
  menu.className = "dock-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = items.map((it, i) => (it.sep ? `<hr />` : it.note ? `<p class="dock-menu-note">${it.note}</p>` : `<button type="button" role="menuitem" data-i="${i}">${esc(it.label)}</button>`)).join("");
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - m.width - 8))}px`;
  menu.style.top = `${r.bottom + 4 + m.height > window.innerHeight ? Math.max(8, r.top - m.height - 4) : r.bottom + 4}px`;
  menu.querySelector("button")?.focus();
  menu.addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]");
    if (!b) return;
    menu.remove();
    items[Number(b.dataset.i)].run();
  });
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") menu.remove();
  });
  setTimeout(() => {
    const off = (e) => {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener("pointerdown", off);
      }
    };
    document.addEventListener("pointerdown", off);
  });
}

function headerItems() {
  if (!status.available) return [{ note: `ターミナルの部品を読み込めませんでした。<br>${esc(status.loadError || "")}` }];
  if (status.access === "not-loopback" || status.access === "bad-host") return [{ note: esc(status.accessMessage) }];
  if (status.access === "no-token")
    return [{ note: "ターミナルを使うには、ダッシュボードを起動したときに表示された URL（<code>?token=</code> 付き）から開き直してください。<br>一度開けば、30 日間はこのままの URL で使えます。" }];
  if (!status.enabled) return [{ label: "ターミナル機能を ON にする…", run: enableFlow }];
  return [
    ...launchItems(null),
    { sep: true },
    { label: bottomShown() ? "下のパネルを隠す（Ctrl+`）" : "下のパネルを表示する（Ctrl+`）", run: () => toggleBottom() },
    { label: "タブの配置を最初に戻す", run: resetLayout },
    { sep: true },
    ...lookItems(),
    { label: "終了…（会話とシェルを止めるか選ぶ）", run: quitFlow },
    { sep: true },
    { label: "ターミナル機能を OFF にする…", run: disableFlow },
  ];
}

async function enableFlow() {
  const shell = esc(status.shellLabel);
  const r = await ask({
    title: "ターミナル機能を ON にしますか？",
    html: `<p>このダッシュボードの中で、<b>Claude Code（claude）</b>と<b>${shell}</b>を動かせるようになります。ターミナルで操作するのと同じように、この PC のファイルを読み書きしたり、コマンドを実行したりできます。</p>
      <ul>
        <li>使えるのはこの PC のブラウザからだけです（127.0.0.1 限定・起動時の合言葉・接続元の確認で、他のサイトや他の PC からは使えません）。</li>
        <li>Claude のログイン情報は、このアプリでは扱いません。この PC の claude が、いつものログインのまま動きます。</li>
        <li>Claude Code の許可設定（permissions）はそのまま効きます。</li>
      </ul>
      <label class="term-dialog-check"><input type="checkbox" id="term-enable-ack" /> 内容を理解しました</label>`,
    buttons: [
      { label: "キャンセル", value: "" },
      { label: "ON にする", value: "yes", primary: true, needs: "term-enable-ack" },
    ],
  });
  if (r !== "yes") return;
  try {
    status = await api("PUT", "/api/terminal/settings", { enabled: true });
    await refresh();
    openTerminal("claude", "new", null);
  } catch (err) {
    toast(err.message);
  }
}

async function disableFlow() {
  const r = await ask({
    title: "ターミナル機能を OFF にしますか？",
    html: `<p>動いている会話とシェルを<b>すべて終了</b>してから OFF にします（ほかのプロジェクトで動いているものも含みます）。</p>`,
    buttons: [
      { label: "キャンセル", value: "" },
      { label: "終了して OFF にする", value: "yes", primary: true, danger: true },
    ],
  });
  if (r !== "yes") return;
  try {
    await api("DELETE", "/api/terminals?scope=all");
    status = await api("PUT", "/api/terminal/settings", { enabled: false });
  } catch (err) {
    toast(err.message);
  }
  for (const v of [...views.values()]) {
    v.closing = true;
    v.ws?.close();
    v.ro?.disconnect();
    v.term?.dispose();
    views.delete(v.id);
    unregisterTab(v.id);
  }
  await refresh();
}

// §6.3: a browser can't offer choices when its tab is closed, so the choice is made here.
async function quitFlow() {
  let list = [];
  try {
    list = (await api("GET", "/api/terminals")).terminals.filter((t) => t.alive);
  } catch {
    // show the dialog anyway
  }
  const rows = list.length
    ? `<ul class="term-quit-list">${list.map((t) => `<li>${t.kind === "claude" ? "⌨" : "›"} ${esc(t.title)}</li>`).join("")}</ul>`
    : `<p>このプロジェクトで動いている会話・シェルはありません。</p>`;
  const r = await ask({
    title: "ダッシュボードを閉じる前に",
    html: `<p>会話とシェルをどうしますか？</p>${rows}
      <p class="term-dialog-hint">「動かし続ける」を選ぶと、ブラウザを閉じても作業は止まりません。次にダッシュボードを開くと、続きが表示されます。「すべて終了する」は、ほかのプロジェクトで動いているものも止めます。</p>`,
    buttons: [
      { label: "キャンセル", value: "" },
      { label: "すべて終了する", value: "stop", danger: true },
      { label: "動かし続ける", value: "keep", primary: true },
    ],
  });
  if (r === "keep") {
    toast("動かし続けます。このブラウザのタブを閉じてください（タブはこの画面からは閉じられません）。");
  } else if (r === "stop") {
    try {
      const { stopped } = await api("DELETE", "/api/terminals?scope=all");
      for (const v of [...views.values()]) {
        v.closing = true;
        v.ws?.close();
        v.ro?.disconnect();
        v.term?.dispose();
        views.delete(v.id);
        unregisterTab(v.id);
      }
      toast(`${stopped} 個を終了しました。このブラウザのタブを閉じてください。`);
    } catch (err) {
      toast(err.message);
    }
  }
}

// ---- header button & bootstrap ---------------------------------------------------------
function renderButton() {
  const btn = document.getElementById("term-btn");
  const ready = status && status.available && status.enabled && status.access === "ok";
  btn.classList.toggle("off", !ready);
  btn.title = ready ? "ターミナル（Ctrl+` で下のパネルを出し入れ）" : "ターミナル（いまは使えません。押すと理由が出ます）";
}

async function refresh() {
  try {
    status = await api("GET", "/api/terminal/status");
  } catch {
    status = { available: false, loadError: "サーバーに接続できません" };
  }
  renderButton();
  document.dispatchEvent(new CustomEvent("village:terminal-changed"));
  const ready = status.available && status.enabled && status.access === "ok";
  setAddHandler(ready ? (area, anchor) => popMenu(anchor, launchItems(area)) : null);
  if (!ready) return;
  try {
    const { terminals } = await api("GET", "/api/terminals");
    for (const t of terminals) addView(t);
  } catch (err) {
    toast(err.message);
  }
  // Arrived from another project's 操作待ち list (attention.js): open that tab.
  const want = new URLSearchParams(window.location.hash.slice(1)).get("terminal");
  if (want) {
    history.replaceState(null, "", window.location.pathname + window.location.search);
    if (!focusTerminal(want)) toast("その会話の端末のタブは、もう閉じられています");
  }
}

// The 操作待ち list opens the terminal a conversation runs in (design 19 §7).
export function focusTerminal(id) {
  if (!views.has(id)) return false;
  showTab(id);
  return true;
}

export async function initTerminal() {
  const btn = document.getElementById("term-btn");
  btn.addEventListener("click", () => {
    if (!status) return;
    popMenu(btn, headerItems());
  });
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === "`" && !e.target.closest?.(".term-host")) {
      e.preventDefault();
      toggleBottom();
    }
  });
  // Buttons in the 導入のやり方 modal (setup.js, design 17 §15).
  document.addEventListener("village:terminal-action", (e) => {
    const ready = status && status.available && status.access === "ok";
    if (!ready) return;
    const a = e.detail && e.detail.action;
    if (a === "enable" && !status.enabled) enableFlow();
    else if (status.enabled && a === "open-claude-new") openTerminal("claude", "new", null);
    else if (status.enabled && a === "open-claude-continue") openTerminal("claude", "continue", null);
  });
  // Re-fit on any dock change (tab moved, splitter dragged, panel shown).
  document.addEventListener("dock:layout", () => {
    for (const v of views.values()) if (v.term) requestAnimationFrame(() => fitView(v));
  });
  if (!window.Terminal || !window.FitAddon) {
    status = { available: false, loadError: "xterm.js を読み込めませんでした（npm install を実行してください）" };
    renderButton();
    return;
  }
  await refresh();
}
