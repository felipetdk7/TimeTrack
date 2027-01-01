// Run only against an isolated local Worker and local D1:
// node scripts/task-order.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const base = process.env.TIMETRACK_TEST_URL || 'http://127.0.0.1:8799';
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) {
  throw new Error('This test only runs against a local Worker.');
}

const suffix = Date.now().toString(36);
const tid = (name) => 'order-' + suffix + '-' + name;
const client = tid('client');
const project = tid('project');

function d1(sql) {
  const command = [
    'd1', 'execute', 'timetrack-tif-db', '--local', '--env=', '--json',
    ...(process.env.TIMETRACK_TEST_PERSIST
      ? ['--persist-to', process.env.TIMETRACK_TEST_PERSIST]
      : []),
    '--command', sql,
  ];
  const output = execFileSync('./node_modules/.bin/wrangler', command, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const parsed = JSON.parse(output);
  return parsed[parsed.length - 1].results || [];
}
const q = (value) => "'" + String(value).replaceAll("'", "''") + "'";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok - ' + name);
}

async function request(method, path, user, body, raw = false) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(user ? { cookie: user.cookie } : {}),
    },
    ...(body !== undefined ? { body: raw ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}

async function login(name) {
  const email = name === 'admin'
    ? 'digital@theideasfactory.com.co'
    : tid(name) + '@theideasfactory.com.co';
  const res = await fetch(base + '/api/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie()
    .map((line) => line.split(';')[0])
    .find((line) => line.startsWith('tt_session='));
  assert.ok(cookie);
  const body = await res.json();
  return { cookie, id: body.user.id };
}

const put = (user, status, orderedTaskIds) =>
  request('PUT', '/api/tasks/order', user, { status, orderedTaskIds });

async function orderOf(user) {
  const res = await request('GET', '/api/bootstrap', user);
  assert.equal(res.status, 200);
  return Object.fromEntries(
    Object.entries(res.json.taskOrder || {})
      .filter(([id]) => id.startsWith('order-' + suffix + '-'))
      .sort((a, b) => a[1] - b[1])
  );
}

const users = [];
try {
  const a = await login('a');
  const b = await login('b');
  const admin = await login('admin');
  users.push(a, b);

  const task = (name, assignee, status = 'To do') =>
    '(' + [tid(name), project, name, status, assignee].map((v) => v == null ? 'NULL' : q(v)).join(',') + ',1)';

  d1(
    'INSERT INTO clients (id, name) VALUES (' + q(client) + ',' + q(client) + ');' +
    'INSERT INTO projects (id, client_id, name, active) VALUES (' + [project, client, project].map(q).join(',') + ',1);' +
    'INSERT INTO tasks (id, project_id, name, status, assignee_id, active) VALUES ' +
    [
      task('1', a.id),
      task('2', a.id),
      task('3', a.id),
      task('logged', b.id),
      task('unassigned', null),
      task('other', b.id),
      task('progress', a.id, 'In progress'),
    ].join(',') + ';' +
    'INSERT INTO time_entries (id,user_id,project_id,task_id,started_at,ended_at,duration_seconds,is_running,source) VALUES (' +
    [tid('entry'), a.id, project, tid('logged'), '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z'].map(q).join(',') +
    ",3600,0,'manual');"
  );

  let res = await put(null, 'To do', [tid('1')]);
  check('requires authentication', () => assert.equal(res.status, 401));

  const first = [tid('3'), tid('1'), tid('2'), tid('logged')];
  res = await put(a, 'To do', first);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const saved = await orderOf(a);
  check('persists order, including tasks visible through time entries', () => {
    assert.deepEqual(Object.keys(saved), first);
    assert.deepEqual(Object.values(saved), [0, 1, 2, 3]);
  });

  const aAgain = await login('a');
  assert.equal(aAgain.id, a.id);
  const persisted = await orderOf(aAgain);
  check('persists across a new session', () => assert.deepEqual(Object.keys(persisted), first));

  const second = [tid('other'), tid('logged')];
  res = await put(b, 'To do', second);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const bOrder = await orderOf(b);
  const aOrder = await orderOf(a);
  check('stores an independent order for each user', () => {
    assert.deepEqual(Object.keys(bOrder), second);
    assert.deepEqual(Object.keys(aOrder), first);
  });

  for (const hidden of ['other', 'unassigned']) {
    res = await put(a, 'To do', [tid('2'), tid(hidden)]);
    const current = await orderOf(a);
    check('rejects hidden task ' + hidden + ' without partial writes', () => {
      assert.equal(res.status, 403);
      assert.deepEqual(Object.keys(current), first);
    });
  }

  res = await request('PUT', '/api/tasks/order', a, {
    status: 'To do', orderedTaskIds: [tid('other')], userId: admin.id,
  });
  check('rejects attempts to choose another user', () => assert.equal(res.status, 400));

  for (const body of [
    null,
    [],
    { status: 'Unknown', orderedTaskIds: [] },
    { status: 'To do', orderedTaskIds: 'x' },
    { status: 'To do', orderedTaskIds: [1] },
    { status: 'To do', orderedTaskIds: [tid('1'), tid('1')] },
  ]) {
    const invalid = await request('PUT', '/api/tasks/order', a, body);
    assert.equal(invalid.status, 400, JSON.stringify(body));
  }
  res = await request('PUT', '/api/tasks/order', a, '{', true);
  check('rejects invalid bodies and duplicate ids', () => assert.equal(res.status, 400));

  res = await put(a, 'To do', [tid('progress')]);
  check('rejects a task that belongs to another column', () => assert.equal(res.status, 409));
  res = await put(a, 'To do', [tid('missing')]);
  check('rejects an unknown task', () => assert.equal(res.status, 404));

  res = await request('PATCH', '/api/tasks/' + tid('2'), a, { status: 'Done' });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  res = await request('PATCH', '/api/tasks/' + tid('3'), a, { status: 'Done' });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  res = await put(a, 'Done', [tid('3'), tid('2')]);
  const moved = await orderOf(a);
  check('saves the position after a cross-column status change', () => {
    assert.equal(res.status, 200);
    assert.equal(moved[tid('3')], 0);
    assert.equal(moved[tid('2')], 1);
  });

  // More than D1's 100 bound-parameter limit.
  const many = Array.from({ length: 120 }, (_, i) => tid('many-' + i));
  d1('INSERT INTO tasks (id, project_id, name, status, assignee_id, active) VALUES ' +
    many.map((id) => '(' + [id, project, id, 'In progress', b.id].map(q).join(',') + ',1)').join(',') + ';');
  const adminOrder = [tid('unassigned'), tid('other'), tid('1')];
  res = await put(admin, 'To do', adminOrder);
  check('admin can order any active task', () => assert.equal(res.status, 200));
  res = await put(admin, 'In progress', [...many].reverse());
  const manySaved = await orderOf(admin);
  check('admin can save a large column', () => {
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(manySaved[many[119]], 0);
    assert.equal(manySaved[many[0]], 119);
  });
  res = await put(b, 'In progress', []);
  check('empty partial order is accepted', () => assert.equal(res.status, 200));

  res = await request('DELETE', '/api/tasks/' + tid('logged'), admin);
  assert.equal(res.status, 200);
  res = await request('DELETE', '/api/tasks/' + tid('1'), admin);
  assert.equal(res.status, 200);
  const afterDelete = await orderOf(a);
  check('archived and deleted tasks leave no order rows', () => {
    assert.equal(afterDelete[tid('logged')], undefined);
    assert.equal(afterDelete[tid('1')], undefined);
    assert.equal(
      d1('SELECT COUNT(*) AS n FROM user_task_order WHERE task_id IN (' +
        q(tid('logged')) + ',' + q(tid('1')) + ')')[0].n,
      0
    );
  });

  res = await put(a, 'To do', [tid('logged')]);
  check('rejects ordering an archived task', () => assert.equal(res.status, 404));

  const revived = await request('POST', '/api/tasks', a, {
    projectId: project, name: 'logged',
  });
  assert.equal(revived.status, 200, JSON.stringify(revived.json));
  const afterRevive = await orderOf(a);
  check('restored task has no saved position', () => {
    assert.equal(afterRevive[tid('logged')], undefined);
  });

  console.log('task order tests passed: ' + passed);
} finally {
  d1(
    'DELETE FROM time_entries WHERE project_id = ' + q(project) + ';' +
    'DELETE FROM tasks WHERE project_id = ' + q(project) + ';' +
    'DELETE FROM projects WHERE id = ' + q(project) + ';' +
    'DELETE FROM clients WHERE id = ' + q(client) + ';' +
    (users.length
      ? 'DELETE FROM sessions WHERE user_id IN (' + users.map((u) => q(u.id)).join(',') + ');' +
        'DELETE FROM users WHERE id IN (' + users.map((u) => q(u.id)).join(',') + ');'
      : '')
  );
}
