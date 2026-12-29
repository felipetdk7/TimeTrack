import type { D1Database } from '@cloudflare/workers-types';
import type { Env } from './env';
import { hashToken, randomId } from './lib/crypto';
import { matchEventToCatalog, shouldSkipCalendarTitle } from './lib/calendar-parser';
import { loadLearnedRules, rememberCalendarMatch } from './lib/match-memory';
import { fetchCalendarEvents, getValidAccessToken } from './lib/google';
import {
  bogotaDateFromIso,
  bogotaDateString,
  bogotaTimeFromIso,
  minutesToTime,
  toMinutes,
} from './lib/bogota';
import { entryTimesToIso, mapEntry } from './lib/mappers';
import { hasOverlap, isEntryLocked, loadLockDays } from './lib/entries-logic';

type RpcId = string | number | null;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS, ...extra },
  });
}

function rpcError(id: RpcId, code: number, message: string, status = 200) {
  return json({ jsonrpc: '2.0', id, error: { code, message } }, status);
}

function rpcResult(id: RpcId, result: unknown) {
  return json({ jsonrpc: '2.0', id, result });
}

function toolText(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError,
  };
}

const TOOLS = [
  {
    name: 'timetrack_list_projects',
    description: 'Lista proyectos activos del catálogo. query filtra por nombre de proyecto o cliente.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'timetrack_list_tasks',
    description: 'Lista tareas activas. only_mine limita a las asignadas al dueño del token.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        query: { type: 'string' },
        only_mine: { type: 'boolean' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'timetrack_get_calendar_events',
    description: 'Lee Google Calendar del dueño del token y devuelve sugerencias de proyecto/tarea.',
    inputSchema: {
      type: 'object',
      properties: {
        days_back: { type: 'number' },
        days_ahead: { type: 'number' },
      },
    },
  },
  {
    name: 'timetrack_log_time',
    description: 'Registra tiempo solo para el dueño del token.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        task_id: { type: 'string' },
        task_title: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        start_time: { type: 'string', description: 'HH:MM' },
        end_time: { type: 'string', description: 'HH:MM' },
        duration_minutes: { type: 'number' },
        notes: { type: 'string' },
      },
      required: ['project_id', 'date'],
    },
  },
  {
    name: 'timetrack_create_task',
    description: 'Crea o reutiliza una tarea y la asigna al dueño del token.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        title: { type: 'string' },
        estimated_hours: { type: 'number' },
      },
      required: ['project_id', 'title'],
    },
  },
  {
    name: 'timetrack_get_week_summary',
    description: 'Resumen semanal del dueño del token: horas totales, desglose diario y entradas.',
    inputSchema: {
      type: 'object',
      properties: {
        week_start: { type: 'string', description: 'YYYY-MM-DD, lunes de la semana' },
      },
    },
  },
];

type TokenUser = { id: string; role: 'admin' | 'employee'; tokenId: string };

async function authenticate(request: Request, env: Env): Promise<TokenUser | null> {
  const header = request.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;
  const hash = await hashToken(match[1]);
  const row = await env.DB.prepare(
    'SELECT t.id as token_id, t.user_id, t.revoked_at, u.role, u.active FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?'
  )
    .bind(hash)
    .first<{
      token_id: string;
      user_id: string;
      revoked_at: string | null;
      role: 'admin' | 'employee';
      active: number;
    }>();
  if (!row || row.revoked_at || row.active !== 1) return null;
  await env.DB.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), row.token_id)
    .run();
  return { id: row.user_id, role: row.role, tokenId: row.token_id };
}

function clampLimit(value: unknown, fallback: number, max: number) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.floor(n));
}

function normQuery(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

async function listProjects(db: D1Database, args: Record<string, unknown>) {
  const limit = clampLimit(args.limit, 50, 230);
  const query = typeof args.query === 'string' ? normQuery(args.query.trim()) : '';
  const rows =
    (
      await db
        .prepare(
          'SELECT p.id, p.name, c.name as client FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.active = 1 ORDER BY p.name'
        )
        .all<{ id: string; name: string; client: string }>()
    ).results || [];
  const filtered = query
    ? rows.filter((r) => normQuery(r.name + ' ' + r.client).includes(query))
    : rows;
  return { projects: filtered.slice(0, limit), total: filtered.length };
}

async function listTasks(db: D1Database, userId: string, args: Record<string, unknown>) {
  const limit = clampLimit(args.limit, 50, 500);
  const query = typeof args.query === 'string' ? normQuery(args.query.trim()) : '';
  const projectId = typeof args.project_id === 'string' ? args.project_id : '';
  const onlyMine = args.only_mine === true;
  const rows =
    (
      await db
        .prepare(
          'SELECT t.id, t.name, t.project_id, t.assignee_id, t.status, p.name as project_name FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.active = 1 ORDER BY t.name'
        )
        .all<{
          id: string;
          name: string;
          project_id: string;
          assignee_id: string | null;
          status: string;
          project_name: string;
        }>()
    ).results || [];
  const filtered = rows.filter((r) => {
    if (projectId && r.project_id !== projectId) return false;
    if (onlyMine && r.assignee_id !== userId) return false;
    if (query && !normQuery(r.name + ' ' + r.project_name).includes(query)) return false;
    return true;
  });
  return {
    tasks: filtered.slice(0, limit).map((r) => ({
      id: r.id,
      name: r.name,
      projectId: r.project_id,
      projectName: r.project_name,
      assignedToMe: r.assignee_id === userId,
      status: r.status,
    })),
    total: filtered.length,
  };
}

async function loadCatalog(db: D1Database) {
  const clients =
    (await db.prepare('SELECT id, name FROM clients WHERE active = 1').all<{ id: string; name: string }>()).results || [];
  const projects =
    (
      await db
        .prepare(
          'SELECT p.id, p.name, p.client_id, c.name as client_name FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.active = 1'
        )
        .all<{ id: string; name: string; client_id: string; client_name: string }>()
    ).results?.map((p) => ({
      id: p.id,
      name: p.name,
      clientId: p.client_id,
      clientName: p.client_name,
    })) || [];
  const tasks =
    (
      await db
        .prepare('SELECT id, name, project_id FROM tasks WHERE active = 1')
        .all<{ id: string; name: string; project_id: string }>()
    ).results?.map((t) => ({ id: t.id, name: t.name, projectId: t.project_id })) || [];
  return { clients, projects, tasks };
}

async function calendarEvents(env: Env, user: TokenUser, args: Record<string, unknown>) {
  const back = clampLimit(args.days_back, 7, 31);
  const ahead = clampLimit(args.days_ahead, 7, 31);
  let token: string | null = null;
  try {
    token = await getValidAccessToken(env, env.DB, user.id);
  } catch {
    token = null;
  }
  if (!token) {
    return {
      error:
        'Google Calendar no está conectado o la autorización expiró. Vuelve a conectar Google Calendar en la aplicación web de TimeTrack.',
      needsGoogleAuth: true,
    };
  }
  const timeMin = bogotaDateString(-back) + 'T00:00:00-05:00';
  const timeMax = bogotaDateString(ahead) + 'T23:59:59-05:00';
  let events: Awaited<ReturnType<typeof fetchCalendarEvents>>;
  try {
    events = await fetchCalendarEvents(token, timeMin, timeMax);
  } catch {
    return {
      error:
        'No se pudo leer Google Calendar. Vuelve a conectar Google Calendar en la aplicación web de TimeTrack.',
      needsGoogleAuth: true,
    };
  }
  const catalog = await loadCatalog(env.DB);
  const learned = await loadLearnedRules(env.DB, user.id);
  const out = [];
  for (const evt of events) {
    if (shouldSkipCalendarTitle(evt.title)) continue;
    const match = matchEventToCatalog(
      evt.title,
      catalog.projects,
      catalog.tasks,
      catalog.clients,
      [],
      learned
    );
    out.push({
      id: evt.id,
      title: evt.title,
      date: bogotaDateFromIso(evt.startIso),
      startTime: bogotaTimeFromIso(evt.startIso),
      endTime: bogotaTimeFromIso(evt.endIso),
      matchedProjectId: match.projectId || '',
      matchedTaskId: match.taskId || '',
      matchSource: match.matchSource || null,
    });
  }
  return { events: out };
}

async function ensureTask(
  db: D1Database,
  userId: string,
  projectId: string,
  title: string,
  estimatedHours?: number
) {
  const name = title.trim();
  const existing = await db
    .prepare(
      'SELECT id, active FROM tasks WHERE project_id = ? AND lower(name) = lower(?)'
    )
    .bind(projectId, name)
    .first<{ id: string; active: number }>();
  if (existing) {
    await db
      .prepare(
        'UPDATE tasks SET active = 1, assignee_id = COALESCE(assignee_id, ?) WHERE id = ?'
      )
      .bind(userId, existing.id)
      .run();
    return { id: existing.id, existed: existing.active === 1 };
  }
  const id = 'task-' + crypto.randomUUID();
  await db
    .prepare(
      'INSERT INTO tasks (id, project_id, name, status, assignee_id, estimated_hours, active, created_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
    )
    .bind(id, projectId, name, 'To do', userId, estimatedHours ?? 8, userId)
    .run();
  return { id, existed: false };
}

async function createTask(db: D1Database, userId: string, args: Record<string, unknown>) {
  const projectId = typeof args.project_id === 'string' ? args.project_id : '';
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  if (!projectId || !title) return { error: 'project_id y title son obligatorios.' };
  const project = await db
    .prepare('SELECT id FROM projects WHERE id = ? AND active = 1')
    .bind(projectId)
    .first();
  if (!project) return { error: 'Proyecto no encontrado.' };
  const estimated = typeof args.estimated_hours === 'number' ? args.estimated_hours : undefined;
  const result = await ensureTask(db, userId, projectId, title, estimated);
  return { id: result.id, existed: result.existed, projectId, title };
}

function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}
function validTime(value: string) {
  return /^\d{2}:\d{2}$/.test(value);
}

async function logTime(env: Env, user: TokenUser, args: Record<string, unknown>) {
  const projectId = typeof args.project_id === 'string' ? args.project_id : '';
  const date = typeof args.date === 'string' ? args.date : '';
  if (!projectId || !validDate(date)) {
    return { error: 'project_id y date (YYYY-MM-DD) son obligatorios.' };
  }
  const project = await env.DB.prepare('SELECT id FROM projects WHERE id = ? AND active = 1')
    .bind(projectId)
    .first();
  if (!project) return { error: 'Proyecto no encontrado.' };

  let taskId = typeof args.task_id === 'string' ? args.task_id : '';
  const taskTitle = typeof args.task_title === 'string' ? args.task_title.trim() : '';
  if (taskId) {
    const task = await env.DB.prepare(
      'SELECT id FROM tasks WHERE id = ? AND project_id = ? AND active = 1'
    )
      .bind(taskId, projectId)
      .first();
    if (!task) return { error: 'La tarea no pertenece a ese proyecto.' };
  } else if (taskTitle) {
    const created = await ensureTask(env.DB, user.id, projectId, taskTitle);
    taskId = created.id;
  } else {
    return { error: 'Indica task_id o task_title.' };
  }

  let start = typeof args.start_time === 'string' ? args.start_time : '';
  let end = typeof args.end_time === 'string' ? args.end_time : '';
  const duration = typeof args.duration_minutes === 'number' ? args.duration_minutes : Number(args.duration_minutes);
  if (start && !validTime(start)) return { error: 'start_time debe ser HH:MM.' };
  if (end && !validTime(end)) return { error: 'end_time debe ser HH:MM.' };
  if (!start && !end && Number.isFinite(duration) && duration > 0) {
    start = '09:00';
    end = minutesToTime(toMinutes(start) + Math.round(duration));
  } else if (start && !end && Number.isFinite(duration) && duration > 0) {
    end = minutesToTime(toMinutes(start) + Math.round(duration));
  } else if (!start && end && Number.isFinite(duration) && duration > 0) {
    start = minutesToTime(toMinutes(end) - Math.round(duration));
  }
  if (!start || !end) {
    return { error: 'Indica start_time y end_time, o duration_minutes.' };
  }
  if (toMinutes(end) <= toMinutes(start)) {
    return { error: 'La hora de fin debe ser posterior a la de inicio.' };
  }

  const lockDays = await loadLockDays(env.DB);
  if (isEntryLocked(date, lockDays, user.role === 'admin')) {
    return { error: 'Período cerrado.' };
  }

  const slices =
    (
      await env.DB.prepare(
        'SELECT id, user_id, started_at, ended_at FROM time_entries WHERE user_id = ? AND is_running = 0'
      )
        .bind(user.id)
        .all<{ id: string; user_id: string; started_at: string; ended_at: string }>()
    ).results?.map((row) => ({
      id: row.id,
      userId: row.user_id,
      date: bogotaDateFromIso(row.started_at),
      startTime: bogotaTimeFromIso(row.started_at),
      endTime: bogotaTimeFromIso(row.ended_at),
    })) || [];
  if (hasOverlap(slices, user.id, date, start, end)) {
    return { error: 'Cruce de horario con otra entrada.' };
  }

  const { startedAt, endedAt, durationSeconds } = entryTimesToIso(date, start, end);
  const id = randomId('entry');
  const notes = typeof args.notes === 'string' ? args.notes : '';
  await env.DB.prepare(
    'INSERT INTO time_entries (id, user_id, project_id, task_id, description, started_at, ended_at, duration_seconds, is_running, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)'
  )
    .bind(id, user.id, projectId, taskId, notes, startedAt, endedAt, durationSeconds, 'manual')
    .run();

  const learnTitle = notes.trim() || taskTitle;
  if (learnTitle) {
    await rememberCalendarMatch(env.DB, user.id, learnTitle, projectId, taskId);
  }

  const row = await env.DB.prepare('SELECT * FROM time_entries WHERE id = ?').bind(id).first();
  return { entry: row ? mapEntry(row as Parameters<typeof mapEntry>[0]) : null };
}

function addDays(date: string, days: number) {
  const d = new Date(date + 'T12:00:00-05:00');
  d.setUTCDate(d.getUTCDate() + days);
  return bogotaDateFromIso(d.toISOString());
}

function mondayOf(date: string) {
  const d = new Date(date + 'T12:00:00-05:00');
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Bogota',
    weekday: 'short',
  }).format(d);
  const map: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  return addDays(date, -(map[weekday] ?? 0));
}

async function weekSummary(db: D1Database, userId: string, args: Record<string, unknown>) {
  const requested = typeof args.week_start === 'string' && validDate(args.week_start)
    ? args.week_start
    : bogotaDateString(0);
  const weekStart = mondayOf(requested);
  const weekEnd = addDays(weekStart, 6);
  const rows =
    (
      await db
        .prepare(
          'SELECT * FROM time_entries WHERE user_id = ? AND is_running = 0 ORDER BY started_at'
        )
        .bind(userId)
        .all()
    ).results || [];
  const entries = rows
    .map((row) => mapEntry(row as Parameters<typeof mapEntry>[0]))
    .filter((e) => e.date >= weekStart && e.date <= weekEnd);
  const daily: Record<string, number> = {};
  for (let i = 0; i < 7; i++) daily[addDays(weekStart, i)] = 0;
  let totalMinutes = 0;
  for (const e of entries) {
    daily[e.date] = (daily[e.date] || 0) + e.durationMinutes;
    totalMinutes += e.durationMinutes;
  }
  return {
    weekStart,
    weekEnd,
    totalMinutes,
    totalHours: Number((totalMinutes / 60).toFixed(2)),
    daily: Object.entries(daily).map(([date, minutes]) => ({
      date,
      minutes,
      hours: Number((minutes / 60).toFixed(2)),
    })),
    entries,
  };
}

async function callTool(env: Env, user: TokenUser, name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'timetrack_list_projects':
      return toolText(await listProjects(env.DB, args));
    case 'timetrack_list_tasks':
      return toolText(await listTasks(env.DB, user.id, args));
    case 'timetrack_get_calendar_events': {
      const result = await calendarEvents(env, user, args);
      return toolText(result, Boolean((result as { error?: string }).error));
    }
    case 'timetrack_log_time': {
      const result = await logTime(env, user, args);
      return toolText(result, Boolean((result as { error?: string }).error));
    }
    case 'timetrack_create_task': {
      const result = await createTask(env.DB, user.id, args);
      return toolText(result, Boolean((result as { error?: string }).error));
    }
    case 'timetrack_get_week_summary':
      return toolText(await weekSummary(env.DB, user.id, args));
    default:
      return toolText({ error: 'Herramienta desconocida: ' + name }, true);
  }
}

export async function handleMcp(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (request.method !== 'POST') {
    return json({ error: 'Usa POST /mcp' }, 405, { Allow: 'POST, OPTIONS' });
  }

  const user = await authenticate(request, env);
  if (!user) {
    return rpcError(
      null,
      -32001,
      'No autorizado. Envía Authorization: Bearer <token> con un token personal vigente.',
      401
    );
  }

  let body: {
    jsonrpc?: string;
    id?: RpcId;
    method?: string;
    params?: Record<string, unknown>;
  };
  try {
    body = await request.json();
  } catch {
    return rpcError(null, -32700, 'JSON inválido', 400);
  }

  const id = body.id ?? null;
  const method = body.method || '';

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return new Response(null, { status: 202, headers: CORS });
  }
  if (method === 'initialize') {
    const requested = typeof body.params?.protocolVersion === 'string' ? body.params.protocolVersion : '';
    const protocolVersion = requested || '2024-11-05';
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'timetrack-tif', version: '1.0.0' },
    });
  }
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') return rpcResult(id, { tools: TOOLS });
  if (method === 'tools/call') {
    const name = typeof body.params?.name === 'string' ? body.params.name : '';
    const args =
      body.params?.arguments && typeof body.params.arguments === 'object'
        ? (body.params.arguments as Record<string, unknown>)
        : {};
    if (!name) return rpcError(id, -32602, 'Falta el nombre de la herramienta');
    try {
      return rpcResult(id, await callTool(env, user, name, args));
    } catch (e) {
      return rpcResult(id, toolText({ error: e instanceof Error ? e.message : 'Error interno' }, true));
    }
  }
  return rpcError(id, -32601, 'Método no encontrado: ' + method);
}
