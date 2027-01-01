import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { execSync } from 'node:child_process';
const base = process.env.TIMETRACK_TEST_URL || 'http://127.0.0.1:8799';
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) {
  throw new Error('This test only runs against a local Worker.');
}
function cookie(res) {
  const lines = res.headers.getSetCookie?.() || [];
  for (const line of lines) {
    const m = line.match(/tt_session=([^;]+)/);
    if (m) return 'tt_session=' + m[1];
  }
  return '';
}
async function login(email) {
  const res = await fetch(base + '/api/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  return { status: res.status, cookie: cookie(res) };
}
function d1(sql) {
  return execFileSync(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js',
    'd1', 'execute', 'timetrack-tif-db', '--local', '--env=', '--json',
    ...(process.env.TIMETRACK_TEST_PERSIST
      ? ['--persist-to', process.env.TIMETRACK_TEST_PERSIST]
      : []),
    '--command', sql,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const health = await fetch(base + '/api/health');
console.log('health', health.status);
const user = await login('felipe@theideasfactory.com.co');
console.log('login', user.status);
d1("INSERT OR IGNORE INTO clients (id, name) VALUES ('c-test', 'TEST')");
d1("INSERT OR IGNORE INTO projects (id, client_id, name, active) VALUES ('p-test', 'c-test', 'TEST - P', 1)");

const created = await fetch(base + '/api/tokens', {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie: user.cookie },
  body: JSON.stringify({ name: 'Cloky test' }),
});
const createdBody = await created.json();
console.log('create token', created.status, createdBody.tokenPrefix, Boolean(createdBody.token), createdBody.token?.startsWith('tt_live_'), createdBody.token?.length);
const token = createdBody.token;
const listed = await fetch(base + '/api/tokens', { headers: { cookie: user.cookie } });
const listedBody = await listed.json();
console.log('list tokens', listed.status, listedBody.tokens.length, listedBody.tokens[0] && !('token' in listedBody.tokens[0]) && !('tokenHash' in listedBody.tokens[0]));
const stored = JSON.parse(d1("SELECT token_hash, token_prefix FROM api_tokens WHERE id = '" + createdBody.id + "'"));
const hash = stored[0].results[0].token_hash;
console.log('hash stored not plaintext', hash !== token, hash.length === 64);

async function mcp(body, auth) {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (auth) headers.authorization = 'Bearer ' + auth;
  const res = await fetch(base + '/mcp', { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json };
}
const noauth = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
console.log('no auth', noauth.status, noauth.json?.error?.code);
const bad = await mcp({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'tt_live_deadbeef');
console.log('bad token', bad.status);
const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, token);
console.log('initialize', init.status, init.json?.result?.protocolVersion, init.json?.result?.serverInfo?.name);
const note = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
console.log('initialized notification', note.status);
const ping = await mcp({ jsonrpc: '2.0', id: 2, method: 'ping' }, token);
console.log('ping', ping.status, JSON.stringify(ping.json?.result));
const tools = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, token);
console.log('tools', tools.status, (tools.json?.result?.tools || []).map((t) => t.name).join(','));
const projects = await mcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'timetrack_list_projects', arguments: { query: 'TEST', limit: 10 } } }, token);
const projectsPayload = JSON.parse(projects.json.result.content[0].text);
console.log('list projects', projects.status, projectsPayload.projects?.some((p) => p.id === 'p-test'));
const task = await mcp({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'timetrack_create_task', arguments: { project_id: 'p-test', title: 'MCP task' } } }, token);
const taskPayload = JSON.parse(task.json.result.content[0].text);
console.log('create task', task.status, taskPayload.id, taskPayload.existed);
const task2 = await mcp({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'timetrack_create_task', arguments: { project_id: 'p-test', title: 'MCP task' } } }, token);
const task2Payload = JSON.parse(task2.json.result.content[0].text);
console.log('create task idempotent', task2Payload.id === taskPayload.id, task2Payload.existed);
const log = await mcp({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'timetrack_log_time', arguments: { project_id: 'p-test', task_id: taskPayload.id, date: '2026-12-27', start_time: '08:00', end_time: '08:30', notes: 'RM - Publicar About Us' } } }, token);
const logPayload = JSON.parse(log.json.result.content[0].text);
console.log('log time', log.status, logPayload.entry?.durationMinutes, logPayload.entry?.userId ? 'has user' : logPayload);
assert.ok(logPayload.entry, 'MCP log should create an entry');
{
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
  const call = async (args) => {
    const r = await mcp({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'timetrack_log_time', arguments: { project_id: 'p-test', date: day, ...args } } }, token);
    return { isError: r.json.result.isError, ...JSON.parse(r.json.result.content[0].text) };
  };
  const logTool = tools.json.result.tools.find((t) => t.name === 'timetrack_log_time');
  assert.deepEqual(logTool.inputSchema.required, ['project_id', 'date']);

  const defaults = JSON.parse(d1("SELECT estimate_value FROM tasks WHERE id = '" + String(taskPayload.id).replaceAll("'", "''") + "'"));
  assert.equal(defaults[0].results[0].estimate_value, null);

  const preview = await call({ start_time: '22:00', end_time: '22:30', notes: 'General preview', dry_run: true });
  assert.equal(preview.isError, false);
  assert.equal(preview.task.name, 'General');
  assert.equal(preview.task.willCreate, true);
  const none = JSON.parse(d1("SELECT id FROM tasks WHERE project_id = 'p-test' AND name = 'General'"));
  assert.equal(none[0].results.length, 0);

  const general = await call({ start_time: '22:00', end_time: '22:30' });
  assert.equal(general.isError, false);
  const generalRows = JSON.parse(d1("SELECT id, assignee_id, estimate_value FROM tasks WHERE project_id = 'p-test' AND name = 'General'"));
  assert.equal(generalRows[0].results.length, 1);
  assert.equal(generalRows[0].results[0].id, general.entry.taskId);
  assert.equal(generalRows[0].results[0].assignee_id, general.entry.userId);
  assert.equal(generalRows[0].results[0].estimate_value, null);

  const conflict = await call({ task_title: 'Must not remain', start_time: '22:10', end_time: '22:40' });
  assert.equal(conflict.isError, true);
  const current = await fetch(base + '/api/auth/me', { headers: { cookie: user.cookie } }).then((r) => r.json());
  if (current.user?.role !== 'Admin') {
    const locked = await call({ task_title: 'Must not remain', date: '2020-01-01', start_time: '22:00', end_time: '22:30' });
    assert.equal(locked.isError, true);
  }
  const remaining = JSON.parse(d1("SELECT id FROM tasks WHERE project_id = 'p-test' AND name = 'Must not remain'"));
  assert.equal(remaining[0].results.length, 0);
  console.log('assert - optional General task, null estimates, dry run and failed writes');
}

const week = await mcp({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'timetrack_get_week_summary', arguments: { week_start: '2026-12-21' } } }, token);
const weekPayload = JSON.parse(week.json.result.content[0].text);
console.log('week', week.status, weekPayload.weekStart, weekPayload.totalMinutes, weekPayload.entries?.length);
const rules = JSON.parse(d1("SELECT pattern_type, pattern_key, project_id FROM calendar_match_rules"));
console.log('rules', JSON.stringify(rules[0].results));
const cal = await mcp({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'timetrack_get_calendar_events', arguments: {} } }, token);
const calPayload = JSON.parse(cal.json.result.content[0].text);
console.log('calendar', cal.status, calPayload.needsGoogleAuth, calPayload.error);

const revoked = await fetch(base + '/api/tokens/' + createdBody.id, { method: 'DELETE', headers: { cookie: user.cookie } });
console.log('revoke', revoked.status);
const after = await mcp({ jsonrpc: '2.0', id: 10, method: 'ping' }, token);
console.log('revoked token', after.status);
const opt = await fetch(base + '/mcp', { method: 'OPTIONS' });
console.log('options', opt.status, opt.headers.get('access-control-allow-origin'));

d1("DELETE FROM calendar_match_rules");
d1("DELETE FROM time_entries WHERE project_id = 'p-test'");
d1("DELETE FROM tasks WHERE project_id = 'p-test'");
d1("DELETE FROM api_tokens");
console.log('cleaned local test rows');
