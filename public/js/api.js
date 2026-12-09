// Which project this page shows (docs/design/19-multi-project-and-approval.md §6.2).
//
// A page opened as /?project=<pid> asks /api/p/<pid>/... instead of /api/...;
// a page without it shows the project the server was started for, exactly as
// before. Rather than threading the id through every fetch() in every module,
// the three ways a page talks to the server (fetch, EventSource, WebSocket)
// are pointed at the right place here, once. Load this module first.
const param = new URLSearchParams(window.location.search).get("project");
export const pageProject = param && /^[0-9a-f]{12}$/.test(param) ? param : null;

// "/api/x" or an absolute URL to this server -> the same for this page's project.
export function projectUrl(url) {
  if (!pageProject) return url;
  const raw = typeof url === "string" ? url : url instanceof URL ? url.href : null;
  if (raw === null) return url;
  let u;
  try {
    u = new URL(raw, window.location.href);
  } catch {
    return url;
  }
  if (u.host !== window.location.host || !u.pathname.startsWith("/api/") || u.pathname.startsWith("/api/p/")) return url;
  u.pathname = `/api/p/${pageProject}${u.pathname.slice(4)}`;
  return raw.startsWith("/") ? u.pathname + u.search : u.href;
}

// The URL of another project's page ("/" is the one the server was started for).
export function pageUrlFor(pid, home) {
  return home ? "/" : `/?project=${encodeURIComponent(pid)}`;
}

if (pageProject) {
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => (input instanceof Request ? realFetch(new Request(projectUrl(input.url), input), init) : realFetch(projectUrl(input), init));
  const RealEventSource = window.EventSource;
  window.EventSource = class extends RealEventSource {
    constructor(url, opts) {
      super(projectUrl(url), opts);
    }
  };
  const RealWebSocket = window.WebSocket;
  // ws:// is not http(s)://: map the scheme for the check, then back.
  window.WebSocket = class extends RealWebSocket {
    constructor(url, protocols) {
      const s = String(url);
      const http = s.replace(/^ws(s?):/, "http$1:");
      const mapped = projectUrl(http);
      super(mapped === http ? s : String(mapped).replace(/^http(s?):/, "ws$1:"), protocols);
    }
  };
}
