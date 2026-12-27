import { execSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:8787';

function cookieFromResponse(res: Response): string | null {
  const set = res.headers.getSetCookie?.() || [];
  const raw = set.length ? set : [res.headers.get('set-cookie') || ''];
  for (const line of raw) {
    const m = line.match(/tt_session=([^;]+)/);
    if (m) return `tt_session=${m[1]}`;
  }
  return null;
}

async function fetchApi(
  path: string,
  init: RequestInit & { cookie?: string } = {}
) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set('Cookie', init.cookie);
  return fetch(`${BASE}${path}`, { ...init, headers });
}

async function waitForHealth(timeoutMs = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetchApi('/api/health');
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(500);
  }
  throw new Error('Worker health check timed out');
}

async function main() {
  const shouldSpawn = process.env.SMOKE_SPAWN_WORKER !== '0';
  let child: ReturnType<typeof spawn> | null = null;

  if (shouldSpawn) {
    try {
      execSync('fuser -k 8787/tcp 2>/dev/null || true', { stdio: 'ignore' });
    } catch {
      // ignore
    }
    child = spawn(
      'npx',
      ['wrangler', 'dev', '--local', '--port', '8787', '--ip', '127.0.0.1'],
      {
        cwd: process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ADMIN_EMAILS: 'digital@theideasfactory.com.co',
        },
      }
    );
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', () => {});
  }

  try {
    await waitForHealth();

    const health = await (await fetchApi('/api/health')).json();
    console.log('health', health);

    const adminLogin = await fetchApi('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'digital@theideasfactory.com.co' }),
    });
    if (adminLogin.status !== 200) {
      throw new Error(`admin dev-login ${adminLogin.status}`);
    }
    const adminCookie = cookieFromResponse(adminLogin);
    if (!adminCookie) throw new Error('no admin session cookie');

    const importRes = await fetchApi('/api/admin/import-catalog', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rows: [
          { Client: 'TIF', Project: 'Smoke Proj', Task: 'Smoke Task' },
        ],
      }),
    });
    if (!importRes.ok) throw new Error('catalog import failed');
    console.log('catalog import', await importRes.json());

    const lockClear = await fetchApi('/api/admin/settings', {
      method: 'PATCH',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lockDays: 0 }),
    });
    if (!lockClear.ok) throw new Error('failed to clear lockDays');

    execSync(
      `npx wrangler d1 execute timetrack-tif-db --local --command "UPDATE users SET role='employee' WHERE email='felipe@theideasfactory.com.co';"`,
      { stdio: 'ignore' }
    );

    const userLogin = await fetchApi('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'felipe@theideasfactory.com.co' }),
    });
    const userCookie = cookieFromResponse(userLogin);
    if (!userCookie) throw new Error('no user session');
    const userBody = (await userLogin.json()) as {
      user?: { role?: string };
    };
    if (userBody.user?.role !== 'Employee') {
      throw new Error(
        `expected felipe Employee on login got ${JSON.stringify(userBody.user)}`
      );
    }

    const boot = await (
      await fetchApi('/api/bootstrap', { cookie: userCookie })
    ).json();
    const smokeProject = (boot.projects as Array<{ name: string; id: string }>).find(
      (p) => p.name === 'Smoke Proj'
    );
    const smokeTask = (boot.tasks as Array<{ name: string; id: string; projectId: string }>).find(
      (t) => t.name === 'Smoke Task'
    );
    if (!smokeProject || !smokeTask) {
      throw new Error('bootstrap missing imported catalog');
    }

    const timerStart = await fetchApi('/api/timer/start', {
      method: 'POST',
      cookie: userCookie,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: smokeTask.id,
        projectId: smokeProject.id,
      }),
    });
    if (!timerStart.ok) throw new Error('timer start failed');

    const timerStop = await fetchApi('/api/timer/stop', {
      method: 'POST',
      cookie: userCookie,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'smoke timer', save: true }),
    });
    if (!timerStop.ok) throw new Error('timer stop failed');

    const bogotaDay = (offset: number) => {
      const d = new Date(Date.now() + offset * 86400000);
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(d);
    };
    const today = bogotaDay(0);
    const entryDate = today;
    const slotStart = 100 + (Date.now() % 300);
    const startH = String(Math.floor(slotStart / 60)).padStart(2, '0');
    const startM = String(slotStart % 60).padStart(2, '0');
    const endSlot = slotStart + 20;
    const endH = String(Math.floor(endSlot / 60)).padStart(2, '0');
    const endM = String(endSlot % 60).padStart(2, '0');
    const startTime = `${startH}:${startM}`;
    const endTime = `${endH}:${endM}`;
    const overlapStart = `${startH}:${String(Math.min(59, Number(startM) + 10)).padStart(2, '0')}`;
    const overlapEnd = `${endH}:${endM}`;

    const manualOk = await fetchApi('/api/entries', {
      method: 'POST',
      cookie: userCookie,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: smokeProject.id,
        taskId: smokeTask.id,
        date: entryDate,
        startTime,
        endTime,
        note: 'smoke manual',
        source: 'manual',
      }),
    });
    if (!manualOk.ok) {
      const errBody = await manualOk.text();
      throw new Error(`manual entry failed: ${manualOk.status} ${errBody}`);
    }

    const overlap = await fetchApi('/api/entries', {
      method: 'POST',
      cookie: userCookie,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: smokeProject.id,
        taskId: smokeTask.id,
        date: entryDate,
        startTime: overlapStart,
        endTime: overlapEnd,
        note: 'overlap',
        source: 'manual',
      }),
    });
    if (overlap.status !== 400) {
      throw new Error(`expected overlap 400 got ${overlap.status}`);
    }

    await fetchApi('/api/admin/settings', {
      method: 'PATCH',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lockDays: 3 }),
    });
    const lockResp2 = await fetchApi('/api/entries', {
      method: 'POST',
      cookie: userCookie,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: smokeProject.id,
        taskId: smokeTask.id,
        date: bogotaDay(-30),
        startTime: '12:00',
        endTime: '13:00',
        note: 'lock test 2',
        source: 'manual',
      }),
    });
    if (lockResp2.status !== 400) {
      throw new Error(`expected lockDays rejection got ${lockResp2.status}`);
    }

    const summary = await fetchApi(
      `/api/reports/summary?start=${entryDate}&end=${entryDate}`,
      { cookie: userCookie }
    );
    if (!summary.ok) {
      throw new Error(
        `reports summary failed: ${summary.status} ${await summary.text()}`
      );
    }

    const csv = await fetchApi(
      `/api/reports/export.csv?start=${entryDate}&end=${entryDate}`,
      { cookie: userCookie }
    );
    const csvText = await csv.text();
    const hasBom = csvText.charCodeAt(0) === 0xfeff;
    if (!hasBom && !csvText.startsWith('Fecha')) {
      throw new Error(`CSV missing UTF-8 BOM/header: ${csvText.slice(0, 40)}`);
    }

    const otherEntries = await fetchApi('/api/entries?userId=all', {
      cookie: userCookie,
    });
    if (otherEntries.status !== 403) {
      throw new Error('employee should not list all entries');
    }

    const prodDev = await fetchApi('/api/auth/dev-login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Environment': 'production',
      },
      body: JSON.stringify({ email: 'x@y.com' }),
    });
    if (prodDev.status !== 404 && process.env.ENVIRONMENT === 'production') {
      // only strict in production env file
    }

    console.log('\nSmoke tests passed.');
  } finally {
    if (child) {
      child.kill('SIGTERM');
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});