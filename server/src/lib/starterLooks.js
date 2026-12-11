// Characters bundled with the app (starter/characters/<id>/, an
// ani_convert_app bundle): the look of an agent whose definition says
// `look: <id>` and of the main conversations (★) until the project sets its
// own (design 21 §10). Served at /starter/characters.
const fs = require("fs");
const path = require("path");
const { animationInfo } = require("./customAssets");

const DIR = path.join(__dirname, "..", "..", "..", "starter", "characters");
const URL_PREFIX = "/starter/characters";
const MAIN_DEFAULT = "business-character-b";
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// -> { id, spriteUrl, animation } or null
function starterLook(id) {
  if (typeof id !== "string" || !ID_RE.test(id)) return null;
  const anim = animationInfo(DIR, id, URL_PREFIX);
  if (!anim) return null;
  const views = anim.views;
  const first = (views.front && views.front.idle && views.front.idle[0]) || Object.values(views).map((v) => v.idle && v.idle[0]).find(Boolean) || null;
  // The list icon (head and shoulders, 128px), made like the others (design 22 §5.4)
  const iconPath = path.join(DIR, id, "icon.png");
  const iconUrl = fs.existsSync(iconPath) ? `${URL_PREFIX}/${id}/icon.png?v=${Math.floor(fs.statSync(iconPath).mtimeMs)}` : null;
  return { id, spriteUrl: first, iconUrl, animation: { views } };
}

function listStarterLooks() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory() && starterLook(e.name)).map((e) => e.name);
}

// The order characters are handed out in (design 22): business first, then
// casual, then animals, then anything else; each group by id.
const GROUPS = ["business-", "casual-", "animal-"];
function orderedStarterLooks() {
  const group = (id) => {
    const i = GROUPS.findIndex((g) => id.startsWith(g));
    return i < 0 ? GROUPS.length : i;
  };
  return listStarterLooks().sort((a, b) => group(a) - group(b) || a.localeCompare(b));
}

module.exports = { STARTER_DIR: DIR, STARTER_URL: URL_PREFIX, MAIN_DEFAULT, starterLook, listStarterLooks, orderedStarterLooks };
