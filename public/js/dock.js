// VS Code style movable tabs — docs/design/17-dashboard-terminal.md §7.2.
//
// Two places hold tabs: the right sidebar ("side") and the panel under the
// office ("bottom"). "操作待ち", "エージェント" and "部屋" are fixed tabs that can only be
// moved; terminal tabs are added/removed by terminal.js. A tab's panel element
// is moved with appendChild — never rebuilt — so code that looks elements up
// by id keeps working wherever the tab lives.
//
// Dragging uses Pointer Events (HTML5 drag & drop does not work on touch). A
// right-click / long-press menu gives a non-drag way to move tabs.

const STORE_KEY = "agentVillage.dock";
const AREAS = ["side", "bottom"];
const FIXED = ["attention", "agents", "rooms"];
const FIXED_LABEL = { attention: "操作待ち", agents: "エージェント", rooms: "部屋" };
const LABEL = { side: "サイドバー", bottom: "下のパネル" };

const tabs = new Map(); // id -> { id, label, labelHTML, el, closable, kind, onClose, onRename, onMenu }
let state = load();
let addHandler = null; // (area, anchorEl) => void, set by terminal.js when terminals can be opened
let drag = null;

function defaults() {
  return { side: [...FIXED], bottom: [], active: { side: "agents", bottom: null }, sideW: 380, bottomH: 280, bottomCollapsed: false, termArea: "bottom", placement: {} };
}

function load() {
  const d = defaults();
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!raw || typeof raw !== "object") return d;
    const s = { ...d, ...raw, active: { ...d.active, ...(raw.active || {}) }, placement: { ...(raw.placement || {}) } };
    // Fixed tabs must each live in exactly one area; anything else (terminal
    // ids from an earlier visit) is re-added when terminal.js registers it.
    for (const a of AREAS) s[a] = Array.isArray(s[a]) ? s[a].filter((id) => FIXED.includes(id)) : [];
    for (const id of FIXED) if (!s.side.includes(id) && !s.bottom.includes(id)) s.side[id === "attention" ? "unshift" : "push"](id); // a layout saved before 操作待ち existed
    s.side = [...new Set(s.side)];
    s.bottom = [...new Set(s.bottom.filter((id) => !s.side.includes(id)))];
    if (!AREAS.includes(s.termArea)) s.termArea = "bottom";
    return s;
  } catch {
    return d;
  }
}

function save() {
  try {
    const { side, bottom, active, sideW, bottomH, bottomCollapsed, termArea, placement } = state;
    localStorage.setItem(STORE_KEY, JSON.stringify({ side: side.filter((id) => FIXED.includes(id)), bottom: bottom.filter((id) => FIXED.includes(id)), active, sideW, bottomH, bottomCollapsed, termArea, placement }));
  } catch {
    // storage unavailable: the layout just won't persist
  }
}

const areaOf = (id) => AREAS.find((a) => state[a].includes(id)) || null;
const areaEl = (a) => document.getElementById(a === "side" ? "hud-sidebar" : "dock-bottom");
const barEl = (a) => document.getElementById(a === "side" ? "tab-bar" : "dock-bottom-tabs");
const bodyEl = (a) => areaEl(a).querySelector(".dock-body");

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// ---- public API ---------------------------------------------------------------
export function registerTab(tab) {
  tabs.set(tab.id, { closable: false, kind: "fixed", ...tab });
  if (!areaOf(tab.id)) {
    const area = AREAS.includes(state.placement[tab.id]) ? state.placement[tab.id] : tab.area || state.termArea;
    state[area].push(tab.id);
    if (tab.activate || !state.active[area]) state.active[area] = tab.id;
    if (tab.activate && area === "bottom") state.bottomCollapsed = false;
  }
  render();
}

export function unregisterTab(id) {
  const t = tabs.get(id);
  tabs.delete(id);
  for (const a of AREAS) state[a] = state[a].filter((x) => x !== id);
  delete state.placement[id];
  if (t && t.el) t.el.remove();
  render();
}

export function setTabLabel(id, label) {
  const t = tabs.get(id);
  if (!t) return;
  t.label = label;
  render();
}

// HTML is only accepted from our own code (e.g. the unread count badge).
export function setTabLabelHTML(id, html) {
  const t = tabs.get(id);
  if (!t) return;
  t.labelHTML = html;
  const btn = document.querySelector(`.dock-tab[data-tab="${CSS.escape(id)}"] .dock-tab-label`);
  if (btn) btn.innerHTML = html;
}

export function showTab(id) {
  const a = areaOf(id);
  if (!a) return;
  state.active[a] = id;
  if (a === "bottom") state.bottomCollapsed = false;
  save();
  render();
  document.dispatchEvent(new CustomEvent("dock:activate", { detail: { id, area: a } }));
}

export function isTabVisible(id) {
  const t = tabs.get(id);
  return !!(t && t.el && t.el.offsetParent !== null);
}

export function setAddHandler(fn) {
  addHandler = fn;
  render();
}

export function toggleBottom(force) {
  state.bottomCollapsed = typeof force === "boolean" ? !force : !state.bottomCollapsed;
  save();
  render();
}

export function bottomShown() {
  return state.bottom.length > 0 && !state.bottomCollapsed;
}

export function resetLayout() {
  const term = [...tabs.values()].filter((t) => !FIXED.includes(t.id)).map((t) => t.id);
  state = defaults();
  state.bottom = term;
  state.active.bottom = term[0] || null;
  save();
  render();
}

export function moveTab(id, to, index = Infinity) {
  if (!AREAS.includes(to) || !tabs.has(id)) return;
  const from = areaOf(id);
  if (from) {
    const i = state[from].indexOf(id);
    state[from].splice(i, 1);
    if (from === to && i < index) index--;
    if (state.active[from] === id) state.active[from] = state[from][Math.max(0, i - 1)] || null;
  }
  state[to].splice(Math.max(0, Math.min(index, state[to].length)), 0, id);
  state.active[to] = id;
  if (to === "bottom") state.bottomCollapsed = false;
  if (!FIXED.includes(id)) {
    state.placement[id] = to;
    state.termArea = to; // new terminals open where the user last put one
  }
  save();
  render();
  document.dispatchEvent(new CustomEvent("dock:activate", { detail: { id, area: to } }));
}

// ---- rendering ------------------------------------------------------------------
function tabButton(t, active) {
  const label = t.labelHTML || esc(t.label);
  return `<button type="button" class="tab-btn dock-tab${active ? " active" : ""}${t.kind === "term" ? " term" : ""}" data-tab="${esc(t.id)}" role="tab" aria-selected="${active}" title="ドラッグで移動・右クリックでメニュー">
    <span class="dock-tab-label">${label}</span>${t.closable ? `<span class="dock-tab-close" data-close="${esc(t.id)}" role="button" aria-label="${esc(t.label)}を閉じる">×</span>` : ""}</button>`;
}

function render() {
  for (const a of AREAS) {
    const ids = state[a].filter((id) => tabs.has(id));
    if (!ids.includes(state.active[a])) state.active[a] = ids[0] || null;
    const bar = barEl(a);
    bar.innerHTML =
      ids.map((id) => tabButton(tabs.get(id), id === state.active[a])).join("") +
      (addHandler ? `<button type="button" class="dock-add" data-add="${a}" title="新しいターミナルを開く" aria-label="新しいターミナルを開く">＋</button>` : "");
    const body = bodyEl(a);
    for (const id of ids) {
      const t = tabs.get(id);
      if (t.el && t.el.parentElement !== body) body.appendChild(t.el);
      if (t.el) t.el.hidden = id !== state.active[a];
    }
    const shown = ids.length > 0 && !(a === "bottom" && state.bottomCollapsed);
    areaEl(a).hidden = !shown && !drag;
    areaEl(a).classList.toggle("dock-drop-ghost", !shown && !!drag);
  }
  document.getElementById("split-bottom").hidden = !bottomShown();
  document.getElementById("split-side").hidden = !(state.side.length > 0);
  applySizes();
  document.dispatchEvent(new CustomEvent("dock:layout"));
}

function applySizes() {
  const side = areaEl("side");
  const maxW = Math.max(300, Math.floor(window.innerWidth * 0.6));
  state.sideW = Math.max(260, Math.min(maxW, state.sideW));
  side.style.width = `${state.sideW}px`;
  side.style.flexBasis = `${state.sideW}px`;
  const col = document.getElementById("office-col");
  const maxH = Math.max(160, (col.clientHeight || window.innerHeight) - 140);
  state.bottomH = Math.max(120, Math.min(maxH, state.bottomH));
  areaEl("bottom").style.height = `${state.bottomH}px`;
}

// ---- splitters ------------------------------------------------------------------
function initSplitters() {
  const start = (e, kind) => {
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const w0 = state.sideW;
    const h0 = state.bottomH;
    document.body.classList.add(kind === "side" ? "dock-resizing-x" : "dock-resizing-y");
    const move = (ev) => {
      if (kind === "side") state.sideW = w0 - (ev.clientX - x0);
      else state.bottomH = h0 - (ev.clientY - y0);
      applySizes();
      document.dispatchEvent(new CustomEvent("dock:layout"));
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      document.body.classList.remove("dock-resizing-x", "dock-resizing-y");
      save();
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  document.getElementById("split-side").addEventListener("pointerdown", (e) => start(e, "side"));
  document.getElementById("split-bottom").addEventListener("pointerdown", (e) => start(e, "bottom"));
  window.addEventListener("resize", () => {
    applySizes();
  });
}

// ---- drag & drop -------------------------------------------------------------------
function dropTarget(x, y) {
  const el = document.elementFromPoint(x, y);
  const area = el && el.closest(".dock-area");
  if (!area) return null;
  const a = area.dataset.area;
  const bar = barEl(a);
  const btns = [...bar.querySelectorAll(".dock-tab")].filter((b) => b.dataset.tab !== drag.id);
  const br = bar.getBoundingClientRect();
  let index = state[a].filter((id) => id !== drag.id).length;
  let lineX = null;
  if (btns.length && y <= br.bottom + 6) {
    const i = btns.findIndex((b) => {
      const r = b.getBoundingClientRect();
      return x < r.left + r.width / 2;
    });
    index = i === -1 ? btns.length : i;
    const ref = btns[i === -1 ? btns.length - 1 : i].getBoundingClientRect();
    lineX = (i === -1 ? ref.right : ref.left) - br.left;
  }
  // index above counts tabs without the dragged one; moveTab expects the raw list
  const raw = state[a];
  const without = raw.filter((id) => id !== drag.id);
  const before = without[index];
  const rawIndex = before === undefined ? raw.length : raw.indexOf(before);
  return { a, area, bar, index: rawIndex, lineX };
}

function clearDropMarks() {
  document.querySelectorAll(".dock-insert").forEach((n) => n.remove());
  document.querySelectorAll(".dock-area.dock-over").forEach((n) => n.classList.remove("dock-over"));
}

function initDrag() {
  const onDown = (e) => {
    const btn = e.target.closest(".dock-tab");
    if (!btn || e.button > 0) return;
    if (e.target.closest("[data-close]")) return;
    const id = btn.dataset.tab;
    drag = { id, x0: e.clientX, y0: e.clientY, on: false, ghost: null, btn, pointerType: e.pointerType };
    // touch: a long press opens the menu instead of dragging
    if (e.pointerType === "touch") {
      drag.timer = setTimeout(() => {
        if (drag && !drag.on) {
          const d = drag;
          drag = null;
          openMenu(d.id, d.x0, d.y0);
        }
      }, 550);
    }
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onUp);
  };
  const onMove = (e) => {
    if (!drag) return;
    if (!drag.on) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
      clearTimeout(drag.timer);
      drag.on = true;
      drag.ghost = document.createElement("div");
      drag.ghost.className = "dock-ghost";
      drag.ghost.textContent = tabs.get(drag.id)?.label || "";
      document.body.appendChild(drag.ghost);
      document.body.classList.add("dock-dragging");
      render(); // show the empty areas as drop zones
      document.querySelector(`.dock-tab[data-tab="${CSS.escape(drag.id)}"]`)?.classList.add("dock-dragging-tab");
    }
    drag.ghost.style.left = `${e.clientX}px`;
    drag.ghost.style.top = `${e.clientY}px`;
    clearDropMarks();
    const t = dropTarget(e.clientX, e.clientY);
    if (!t) return;
    if (t.lineX !== null) {
      const line = document.createElement("div");
      line.className = "dock-insert";
      line.style.left = `${t.lineX - 1}px`;
      t.bar.appendChild(line);
    } else {
      t.area.classList.add("dock-over");
    }
  };
  const onUp = (e) => {
    removeEventListener("pointermove", onMove);
    removeEventListener("pointerup", onUp);
    removeEventListener("pointercancel", onUp);
    if (!drag) return;
    const d = drag;
    clearTimeout(d.timer);
    if (!d.on) {
      drag = null;
      showTab(d.id);
      return;
    }
    const t = e.type === "pointerup" ? dropTarget(e.clientX, e.clientY) : null;
    drag = null;
    d.ghost?.remove();
    clearDropMarks();
    document.body.classList.remove("dock-dragging");
    if (t) moveTab(d.id, t.a, t.index);
    else render();
  };
  document.addEventListener("pointerdown", onDown);

  document.addEventListener("click", (e) => {
    const close = e.target.closest("[data-close]");
    if (close) {
      e.stopPropagation();
      const t = tabs.get(close.dataset.close);
      if (t && t.onClose) t.onClose();
      return;
    }
    const add = e.target.closest(".dock-add");
    if (add && addHandler) return addHandler(add.dataset.add, add);
    // Keyboard (Enter/Space) and script clicks have detail 0; pointer clicks were
    // already handled in onUp (it has to tell a click from a drag).
    const tab = e.target.closest(".dock-tab");
    if (tab && e.detail === 0 && tabs.has(tab.dataset.tab)) showTab(tab.dataset.tab);
  });
  document.addEventListener("dblclick", (e) => {
    const btn = e.target.closest(".dock-tab");
    const t = btn && tabs.get(btn.dataset.tab);
    if (t && t.onRename) t.onRename();
  });
  document.addEventListener("contextmenu", (e) => {
    const btn = e.target.closest(".dock-tab");
    if (!btn) return;
    e.preventDefault();
    openMenu(btn.dataset.tab, e.clientX, e.clientY);
  });
  // keyboard: Shift+F10 / the context-menu key on a focused tab
  document.addEventListener("keydown", (e) => {
    const btn = document.activeElement && document.activeElement.closest && document.activeElement.closest(".dock-tab");
    if (!btn) return;
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const r = btn.getBoundingClientRect();
      openMenu(btn.dataset.tab, r.left, r.bottom);
    }
  });
}

// ---- tab menu ----------------------------------------------------------------------
function closeMenu() {
  document.getElementById("dock-menu")?.remove();
}

function openMenu(id, x, y) {
  closeMenu();
  const t = tabs.get(id);
  if (!t) return;
  const here = areaOf(id);
  const items = AREAS.filter((a) => a !== here).map((a) => ({ label: `${LABEL[a]}へ移動`, run: () => moveTab(id, a) }));
  if (t.onRename) items.push({ label: "名前を変える", run: t.onRename });
  if (t.onMenu) items.push(...t.onMenu());
  if (t.closable && t.onClose) items.push({ label: "閉じる", run: t.onClose });
  const menu = document.createElement("div");
  menu.id = "dock-menu";
  menu.className = "dock-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = items.map((it, i) => `<button type="button" role="menuitem" data-i="${i}">${esc(it.label)}</button>`).join("");
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
  menu.querySelector("button")?.focus();
  menu.addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]");
    if (!b) return;
    closeMenu();
    items[Number(b.dataset.i)].run();
  });
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
  });
}

export function initDock() {
  // All at once, then one render (at the end): rendering with only some of them
  // known would replace the remembered active tab with the first one.
  for (const id of FIXED) tabs.set(id, { id, label: FIXED_LABEL[id], el: document.getElementById(`tab-${id}`), closable: false, kind: "fixed" });
  initSplitters();
  initDrag();
  document.addEventListener("pointerdown", (e) => {
    if (!e.target.closest("#dock-menu")) closeMenu();
  });
  render();
}
