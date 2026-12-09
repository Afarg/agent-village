// Project tabs under the header (docs/design/19-multi-project-and-approval.md §6.2).
// One tab per registered project: name, agents at work, things waiting (amber).
// Shown only when there is more than one project. A tab is a link: the other
// project opens in this browser tab (or a new one with a middle click), and
// nothing changes for other pages.
import { store } from "./store.js";
import { pageUrlFor } from "./api.js";

const REFRESH_MS = 5000;
let timer = null;
let busy = false;

const bar = () => document.getElementById("project-tabs");
const list = () => document.getElementById("project-tabs-list");

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function render(tabs) {
  const el = bar();
  el.hidden = tabs.length < 2;
  document.body.classList.toggle("has-project-tabs", !el.hidden);
  if (el.hidden) return;
  const homePid = tabs[0] && tabs[0].pid; // the server lists its start-up project first
  list().innerHTML = tabs
    .map((t) => {
      const parts = [`<span class="pt-name">${esc(t.label)}</span>`];
      if (t.working) parts.push(`<span class="pt-count" title="作業中のエージェント">● ${t.working}</span>`);
      if (t.waits) parts.push(`<span class="pt-wait" title="操作を待っているもの">🔔 ${t.waits}</span>`);
      const title = `${t.path}${t.exists ? "" : "\nフォルダが見つかりません"}${t.error ? `\n読み込めません: ${t.error}` : ""}`;
      if (t.current) return `<span class="pt-tab current" role="tab" aria-selected="true" title="${esc(title)}" data-pid="${t.pid}" data-waits="${t.waits}">${parts.join("")}</span>`;
      if (!t.exists) return `<span class="pt-tab missing" role="tab" aria-disabled="true" title="${esc(title)}" data-pid="${t.pid}" data-waits="${t.waits}">${parts.join("")}</span>`;
      return `<a class="pt-tab" role="tab" href="${pageUrlFor(t.pid, t.pid === homePid)}" title="${esc(title)}" data-pid="${t.pid}" data-waits="${t.waits}">${parts.join("")}</a>`;
    })
    .join("");
  markHidden();
}

// A tab with waits scrolled out of sight: say so at that edge.
function markHidden() {
  const box = list();
  const r = box.getBoundingClientRect();
  let left = 0;
  let right = 0;
  for (const t of box.querySelectorAll(".pt-tab")) {
    const n = Number(t.dataset.waits) || 0;
    if (!n) continue;
    const q = t.getBoundingClientRect();
    if (q.right <= r.left + 4) left += n;
    else if (q.left >= r.right - 4) right += n;
  }
  const show = (id, n, arrow) => {
    const e = document.getElementById(id);
    e.hidden = !n;
    e.textContent = n ? `${arrow} 🔔 ${n}` : "";
  };
  show("project-tabs-more-left", left, "◀");
  show("project-tabs-more-right", right, "▶");
}

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const res = await fetch("/api/projects/tabs");
    if (res.ok) render((await res.json()).tabs || []);
  } catch {
    // offline: keep the last tabs
  } finally {
    busy = false;
  }
}

export function initProjectTabs() {
  list().addEventListener("scroll", markHidden, { passive: true });
  window.addEventListener("resize", markHidden);
  document.getElementById("project-tabs-more-left").addEventListener("click", () => list().scrollBy({ left: -240, behavior: "smooth" }));
  document.getElementById("project-tabs-more-right").addEventListener("click", () => list().scrollBy({ left: 240, behavior: "smooth" }));
  store.subscribe((type) => {
    if (type === "attention-changed" || type === "agent-change" || (type === "connection" && store.connected)) refresh();
  });
  refresh();
  clearInterval(timer);
  // Other projects are not watched (no page open): look again now and then.
  timer = setInterval(() => {
    if (!document.hidden) refresh();
  }, REFRESH_MS);
}
