// デモ用の状態ファイル（agents/state/*.json）と報告履歴（agents/logs/*.ndjson）を書く小道具。フックが書く形式に合わせる。
// 報告履歴に残すのは、実際のフックが残すものだけ（開始しました／許可待ち: ツール名／完了時の要約）。
'use strict';
const fs = require('fs');
const path = require('path');

const DEMO = path.resolve(__dirname, '..', 'demo');
const nowIso = () => new Date().toISOString();

function make(project) {
  const dir = path.join(DEMO, project, 'agents', 'state');
  const logDir = path.join(DEMO, project, 'agents', 'logs');
  const cur = {};
  let seq = 0;
  // 報告履歴に 1 行足す（ts を渡すと過去の報告として書ける）
  function report(id, level, text, taskId, ts) {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, id + '.ndjson'), JSON.stringify({ ts: ts || nowIso(), level, text, agentId: id, taskId }) + '\n');
  }
  function read(id) {
    if (cur[id]) return cur[id];
    try { return (cur[id] = JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8'))); } catch { return (cur[id] = { schemaVersion: 1, agentId: id, status: 'idle', task: null, log: [], result: null }); }
  }
  function write(id, s) {
    s.updatedAt = nowIso();
    cur[id] = s;
    const f = path.join(dir, id + '.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(s, null, 2));
    fs.renameSync(f + '.tmp', f);
  }
  return {
    idle(id) { write(id, { schemaVersion: 1, agentId: id, status: 'idle', task: null, log: [], result: null }); },
    report,
    assign(id, title) {
      const s = read(id);
      const taskId = 'demo-' + id + '-' + Date.now().toString(36) + (seq++);
      write(id, { ...s, status: 'assigned', task: { taskId, title, assignedAt: nowIso() }, log: [...(s.log || []), { ts: nowIso(), level: 'info', text: '開始しました' }].slice(-50), result: null, pendingPermission: undefined });
      report(id, 'info', '開始しました', taskId);
    },
    work(id, text, progress) {
      const s = read(id);
      const task = { ...(s.task || { taskId: 'demo-' + id, title: text, assignedAt: nowIso() }), startedAt: (s.task && s.task.startedAt) || nowIso(), progress };
      const log = text ? [...(s.log || []), { ts: nowIso(), level: 'info', text }].slice(-50) : s.log || [];
      const n = { ...s, status: 'working', task, log };
      delete n.pendingPermission;
      write(id, n);
    },
    permission(id, tool) { const s = read(id); write(id, { ...s, pendingPermission: { tool, requestedAt: nowIso() } }); report(id, 'warn', '許可待ち: ' + tool, s.task && s.task.taskId); },
    clearPermission(id) { const s = { ...read(id) }; delete s.pendingPermission; write(id, s); },
    done(id, text) { const s = read(id); write(id, { ...s, status: 'done', log: [...(s.log || []), { ts: nowIso(), level: 'result', text }].slice(-50), result: { ok: true, summary: text, finishedAt: nowIso() } }); report(id, 'result', text, s.task && s.task.taskId); },
    // 状態をすべて待機中にする（keepLogs が無ければ報告履歴も空にする）
    resetAll(ids, { keepLogs = false } = {}) { if (!keepLogs) { fs.rmSync(logDir, { recursive: true, force: true }); fs.mkdirSync(logDir, { recursive: true }); } for (const id of ids) this.idle(id); },
  };
}
module.exports = { make, DEMO };
