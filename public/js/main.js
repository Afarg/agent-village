// First: points every /api request of this page at its project (design 19 §6.2).
import "./api.js";
import { store } from "./store.js";
import { initGame } from "./game.js";
import { initHud } from "./hud.js";
import { initReports } from "./reports.js";
import { initAlerts } from "./alerts.js";
import { initProjects } from "./projects.js";
import { initConfig } from "./config.js";
import { initUnread } from "./unread.js";
import { initLayoutControls } from "./layout.js";
import { initGlossary } from "./glossary.js";
import { initSetup } from "./setup.js";
import { initAssign } from "./assign.js";
import { initCharAssign } from "./charassign.js";
import { initDock } from "./dock.js";
import { initTerminal } from "./terminal.js";
import { initAttention } from "./attention.js";
import { initProjectTabs } from "./projectTabs.js";

async function bootstrap() {
  initLayoutControls();
  initDock();
  initGlossary();
  initHud();
  initAlerts();
  initAttention();
  initProjects();
  initProjectTabs();
  initConfig();
  await initUnread();
  await store.init();
  await store.loadDisplaySettings();
  store.startStaleTimer();
  initReports();
  await initGame("game-container");
  store.connectSSE();
  initSetup();
  initAssign();
  initCharAssign();
  initTerminal().catch((err) => console.error("[terminal] failed to start", err));
}

bootstrap().catch((err) => {
  console.error("[main] failed to start Agent Village", err);
  document.getElementById("game-container").textContent = "起動に失敗しました。サーバーが起動しているか確認してください。";
});
