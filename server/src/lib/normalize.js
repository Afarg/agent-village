const palette = require("../config/palette.json");

// ---- which room an agent works in (docs/design/21 §7) ------------------------
// Order: the room chosen for it (`room:` in the definition, or on the screen —
// the caller merges that in) > its name > its description. An agent whose room
// cannot be decided works in the free room, which tells the user to choose one.

const ASCII = /^[\x20-\x7e]+$/;
const isAscii = (kw) => ASCII.test(kw);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// An English keyword matches from the start of a word: "plan" in "planner",
// but never "ui" inside "quick". Up to 3 letters it must be the whole word,
// give or take an ending ("fixes" is "fix", "ci" is not "city").
function keywordRe(kw) {
  const k = escapeRe(kw.toLowerCase());
  return kw.length <= 3 ? new RegExp(`(^|[^a-z0-9])${k}(s|es|ed|ing|er|ers)?($|[^a-z0-9])`) : new RegExp(`(^|[^a-z0-9])${k}`);
}

function hits(text, kw) {
  if (!kw) return false;
  return isAscii(kw) ? keywordRe(kw).test(text) : text.includes(kw.toLowerCase());
}

// A sentence that says what the agent does NOT do, or hands work to another
// agent, says nothing about its own room: "実装や修正は行わない",
// "企画は planner の担当", "never edits code".
const NEGATION_JA = /(ない|ません|不要|以外|禁止|除く|除き|除いて)/;
const NEGATION_EN = /(^|[^a-z])(not|never|no|don't|doesn't|avoid|except|instead)([^a-z]|$)/;

function ownSentences(description, peers) {
  const text = String(description || "").toLowerCase();
  const peerRes = peers.filter((n) => n && n.length >= 3).map((n) => keywordRe(n.toLowerCase()));
  return text
    .split(/[。．！？!?\n]+|\.(?:\s|$)/)
    .filter((s) => s.trim())
    .filter((s) => !NEGATION_JA.test(s) && !NEGATION_EN.test(s))
    .filter((s) => !peerRes.some((re) => re.test(s)))
    .join(" 。 ");
}

// Scores every keyword room. The name counts first: its last part names the
// role ("code-reviewer" is a reviewer), so it weighs 3, other parts 2. The
// description only counts when 2 or more different keywords of one room agree;
// one stray word ("運用ガイド") is not enough. A tie decides nothing.
function scoreRooms(def, rooms, peers) {
  const parts = String(def.agentId || "")
    .toLowerCase()
    .split(/[-_\s]+/)
    .filter(Boolean);
  const display = String(def.displayName || "").toLowerCase();
  const desc = ownSentences(def.description, peers.filter((n) => n !== def.agentId && n !== def.displayName));
  return rooms.map((room) => {
    const kws = (room.keywords || []).map(String).filter(Boolean);
    let name = 0;
    kws.forEach((kw) => {
      const k = kw.toLowerCase();
      if (parts.length && hits(parts[parts.length - 1], k)) name = Math.max(name, 3);
      else if (parts.some((p) => hits(p, k)) || hits(display, k)) name = Math.max(name, 2);
    });
    const descHits = kws.filter((kw) => hits(desc, kw)).length;
    return { room, score: name * 10 + (descHits >= 2 || name ? descHits : 0) };
  });
}

function bestRoom(scored) {
  const top = Math.max(0, ...scored.map((s) => s.score));
  if (!top) return null;
  const best = scored.filter((s) => s.score === top);
  return best.length === 1 ? best[0].room : null;
}

/**
 * Returns { room, how } — how: "chosen" (room: / screen), "name",
 * "description", or "none" (room is then the free room, or null without one).
 * `peers`: ids and display names of the project's other agents.
 */
function placeAgent(def, computedRooms, peers = []) {
  if (def.room) {
    if (def.room === computedRooms.breakRoom.id) return { room: computedRooms.breakRoom, how: "chosen" };
    const explicit = computedRooms.rooms.find((r) => r.id === def.room);
    if (explicit) return { room: explicit, how: "chosen" };
    // `room:` names a room this office does not have (deleted, or another
    // project's): the user meant a room, so ask them instead of guessing.
    return { room: computedRooms.freeRoom || null, how: "none" };
  }
  const keywordRooms = computedRooms.rooms.filter((r) => r.kind !== "free");
  const room = bestRoom(scoreRooms(def, keywordRooms, peers));
  if (room) {
    const nameOnly = scoreRooms({ ...def, description: "" }, [room], [])[0].score > 0;
    return { room, how: nameOnly ? "name" : "description" };
  }
  return { room: computedRooms.freeRoom || null, how: "none" };
}

// Kept for callers that only need the room (null = no room decided).
function resolveRoom(def, computedRooms, peers = []) {
  const placed = placeAgent(def, computedRooms, peers);
  return placed.how === "none" ? null : placed.room;
}

function hashColorKey(agentId) {
  const keys = Object.keys(palette).filter((k) => k !== "_default");
  let hash = 0;
  for (let i = 0; i < agentId.length; i++) {
    hash = (hash * 31 + agentId.charCodeAt(i)) >>> 0;
  }
  return keys[hash % keys.length];
}

function resolvePalette(def) {
  if (def.color && palette[def.color]) return palette[def.color];
  return palette[hashColorKey(def.agentId)] || palette._default;
}

function modelStars(model) {
  if (!model) return 0;
  const m = model.toLowerCase();
  if (m.includes("opus")) return 3;
  if (m.includes("sonnet")) return 2;
  if (m.includes("haiku")) return 1;
  return 0;
}

const VALID_STATUSES = new Set(["idle", "assigned", "working", "done", "error"]);

function normalizeState(state) {
  if (!state || !VALID_STATUSES.has(state.status)) {
    return { status: "idle", task: null, log: [], result: null, updatedAt: null, pendingPermission: null };
  }
  return {
    status: state.status,
    task: state.task || null,
    log: Array.isArray(state.log) ? state.log.slice(-50) : [],
    result: state.result || null,
    updatedAt: state.updatedAt || null,
    // docs/design/06-permission-wait-bubble.md §4 — overlay on top of `status`, not a status value itself.
    pendingPermission: state.pendingPermission || null,
  };
}

/**
 * Merge a static agent definition with its runtime state into the
 * AgentCharacter shape described in docs/design/02-agent-state-model.md.
 * `computedRooms` is the live, possibly-just-edited room layout (see
 * roomsStore.getComputed()) — never cached across calls, since rooms can be
 * renamed/added/removed at runtime.
 */
function buildAgentCharacter(def, rawState, computedRooms, peers = []) {
  const { room: placed, how } = placeAgent(def, computedRooms, peers);
  const pal = resolvePalette(def);
  const state = normalizeState(rawState);

  // No room decided and no free room (should not happen: rooms.json always
  // gets one) — the old "generic" desk id keeps older pages working.
  const room = placed || null;
  const roomId = room ? room.id : "generic";
  const roomLabel = room ? room.label : computedRooms.genericDesk.label;
  const deskSpot = room ? room.deskSpot : computedRooms.genericDesk.deskSpot;

  return {
    agentId: def.agentId,
    displayName: def.displayName,
    description: def.description,
    model: def.model,
    modelStars: modelStars(def.model),
    color: def.color,
    // null = no tools: line (all tools); [] = declared empty (a showcase character, store.js isDummyAgent)
    tools: Array.isArray(def.tools) ? def.tools : null,
    sourceFile: def.sourceFile,

    roomId,
    roomLabel,
    deskSpot,
    // docs/design/21 §7: true = no room could be decided, so it works in the
    // free room — the page tells the user to choose one.
    unassigned: how === "none",
    roomHow: how,
    // §8.3: "review" = decided from the description only — shown as 要確認
    // until the user confirms it; "unassigned" = no room decided.
    roomCheck: how === "none" ? "unassigned" : how === "description" ? "review" : null,
    // A `room:` that names a room this office does not have.
    missingRoom: def.room && how === "none" ? def.room : null,
    paletteMain: pal.main,
    paletteShade: pal.shade,

    status: state.status,
    task: state.task,
    log: state.log,
    result: state.result,
    updatedAt: state.updatedAt,
    pendingPermission: state.pendingPermission,
  };
}

module.exports = { resolveRoom, placeAgent, resolvePalette, buildAgentCharacter };
