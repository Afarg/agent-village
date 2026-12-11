// Everything the dashboard holds for one project: paths, agent definitions and
// states, rooms, report history, file watchers and the pages watching it
// (docs/design/19-multi-project-and-approval.md §6.1). Until design 19 this
// lived in index.js as module variables, so only one project could be open.
//
// A context is created when a page opens the project and stopped (watchers
// closed, memory dropped) a while after its last page has gone; the project
// the server was started for is never stopped.
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const chokidar = require("chokidar");
const { readAllAgentDefs, readAgentDef } = require("./agentDefs");
const { readAllStates } = require("./agentState");
const { buildAgentCharacter } = require("./normalize");
const { CHARACTER_SPRITE, ROOM_TILE, CHARACTER_ANIMATION, assetInfo, animationInfo } = require("./customAssets");
const roomsStoreLib = require("./roomsStore");
const reportLogLib = require("./reportLog");
const decorStore = require("./decorStore");
const live = require("./liveStore");
const projectRegistry = require("./projectRegistry");
const palette = require("../config/palette.json");

const ROOMS_TEMPLATE_FILE = path.join(__dirname, "..", "config", "rooms.default.json");
const DEBOUNCE_MS = 150;
const watchOpts = { ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 } };

// The image covers the room below its name-plate band.
const ROOM_TILE_RECOMMENDED = { square: { w: 240, h: 208 }, wide: { w: 404, h: 208 } };

// Main conversations shown as characters (§6.3): the ones seen in the last 12 hours.
const SESSION_SHOW_MS = 12 * 3600 * 1000;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const SESSION_PALETTE = palette.yellow || palette._default;
// Image and animation of the main conversations (★): one look for all of a
// project's conversations, kept like an agent's under this id. Agent ids are
// slugs (a-z, 0-9, -), so it can never be an agent's.
const MAIN_LOOK_ID = "_main";
const { starterLook, orderedStarterLooks, MAIN_DEFAULT } = require("./starterLooks");

// Subagents that come with Claude Code have no definition file (docs/design/21
// §7.3). They are shown while they work, as temporary characters, in the room
// their kind suggests (if this office has it; otherwise as for any agent).
const BUILTIN_AGENTS = {
  explore: { name: "Explore", room: "researcher", description: "Claude Code に最初から入っている、調べもの用のエージェント" },
  plan: { name: "Plan", room: "planner", description: "Claude Code に最初から入っている、計画づくり用のエージェント" },
  "general-purpose": { name: "general-purpose", room: null, description: "Claude Code に最初から入っている、汎用のエージェント" },
  "claude-code-guide": { name: "claude-code-guide", room: "researcher", description: "Claude Code に最初から入っている、使い方の案内用のエージェント" },
  "statusline-setup": { name: "statusline-setup", room: null, description: "Claude Code に最初から入っている、ステータス行の設定用のエージェント" },
};
// A temporary character is shown while its state is one of these (or it waits for an answer).
const TEMP_SHOWN = new Set(["assigned", "working", "done", "error"]);

// A project's id in URLs: never the path itself, and the same on every start.
function projectId(root) {
  const key = path.resolve(root);
  return crypto
    .createHash("sha256")
    .update(process.platform === "win32" ? key.toLowerCase() : key)
    .digest("hex")
    .slice(0, 12);
}

// assetBase: where /assets/custom of this project is served ("/assets/custom"
// for the project the server was started for, "/assets/p/<pid>" for others).
function createProjectContext(root, { assetBase }) {
  const ctx = {
    root: path.resolve(root),
    pid: projectId(root),
    assetBase,
    defs: {}, // agentId -> def
    states: {}, // agentId -> raw state json
    clients: new Set(),
    rooms: roomsStoreLib.create(),
    reports: reportLogLib.create(),
    roomsFileWasCreated: false,
    customAssetStatic: null,
    lastUsed: Date.now(),
    running: false,
  };
  const p = {
    defDir: path.join(ctx.root, ".claude", "agents"),
    stateDir: path.join(ctx.root, "agents", "state"),
    logsDir: path.join(ctx.root, "agents", "logs"),
    charDir: path.join(ctx.root, "assets", "custom", "characters"),
    roomAssetDir: path.join(ctx.root, "assets", "custom", "rooms"),
    decorDir: path.join(ctx.root, "assets", "custom", "decor"),
    roomsFile: path.join(ctx.root, "agents", "config", "rooms.json"),
    appearanceFile: path.join(ctx.root, "agents", "config", "appearance.json"),
  };
  ctx.paths = p;

  // ---- assets ----------------------------------------------------------
  ctx.characterSprite = (agentId) => assetInfo(p.charDir, agentId, `${assetBase}/characters`);
  ctx.characterAnimation = (agentId) => animationInfo(p.charDir, agentId, `${assetBase}/characters`);
  // Whole-room images are per layout (docs/design/14-desktop-layout.md §4).
  ctx.roomTileDir = (layout) => (layout === "wide" ? path.join(p.roomAssetDir, "wide") : p.roomAssetDir);
  ctx.roomTile = (roomId, layout = "square") => assetInfo(ctx.roomTileDir(layout), roomId, layout === "wide" ? `${assetBase}/rooms/wide` : `${assetBase}/rooms`);

  // ---- look chosen on the dashboard (design 19 §7.2) -------------------------
  // agents/config/appearance.json: { v: 1, agents: { <agentId>: { color, room } } }.
  // Chosen on the screen > `room:`/`color:` in the definition > keywords. The
  // definition files are never rewritten. Also meant to hold the avatar pool's
  // assignments later (goal ③).
  ctx.appearance = { v: 1, agents: {} };
  function readAppearance() {
    try {
      const a = JSON.parse(fs.readFileSync(p.appearanceFile, "utf8"));
      return { v: 1, agents: a && typeof a.agents === "object" && a.agents ? a.agents : {} };
    } catch {
      return { v: 1, agents: {} }; // missing or broken: nothing chosen
    }
  }
  const roomExists = (computed, id) => !!id && (id === computed.breakRoom.id || computed.rooms.some((r) => r.id === id));
  // A room that was deleted (or a color that is gone) falls back to the definition.
  function withLook(def, look, computed) {
    if (!look) return def;
    return {
      ...def,
      ...(look.color && palette[look.color] ? { color: look.color } : {}),
      ...(roomExists(computed, look.room) ? { room: look.room } : {}),
    };
  }
  const lookOf = (look) => ({ color: (look && look.color) || null, room: (look && look.room) || null, plain: !!(look && look.plain) });
  // The project's own image/animation, else the bundled one (`look:` of the
  // definition, or the ★ default) unless "色の人形にする" was chosen (plain).
  // starter: shown in the editor ({ id, plain, used }).
  // source: "chosen" (on the screen), "definition" (`look:`), "auto" (handed out), design 22
  function lookAssets(id, starterId, auto = false, source = null) {
    const sprite = ctx.characterSprite(id);
    const anim = ctx.characterAnimation(id);
    if (sprite || anim) return { spriteUrl: sprite ? sprite.url : null, iconUrl: null, animation: anim ? { views: anim.views } : null, starter: null };
    const st = starterId ? starterLook(starterId) : null;
    if (!st) return { spriteUrl: null, iconUrl: null, animation: null, starter: null };
    const plain = !!(ctx.appearance.agents[id] && ctx.appearance.agents[id].plain);
    if (plain) return { spriteUrl: null, iconUrl: null, animation: null, starter: { id: st.id, plain: true, used: false, auto, ...(source ? { source } : {}) } };
    return { spriteUrl: st.spriteUrl, iconUrl: st.iconUrl, animation: st.animation, starter: { id: st.id, plain: false, used: true, auto, ...(source ? { source } : {}) } };
  }

  // Which bundled character an agent uses (design 22): one chosen on the
  // screen > `look:` of the definition > one handed out automatically.
  // -> { id, auto, source } or null
  function starterOf(def) {
    const a = ctx.appearance.agents[def.agentId];
    const chosen = a && a.look && starterLook(a.look) ? a.look : null;
    if (chosen && !a.lookAuto) return { id: chosen, auto: false, source: "chosen" };
    if (def.look && starterLook(def.look)) return { id: def.look, auto: false, source: "definition" };
    return chosen ? { id: chosen, auto: true, source: "auto" } : null;
  }

  // Hands a bundled character to every agent of the project that has none
  // (no own image, no `look:`, none chosen): business characters first, then
  // casual ones, then animals; the least used one when all are taken
  // (design 22). Saved in appearance.json, so it stays the same; the
  // definition files are never rewritten. Returns the ids given a character.
  // The plan, not saved: { <agentId>: <starter id> } for every agent with no
  // character - and, with redo, for every one handed out automatically too
  // (design 22 §5, 「おまかせで割り当て直す」). Colored figures keep their slot.
  ctx.planLooks = ({ redo = false } = {}) => {
    const order = orderedStarterLooks();
    if (!order.length) return {};
    const uses = new Map(order.map((id) => [id, 0]));
    const need = [];
    for (const def of Object.values(ctx.defs)) {
      if (ctx.characterSprite(def.agentId) || ctx.characterAnimation(def.agentId)) continue;
      const st = starterOf(def);
      if (st && !(redo && st.auto)) uses.set(st.id, (uses.get(st.id) || 0) + 1);
      else need.push(def.agentId);
    }
    const main = ctx.appearance.agents[MAIN_LOOK_ID];
    if (!(main && main.plain) && !ctx.characterSprite(MAIN_LOOK_ID) && !ctx.characterAnimation(MAIN_LOOK_ID)) uses.set(MAIN_DEFAULT, (uses.get(MAIN_DEFAULT) || 0) + 1);
    const plan = {};
    for (const agentId of need.sort()) {
      let pick = order[0];
      for (const id of order) if (uses.get(id) < uses.get(pick)) pick = id;
      uses.set(pick, uses.get(pick) + 1);
      plan[agentId] = pick;
    }
    return plan;
  };

  ctx.autoAssignLooks = () => {
    const plan = ctx.planLooks();
    if (!Object.keys(plan).length) return [];
    const patches = {};
    for (const [agentId, pick] of Object.entries(plan)) patches[agentId] = { look: pick, lookAuto: true };
    try {
      ctx.setAppearanceMany(patches);
    } catch (err) {
      console.warn(`[look] could not save the characters handed out: ${err.message}`);
      return [];
    }
    return Object.keys(patches);
  };

  // patches: { <agentId>: { color?, room? } } — written to the file once (§8.4).
  ctx.setAppearanceMany = (patches) => {
    const agents = { ...ctx.appearance.agents };
    for (const [agentId, patch] of Object.entries(patches)) {
      const next = { ...(agents[agentId] || {}) };
      for (const k of ["color", "room", "plain", "look", "lookAuto"]) if (k in patch) patch[k] ? (next[k] = patch[k]) : delete next[k];
      if (Object.keys(next).length) agents[agentId] = next;
      else delete agents[agentId];
    }
    ctx.appearance = { v: 1, agents };
    fs.mkdirSync(path.dirname(p.appearanceFile), { recursive: true });
    const tmp = `${p.appearanceFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(ctx.appearance, null, 2) + "\n", "utf8");
    live.retryBusy(() => fs.renameSync(tmp, p.appearanceFile));
  };
  ctx.setAppearance = (agentId, patch) => ctx.setAppearanceMany({ [agentId]: patch });
  // A renamed agent keeps its look.
  ctx.renameAppearance = (from, to) => {
    if (!ctx.appearance.agents[from] || from === to) return;
    const look = ctx.appearance.agents[from];
    ctx.setAppearance(from, { color: null, room: null, plain: null, look: null, lookAuto: null });
    ctx.setAppearance(to, look);
  };

  // Names of the project's agents: a sentence naming another agent is about
  // that agent's work, not this one's (normalize.js).
  const peerNames = () => Object.values(ctx.defs).flatMap((d) => [d.agentId, d.displayName]);

  // A state file without a definition: a built-in subagent at work (or one
  // whose definition was removed). Shown only while it works (§7.3).
  ctx.tempDef = (agentId, computedRooms) => {
    if (ctx.defs[agentId]) return null;
    const st = ctx.states[agentId];
    if (!st || !(TEMP_SHOWN.has(st.status) || st.pendingPermission)) return null;
    const b = BUILTIN_AGENTS[agentId];
    const roomOk = b && b.room && computedRooms.rooms.some((r) => r.id === b.room);
    return {
      agentId,
      displayName: b ? b.name : agentId,
      description: b ? b.description : "定義ファイル（.claude/agents/）のないエージェント",
      model: null,
      color: null,
      room: roomOk ? b.room : null,
      tools: null,
      sourceFile: null,
      temporary: b ? "builtin" : "nodef",
    };
  };
  ctx.tempDefs = (computedRooms) => Object.keys(ctx.states).map((id) => ctx.tempDef(id, computedRooms)).filter(Boolean);

  ctx.buildCharacter = (def, computedRooms) => {
    const look = ctx.appearance.agents[def.agentId];
    const character = {
      ...buildAgentCharacter(withLook(def, look, computedRooms), ctx.states[def.agentId], computedRooms, peerNames()),
      look: lookOf(look),
      defRoom: def.room || null,
      defColor: def.color || null,
      ...(def.temporary ? { kind: "temporary", temporary: def.temporary } : {}),
    };
    // docs/design/07 §2: animation takes priority on the client; spriteUrl stays for older clients.
    const st = def.temporary ? null : starterOf(def);
    return { ...character, ...lookAssets(def.agentId, st && st.id, !!(st && st.auto), st && st.source) };
  };

  // ---- main conversations (design 19 §6.3) ---------------------------------
  // One character per conversation of this project. The name sent here is
  // neutral (会話 A): the event stream is not token-checked, and the title of a
  // conversation is the start of an instruction. Token-checked pages replace it
  // with the title from /api/attention.
  const sessionLetters = new Map(); // sessionId -> order of first sight
  let sessionSent = new Map(); // agentId -> JSON last sent

  function sessionCharacters() {
    const computed = ctx.rooms.getComputed();
    const now = Date.now();
    const sessions = live
      .list("sessions")
      .filter((s) => live.validId(s.sessionId) && typeof s.project === "string" && projectRegistry.samePath(path.resolve(s.project), ctx.root))
      .filter((s) => ["working", "waiting_input"].includes(s.status) && now - Date.parse(s.updatedAt) < SESSION_SHOW_MS)
      .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
    const waits = live.list("waits").filter((w) => !w.agentId);
    const mainLook = lookAssets(MAIN_LOOK_ID, MAIN_DEFAULT);
    return sessions.map((s) => {
      const look = s.look && typeof s.look === "object" ? s.look : {};
      const pal = (look.color && palette[look.color]) || SESSION_PALETTE;
      // At work: the chosen room, else the free room (§6.3, design 21 §7). A
      // conversation there is not "unassigned": it is the user's own seat.
      const room = (roomExists(computed, look.room) && look.room !== computed.breakRoom.id ? computed.rooms.find((r) => r.id === look.room) : null) || computed.freeRoom;
      if (!sessionLetters.has(s.sessionId)) sessionLetters.set(s.sessionId, sessionLetters.size);
      const n = sessionLetters.get(s.sessionId);
      const wait = waits.filter((w) => w.sessionId === s.sessionId).sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)))[0];
      return {
        agentId: `session-${s.sessionId.replace(/[^A-Za-z0-9-]/g, "").slice(0, 12)}`,
        kind: "session",
        sessionId: s.sessionId,
        displayName: `会話 ${n < LETTERS.length ? LETTERS[n] : n + 1}`,
        description: "Claude Code のメインの会話",
        model: null,
        modelStars: 0,
        color: null,
        tools: [],
        sourceFile: null,
        roomId: room ? room.id : "generic",
        roomLabel: room ? room.label : computed.genericDesk.label,
        deskSpot: room ? room.deskSpot : computed.genericDesk.deskSpot,
        unassigned: false,
        roomCheck: null,
        paletteMain: pal.main,
        paletteShade: pal.shade,
        // The name is not here: it reaches token-checked pages only (attention titles).
        look: { color: look.color || null, room: look.room || null, named: typeof look.name === "string" && !!look.name },
        status: s.status === "working" ? "working" : "idle",
        task: null,
        log: [],
        result: null,
        updatedAt: s.updatedAt,
        pendingPermission: wait ? { tool: wait.tool, requestedAt: wait.requestedAt, ...(wait.kind !== "permission" ? { kind: wait.kind } : {}) } : null,
        ...mainLook,
      };
    });
  }

  // Called when the conversation records change: send only what changed.
  ctx.refreshSessions = () => {
    if (!ctx.running) return;
    const next = new Map(sessionCharacters().map((c) => [c.agentId, c]));
    for (const [id, c] of next) {
      const json = JSON.stringify(c);
      if (sessionSent.get(id) !== json) ctx.sendEvent("agent-change", { kind: "state", agentId: id, change: "updated", payload: c });
    }
    for (const id of sessionSent.keys()) {
      if (!next.has(id)) ctx.sendEvent("agent-change", { kind: "definition", agentId: id, change: "removed", payload: null });
    }
    sessionSent = new Map([...next].map(([id, c]) => [id, JSON.stringify(c)]));
  };

  ctx.snapshotAgents = () => {
    const computed = ctx.rooms.getComputed();
    const sessions = sessionCharacters();
    sessionSent = new Map(sessions.map((c) => [c.agentId, JSON.stringify(c)]));
    const temps = ctx.tempDefs(computed);
    for (const def of temps) tempShown.add(def.agentId);
    return [...Object.values(ctx.defs).map((def) => ctx.buildCharacter(def, computed)), ...temps.map((def) => ctx.buildCharacter(def, computed)), ...sessions];
  };

  ctx.roomsWithAssets = (layout = "square") => {
    const computed = ctx.rooms.getComputed(layout);
    const withTile = (room) => {
      const tileUrls = { square: (ctx.roomTile(room.id, "square") || {}).url || null, wide: (ctx.roomTile(room.id, "wide") || {}).url || null };
      return { ...room, tileUrl: tileUrls[computed.layout], tileUrls };
    };
    return {
      layout: computed.layout,
      canvas: computed.canvas,
      metrics: computed.metrics,
      breakRoom: withTile(computed.breakRoom),
      rooms: computed.rooms.map(withTile),
      genericDesk: computed.genericDesk,
      freeRoomId: computed.freeRoom ? computed.freeRoom.id : null,
      constraints: {
        characterSprite: CHARACTER_SPRITE,
        roomTile: { ...ROOM_TILE, recommended: ROOM_TILE_RECOMMENDED[computed.layout], recommendedByLayout: ROOM_TILE_RECOMMENDED },
        characterAnimation: CHARACTER_ANIMATION,
      },
    };
  };

  // Uploaded decor parts + the image spec per category (docs/design/09 §5-§6).
  ctx.decorLibrary = () => ({
    spec: decorStore.DECOR_SPEC,
    maxBytes: decorStore.DECOR_MAX_BYTES,
    minSize: decorStore.DECOR_MIN_SIZE,
    slots: decorStore.DECOR_SLOTS,
    custom: decorStore.listCustomParts(p.decorDir, `${assetBase}/decor`),
  });

  // ---- events to this project's pages ------------------------------------
  ctx.sendEvent = (eventName, data) => {
    const message = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of ctx.clients) res.write(message);
  };
  // A temporary character (no definition) comes and goes with its state:
  // pages get it as added while it works and as removed after (§7.3).
  const tempShown = new Set();
  ctx.broadcast = (kind, agentId, change) => {
    const computed = ctx.rooms.getComputed();
    if (ctx.defs[agentId]) {
      tempShown.delete(agentId);
      return ctx.sendEvent("agent-change", { kind, agentId, change, payload: ctx.buildCharacter(ctx.defs[agentId], computed) });
    }
    const temp = ctx.tempDef(agentId, computed);
    if (temp) {
      tempShown.add(agentId);
      return ctx.sendEvent("agent-change", { kind, agentId, change, payload: ctx.buildCharacter(temp, computed) });
    }
    if (tempShown.delete(agentId) || kind === "definition") return ctx.sendEvent("agent-change", { kind: "definition", agentId, change: "removed", payload: null });
    ctx.sendEvent("agent-change", { kind, agentId, change, payload: null });
  };
  ctx.broadcastServerStatus = (status) => ctx.sendEvent("server-status", { status, serverTime: new Date().toISOString() });
  ctx.broadcastAssetChange = (assetKind, id) => {
    ctx.sendEvent("asset-change", { assetKind, id });
    if (assetKind === "character" && id === MAIN_LOOK_ID) ctx.refreshSessions(); // the ★ characters carry it
  };
  // Rename/add/delete change the grid: every page refetches and reloads.
  ctx.broadcastRoomsChanged = () => ctx.sendEvent("rooms-changed", { serverTime: new Date().toISOString() });
  // Decor edits don't move anything: applied in place by the page.
  ctx.broadcastRoomDecorChanged = (roomIds) => {
    const rooms = roomIds.map((id) => ({ id, decor: (ctx.rooms.findRoom(id) || {}).decor || null }));
    if (rooms.length) ctx.sendEvent("room-decor-changed", { rooms });
  };
  ctx.broadcastDecorLibraryChanged = () => ctx.sendEvent("decor-library-changed", { serverTime: new Date().toISOString() });

  // ---- file changes ------------------------------------------------------
  const pendingTimers = new Map();
  let watchers = [];
  // Bumped on stop(): a watcher being closed can still deliver one last event.
  let generation = 0;

  function scheduleReload(kind, filePath, gen) {
    if (gen !== generation) return;
    const key = `${kind}:${filePath}`;
    if (pendingTimers.has(key)) clearTimeout(pendingTimers.get(key));
    pendingTimers.set(
      key,
      setTimeout(() => {
        pendingTimers.delete(key);
        if (gen === generation) reloadOne(kind, filePath);
      }, DEBOUNCE_MS)
    );
  }

  function reloadOne(kind, filePath) {
    if (kind === "definition") {
      if (!fs.existsSync(filePath)) {
        const removedId = Object.keys(ctx.defs).find((id) => ctx.defs[id].sourceFile === path.basename(filePath));
        if (removedId) {
          delete ctx.defs[removedId];
          ctx.broadcast("definition", removedId, "removed");
        }
        return;
      }
      try {
        const def = readAgentDef(filePath);
        if (def) {
          const isNew = !ctx.defs[def.agentId];
          ctx.defs[def.agentId] = def;
          if (isNew) ctx.autoAssignLooks();
          ctx.broadcast("definition", def.agentId, isNew ? "added" : "updated");
        }
      } catch (err) {
        console.warn(`[watch] failed to parse definition ${filePath}: ${err.message}`);
      }
    } else if (kind === "state") {
      const agentId = path.basename(filePath, ".json");
      if (!fs.existsSync(filePath)) {
        delete ctx.states[agentId];
        ctx.broadcast("state", agentId, "removed");
        return;
      }
      try {
        ctx.states[agentId] = JSON.parse(fs.readFileSync(filePath, "utf8"));
        ctx.broadcast("state", agentId, "updated");
      } catch (err) {
        console.warn(`[watch] failed to parse state ${filePath}, keeping previous value: ${err.message}`);
      }
    } else if (kind === "character-asset") {
      // Animation bundles live one level down (docs/design/07 §3.1): the agentId
      // is then the folder's name, not the file's ("front" from "front.png").
      const isNested = path.dirname(filePath) !== p.charDir;
      const agentId = isNested ? path.basename(path.dirname(filePath)) : path.basename(filePath, ".png");
      ctx.autoAssignLooks(); // an agent whose own image was removed gets a bundled one
      ctx.broadcastAssetChange("character", agentId);
    } else if (kind === "room-asset") {
      ctx.broadcastAssetChange("room", path.basename(filePath, ".png"));
    } else if (kind === "decor-asset") {
      ctx.broadcastDecorLibraryChanged();
    } else if (kind === "rooms-file") {
      const result = ctx.rooms.reloadIfChanged();
      if (result === "invalid") console.warn(`[watch] failed to parse ${filePath}, keeping previous rooms config`);
      if (result === "reloaded") ctx.broadcastRoomsChanged();
    } else if (kind === "appearance-file") {
      const next = readAppearance();
      if (JSON.stringify(next) === JSON.stringify(ctx.appearance)) return; // our own write
      ctx.appearance = next;
      for (const id of Object.keys(ctx.defs)) ctx.broadcast("definition", id, "updated");
      for (const def of ctx.tempDefs(ctx.rooms.getComputed())) ctx.broadcast("state", def.agentId, "updated");
      ctx.refreshSessions(); // the ★ look (plain) is kept there too
    } else if (kind === "report-log") {
      // Append-only history: only the newly appended lines are read.
      for (const entry of ctx.reports.ingestFile(filePath)) ctx.sendEvent("report-added", { agentId: entry.agentId, entry });
    }
  }

  // The free room replaced the untouched documentation room (design 21 §7.2):
  // its whole-room images, if any, move with the cell.
  function moveRoomImages({ replaced, freeId }) {
    if (!replaced) return;
    for (const layout of ["square", "wide"]) {
      const dir = ctx.roomTileDir(layout);
      const from = path.join(dir, `${replaced}.png`);
      const to = path.join(dir, `${freeId}.png`);
      try {
        if (fs.existsSync(from) && !fs.existsSync(to)) fs.renameSync(from, to);
      } catch (err) {
        console.warn(`[rooms] could not move ${from}: ${err.message}`);
      }
    }
  }

  // Reads everything into memory. Throws if e.g. rooms.json is unparseable;
  // the context is then not started and nothing else is affected.
  function load() {
    for (const dir of [p.defDir, p.stateDir, p.logsDir, p.charDir, p.roomAssetDir, p.decorDir]) fs.mkdirSync(dir, { recursive: true });
    // A project without rooms.json gets the bundled default (docs/design/04 §4).
    // Never overwrite an existing one: room edits made from the dashboard live there.
    fs.mkdirSync(path.dirname(p.roomsFile), { recursive: true });
    ctx.roomsFileWasCreated = !fs.existsSync(p.roomsFile);
    if (ctx.roomsFileWasCreated) fs.copyFileSync(ROOMS_TEMPLATE_FILE, p.roomsFile);
    ctx.rooms.init(p.roomsFile, { migrated: moveRoomImages });
    ctx.reports.loadAll(p.logsDir);
    ctx.defs = readAllAgentDefs(p.defDir);
    ctx.states = readAllStates(p.stateDir);
    ctx.appearance = readAppearance();
    ctx.customAssetStatic = express.static(path.join(ctx.root, "assets", "custom"));
  }

  // Resolves once every watcher has finished its initial scan.
  function startWatchers() {
    const gen = generation;
    const on = (kind, fixedPath) => (f) => scheduleReload(kind, fixedPath || f, gen);
    const watch = (target, kind, events, fixed) => {
      const w = chokidar.watch(target, watchOpts);
      for (const ev of events) w.on(ev, on(kind, fixed));
      return w;
    };
    const all = ["add", "change", "unlink"];
    watchers = [
      watch(p.defDir, "definition", all),
      watch(p.stateDir, "state", all),
      // Assets dropped in by hand are picked up too, not only uploads.
      watch(p.charDir, "character-asset", all),
      watch(p.roomAssetDir, "room-asset", all),
      // All decor changes collapse into one debounced "library changed" (same key).
      watch(p.decorDir, "decor-asset", all, p.decorDir),
      watch(p.roomsFile, "rooms-file", ["change"], p.roomsFile),
      // Edited by hand too: every agent is sent again.
      watch(p.appearanceFile, "appearance-file", ["add", "change", "unlink"], p.appearanceFile),
      // agents/logs/*.ndjson (docs/design/08): "add" for an agent's first report.
      watch(p.logsDir, "report-log", ["add", "change"]),
    ];
    return Promise.all(watchers.map((w) => new Promise((resolve) => w.once("ready", resolve))));
  }

  // Picks up writes that landed between load() and the watchers becoming ready.
  function rereadAfterReady() {
    ctx.defs = readAllAgentDefs(p.defDir);
    ctx.states = readAllStates(p.stateDir);
    ctx.appearance = readAppearance();
    ctx.autoAssignLooks(); // when the project is connected (design 22)
  }

  let starting = null;
  ctx.start = () => {
    if (ctx.running) return Promise.resolve(ctx);
    if (starting) return starting;
    load();
    starting = startWatchers().then(() => {
      rereadAfterReady();
      ctx.running = true;
      starting = null;
      return ctx;
    });
    return starting;
  };

  ctx.stop = async () => {
    generation++;
    ctx.running = false;
    for (const timer of pendingTimers.values()) clearTimeout(timer);
    pendingTimers.clear();
    const closing = watchers;
    watchers = [];
    await Promise.all(closing.map((w) => w.close()));
  };

  ctx.summary = () => ({ agents: Object.keys(ctx.defs).length });
  return ctx;
}

// Counts for a project tab without opening the project: read-only, and no
// folder is created (§6.1 "軽い監視").
function peekProject(root) {
  const defs = readAllAgentDefs(path.join(root, ".claude", "agents"));
  const states = readAllStates(path.join(root, "agents", "state"));
  return countWorking(defs, states);
}

// Same rule as the header summary (alerts.js): agents shown with tools: [] are
// showcase characters and never count as working.
function countWorking(defs, states) {
  const working = Object.values(defs).filter((d) => {
    const s = states[d.agentId];
    return (!Array.isArray(d.tools) || d.tools.length) && s && ["working", "assigned"].includes(s.status); // no tools: line = all tools
  }).length;
  return { agents: Object.keys(defs).length, working };
}

module.exports = { MAIN_LOOK_ID, createProjectContext, projectId, peekProject, countWorking };
