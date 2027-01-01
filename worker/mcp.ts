import type { D1Database } from '@cloudflare/workers-types';
import type { Env } from './env';
import { loadActiveUnlocks, loadUserLock, mcpPeriodStatus } from './lib/unlocks';
import { dateDiff, shiftDate } from '../src/data/periods';
import { findPossibleLegacy, legacyEvent, loadLegacyEntries, matchLegacyEntries, type LegacyEvent, type LegacyMatch } from './lib/calendar-legacy';
import { hashToken, randomId } from './lib/crypto';
import { matchEventToCatalog, shouldSkipCalendarTitle } from './lib/calendar-parser';
import { rememberEntryMatchStatements } from './lib/match-memory';
import { loadMatchInputs } from './lib/match-context';
import {
  confirmCalendarEvents,
  loadRegisteredByEvent,
  loadLegacyRegisterDecisions,
  loadLegacyRegisterDecisionEntries,
  withoutEntry,
  loadPossibleByEvent,
  suggestForEvents,
  loadSyncedEvents,
  validCalendarEventId,
  type ConfirmSelection,
} from './lib/calendar-confirm';
import {
  entryWriteError,
  estimateColumns,
  isAbsent,
  isCalendarDate,
  resolveEntryTask,
  validateEntryTime,
  writeEntryWithTask,
} from './lib/entry-tasks';
import { fetchCalendarEvents, getValidAccessToken } from './lib/google';
import { fetchCalendarEventById } from './lib/google-timesheet';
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
    description: 'Lee Google Calendar del dueño del token y devuelve sugerencias de proyecto/tarea. Cada evento incluye calendar_event_id y registered ({entry_id, hours, project, task} o null).',
    inputSchema: {
      type: 'object',
      properties: {
        days_back: { type: 'integer', minimum: 0, maximum: 31, default: 7, description: 'Días anteriores a hoy. 0 y 0 devuelven solo hoy. Máximo 31.' },
        days_ahead: { type: 'integer', minimum: 0, maximum: 31, default: 7, description: 'Días posteriores a hoy. 0 y 0 devuelven solo hoy. Máximo 31.' },
        include_lock_status: { type: 'boolean', default: false, description: 'Incluye el estado de cierre de cada día, los días restantes y las aperturas temporales. Solo lectura.' },
      },
    },
  },
  {
    name: 'timetrack_confirm_events',
    description: 'Confirma eventos de Google Calendar como registros de tiempo del dueño del token. Indica event_ids o selections, o solo date_from y date_to (máximo 31 días) para confirmar todos los eventos pendientes del rango que tengan un proyecto sugerido, igual que Confirmar semana. Usa el proyecto sugerido salvo que se indique otro; sin tarea usa General. Omite eventos ya registrados o coincidentes con registros anteriores, descartados, sin proyecto, con cruce de horario o en período cerrado. Es idempotente por calendar_event_id. dry_run muestra qué se registraría sin escribir. Ejecuta primero con dry_run: true y confirma solo con la aprobación del usuario.',
    inputSchema: {
      type: 'object',
      properties: {
        event_ids: { type: 'array', items: { type: 'string' }, description: 'Ids de eventos de Google Calendar (calendar_event_id).' },
        selections: {
          type: 'array',
          description: 'Alternativa a event_ids: eventos con proyecto/tarea elegidos.',
          items: {
            type: 'object',
            properties: {
              event_id: { type: 'string' },
              project_id: { type: ['string', 'null'] },
              task_id: { type: ['string', 'null'] },
            },
            required: ['event_id'],
          },
        },
        days_back: { type: 'integer', minimum: 0, maximum: 31, default: 7 },
        days_ahead: { type: 'integer', minimum: 0, maximum: 31, default: 7 },
        date_from: { type: 'string', description: 'YYYY-MM-DD, primer día inclusivo en hora de Bogotá. Si no se envían event_ids ni selections, inicia el rango de eventos pendientes a confirmar. Si se omite date_to, solo ese día.' },
        date_to: { type: 'string', description: 'YYYY-MM-DD, último día inclusivo en hora de Bogotá. Sin event_ids ni selections, el rango admite hasta 31 días; con ids, sirve para buscar esos eventos (máximo 62 días).' },
        dry_run: { type: 'boolean', default: false, description: 'Si es true, muestra qué se registraría y qué se omitiría, sin escribir registros.' },
      },
    },
  },
  {
    name: 'timetrack_log_time',
    description: 'Registra tiempo solo para el dueño del token. Si no se indica tarea, usa la tarea General del proyecto. dry_run muestra lo que se registraría sin escribir.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        task_id: { type: ['string', 'null'], description: 'Opcional. Si se omiten task_id y task_title, se usa la tarea General del proyecto.' },
        task_title: { type: ['string', 'null'], description: 'Opcional. Si no existe, crea la tarea en el proyecto.' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        start_time: { type: 'string', description: 'HH:MM' },
        end_time: { type: 'string', description: 'HH:MM' },
        duration_minutes: { type: 'number' },
        notes: { type: 'string' },
        calendar_event_id: { type: 'string', description: 'Opcional. Id del evento de Google Calendar. Si ya existe un registro de este usuario con ese id, no crea otro y devuelve el existente.' },
        dry_run: { type: 'boolean', default: false, description: 'Si es true, devuelve el registro previsto sin escribir nada.' },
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
        estimated_hours: { type: ['number', 'null'], minimum: 0, description: 'Opcional. Sin este valor la tarea queda sin estimado.' },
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
        include_lock_status: { type: 'boolean', default: false, description: 'Incluye el estado de cierre de cada día, los días restantes y las aperturas temporales. Solo lectura.' },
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
  return { id: row.user_id, role: row.role, tokenId: row.token_id };
}

function clampLimit(value: unknown, fallback: number, max: number) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.floor(n));
}

function calendarDays(value: unknown) {
  let n: number;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else return 7;
  if (!Number.isFinite(n)) return 7;
  return Math.min(31, Math.max(0, Math.floor(n)));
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
  const rules =
    (
      await db
        .prepare('SELECT pattern, project_id, task_id, priority FROM calendar_rules WHERE active = 1')
        .all<{ pattern: string; project_id: string | null; task_id: string | null; priority: number }>()
    ).results?.map((r) => ({ pattern: r.pattern, projectId: r.project_id, taskId: r.task_id, priority: r.priority })) || [];
  return { clients, projects, tasks, rules };
}

async function calendarEvents(env: Env, user: TokenUser, args: Record<string, unknown>) {
  const back = calendarDays(args.days_back);
  const ahead = calendarDays(args.days_ahead);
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
  const { learned, context } = await loadMatchInputs(env.DB, user.id);
  const { suggestions } = await suggestForEvents(env.DB, user.id, events);
  const registeredMap = await loadRegisteredByEvent(env.DB, user.id, events, suggestions);
  const possibleMap = await loadPossibleByEvent(env.DB, user.id, events, suggestions, registeredMap);
  const out = [];
  for (const evt of events) {
    if (shouldSkipCalendarTitle(evt.title)) continue;
    const match = matchEventToCatalog(
      evt.title,
      catalog.projects,
      catalog.tasks,
      catalog.clients,
      catalog.rules,
      learned,
      context
    );
    const reg = registeredMap.get(evt.id) || null;
    out.push({
      id: evt.id,
      calendar_event_id: evt.id,
      registered: reg
        ? {
            entry_id: reg.entryId,
            hours: reg.hours,
            project: reg.project,
            task: reg.task,
            ...(reg.matchedLegacy ? { matched_legacy: true } : {}),
          }
        : null,
      title: evt.title,
      date: bogotaDateFromIso(evt.startIso),
      startTime: bogotaTimeFromIso(evt.startIso),
      endTime: bogotaTimeFromIso(evt.endIso),
      possible_previous: possibleMap.has(evt.id)
        ? {
            entry_id: possibleMap.get(evt.id)!.entryId,
            hours: possibleMap.get(evt.id)!.hours,
            project: possibleMap.get(evt.id)!.project,
            task: possibleMap.get(evt.id)!.task,
            date: possibleMap.get(evt.id)!.date,
            start_time: possibleMap.get(evt.id)!.startTime,
            end_time: possibleMap.get(evt.id)!.endTime,
          }
        : null,
      matchedProjectId: match.projectId || '',
      matchedTaskId: match.taskId || '',
      matchSource: match.matchSource || null,
      confidence: match.confidence || null,
    });
  }
  if (args.include_lock_status === true) {
    const dates: string[] = out.map((e) => e.date);
    for (let i = -back; i <= ahead; i++) dates.push(bogotaDateString(i));
    return { events: out, period: await mcpPeriodStatus(env.DB, user, dates) };
  }
  return { events: out };
}

async function confirmEvents(env: Env, user: TokenUser, args: Record<string, unknown>) {
  if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
    return { error: 'dry_run debe ser true o false.' };
  }
  const selections: ConfirmSelection[] = [];
  if (args.event_ids !== undefined) {
    if (!Array.isArray(args.event_ids) || !args.event_ids.every(validCalendarEventId)) {
      return { error: 'event_ids debe ser una lista de ids de eventos.' };
    }
    for (const id of args.event_ids as string[]) selections.push({ eventId: id });
  }
  if (args.selections !== undefined) {
    if (!Array.isArray(args.selections)) return { error: 'selections debe ser una lista.' };
    for (const item of args.selections as unknown[]) {
      if (!item || typeof item !== 'object') return { error: 'Selección inválida.' };
      const row = item as Record<string, unknown>;
      if (!validCalendarEventId(row.event_id)) return { error: 'event_id inválido.' };
      if (row.project_id != null && typeof row.project_id !== 'string') return { error: 'project_id inválido.' };
      if (row.task_id != null && typeof row.task_id !== 'string') return { error: 'task_id inválido.' };
      selections.push({
        eventId: row.event_id,
        ...(row.project_id !== undefined ? { projectId: row.project_id as string | null } : {}),
        ...(row.task_id !== undefined ? { taskId: row.task_id as string | null } : {}),
      });
    }
  }
  if (selections.length === 0 || selections.length > 500) {
    if (args.event_ids != null || args.selections != null || (args.date_from === undefined && args.date_to === undefined)) {
      return { error: 'Indica entre 1 y 500 eventos en event_ids o selections, o un rango con date_from y date_to.' };
    }
  }
  let requestedRange: { from: string; to: string } | null = null;
  if (args.date_from !== undefined || args.date_to !== undefined) {
    const from = args.date_from;
    const to = args.date_to === undefined ? from : args.date_to;
    if (!isCalendarDate(from) || !isCalendarDate(to) || to < from || dateDiff(from, to) > 61) {
      const limit = selections.length === 0 && args.event_ids == null && args.selections == null ? 31 : 62;
      return { error: 'Indica date_from y date_to válidos (YYYY-MM-DD), con un rango máximo de ' + limit + ' días.' };
    }
    requestedRange = { from, to };
  }

  const known = new Map<string, Awaited<ReturnType<typeof fetchCalendarEvents>>[number]>();
  const rangeOnly = selections.length === 0 && requestedRange !== null;
  if (rangeOnly && requestedRange) {
    if (dateDiff(requestedRange.from, requestedRange.to) >= 31) {
      return { error: 'Para confirmar todos los eventos de un rango, date_from y date_to deben abarcar como máximo 31 días.' };
    }
    let rangeToken: string | null = null;
    try {
      rangeToken = await getValidAccessToken(env, env.DB, user.id);
    } catch {
      rangeToken = null;
    }
    if (!rangeToken) {
      return {
        error:
          'Google Calendar no está conectado o la autorización expiró. Vuelve a conectar Google Calendar en la aplicación web de TimeTrack.',
        needsGoogleAuth: true,
      };
    }
    try {
      const live = await fetchCalendarEvents(
        rangeToken,
        requestedRange.from + 'T00:00:00-05:00',
        shiftDate(requestedRange.to, 1) + 'T00:00:00-05:00',
        true
      );
      for (const evt of live) {
        const date = bogotaDateFromIso(evt.startIso);
        if (!evt.allDay && date >= requestedRange.from && date <= requestedRange.to && !shouldSkipCalendarTitle(evt.title)) {
          known.set(evt.id, evt);
        }
      }
    } catch {
      return { error: 'No se pudo leer Google Calendar completo. Inténtalo de nuevo o usa un rango más corto.' };
    }
    const ordered = [...known.values()].sort((a, b) => Date.parse(a.startIso) - Date.parse(b.startIso));
    for (const evt of ordered) selections.push({ eventId: evt.id });
  }
  const synced = rangeOnly ? { events: [] } : await loadSyncedEvents(env.DB, user.id);
  for (const evt of synced.events) known.set(evt.id, evt);

  let token: string | null = null;
  try {
    if (!rangeOnly) token = await getValidAccessToken(env, env.DB, user.id);
  } catch {
    token = null;
  }
  if (token) {
    const back = calendarDays(args.days_back);
    const ahead = calendarDays(args.days_ahead);
    try {
      const live = await fetchCalendarEvents(
        token,
        bogotaDateString(-back) + 'T00:00:00-05:00',
        bogotaDateString(ahead) + 'T23:59:59-05:00'
      );
      for (const evt of live) known.set(evt.id, evt);
    } catch {
      // Fall back to the last web sync.
    }
  }

  // Explicit event ids must resolve even when their dates are outside the default window.
  const unresolved = new Map<string, 'out_of_window' | 'lookup_unavailable'>();
  if (token) {
    const pending = () => [...new Set(selections.map((s) => s.eventId))].filter((id) => !known.has(id));
    if (requestedRange && pending().length > 0) {
      try {
        const ranged = await fetchCalendarEvents(
          token,
          requestedRange.from + 'T00:00:00-05:00',
          requestedRange.to + 'T23:59:59-05:00'
        );
        for (const evt of ranged) known.set(evt.id, evt);
      } catch {
        // Direct lookup below can still resolve the events.
      }
    }
    if (pending().length > 10) {
      const lockDays = await loadLockDays(env.DB);
      const unlocks = await loadActiveUnlocks(env.DB, user.id);
      let back = Math.max(calendarDays(args.days_back), 31, lockDays);
      back = Math.max(back, 31);
      for (const u of unlocks) {
        back = Math.max(back, dateDiff(u.startDate, bogotaDateString(0)));
      }
      try {
        const wider = await fetchCalendarEvents(
          token,
          bogotaDateString(-back) + 'T00:00:00-05:00',
          bogotaDateString(31) + 'T23:59:59-05:00'
        );
        for (const evt of wider) known.set(evt.id, evt);
      } catch {
        // Continue with direct lookups.
      }
    }
    const missing = pending();
    const maxDirect = 40;
    for (let i = 0; i < Math.min(missing.length, maxDirect); i += 5) {
      const chunk = missing.slice(i, Math.min(i + 5, maxDirect));
      const found = await Promise.all(chunk.map((id) => fetchCalendarEventById(token!, id)));
      found.forEach((lookup, index) => {
        const id = chunk[index];
        if (lookup.kind === 'found') known.set(id, lookup.event);
        else if (lookup.kind === 'error') unresolved.set(id, 'lookup_unavailable');
      });
    }
    for (const id of missing.slice(maxDirect)) unresolved.set(id, 'out_of_window');
  }
  if (known.size === 0 && !token && !rangeOnly) {
    return {
      error:
        'Google Calendar no está conectado o la autorización expiró. Vuelve a conectar Google Calendar en la aplicación web de TimeTrack.',
      needsGoogleAuth: true,
    };
  }
  const result = await confirmCalendarEvents(
    env.DB,
    { id: user.id, isAdmin: user.role === 'admin' },
    selections,
    [...known.values()],
    { dryRun: args.dry_run === true, unresolved, skipLowConfidence: rangeOnly }
  );
  return {
    dry_run: result.dryRun,
    ...(rangeOnly && requestedRange ? { date_from: requestedRange.from, date_to: requestedRange.to } : {}),
    summary: result.summary,
    counts: result.counts,
    results: result.results.map((r) => ({
      calendar_event_id: r.eventId,
      title: r.title ?? null,
      result: r.result,
      reason: r.reason ?? null,
      ...(r.error ? { error: r.error } : {}),
      entry_id: r.entryId ?? null,
      project: r.project ?? null,
      task: r.task ?? null,
      date: r.date ?? null,
      start_time: r.startTime ?? null,
      end_time: r.endTime ?? null,
      hours: r.hours ?? null,
    })),
  };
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
      'INSERT INTO tasks (id, project_id, name, status, assignee_id, estimated_hours, unestimated, active, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)'
    )
    .bind(id, projectId, name, 'To do', userId, ...estimateColumns(estimatedHours), userId)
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
  if (
    args.estimated_hours !== undefined &&
    args.estimated_hours !== null &&
    (typeof args.estimated_hours !== 'number' || !Number.isFinite(args.estimated_hours) || args.estimated_hours < 0)
  ) {
    return { error: 'Horas estimadas inválidas.' };
  }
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
  if (!isCalendarDate(date)) return { error: 'Fecha inválida. Usa YYYY-MM-DD.' };
  if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
    return { error: 'dry_run debe ser true o false.' };
  }
  const dryRun = args.dry_run === true;
  let calendarEventId: string | null = null;
  if (args.calendar_event_id !== undefined && args.calendar_event_id !== null && args.calendar_event_id !== '') {
    if (!validCalendarEventId(args.calendar_event_id)) return { error: 'calendar_event_id inválido.' };
    calendarEventId = args.calendar_event_id;
    const dup = await env.DB.prepare(
      'SELECT * FROM time_entries WHERE user_id = ? AND calendar_event_id = ?'
    )
      .bind(user.id, calendarEventId)
      .first();
    if (dup) {
      return {
        already_registered: true,
        calendar_event_id: calendarEventId,
        message: 'Evento ya registrado. No se creó otro registro.',
        entry: mapEntry(dup as Parameters<typeof mapEntry>[0]),
        ...(dryRun ? { dry_run: true, canWrite: false } : {}),
      };
    }
  }

  // MCP always acts as the owner of the token.
  if (
    (!isAbsent(args.user_id) && args.user_id !== user.id) ||
    (!isAbsent(args.userId) && args.userId !== user.id)
  ) {
    return { error: 'No autorizado para registrar tiempo de otro usuario.' };
  }

  const project = await env.DB.prepare('SELECT id, name FROM projects WHERE id = ? AND active = 1')
    .bind(projectId)
    .first<{ id: string; name: string }>();
  if (!project) return { error: 'Proyecto no encontrado.' };

  const task = await resolveEntryTask(env.DB, {
    userId: user.id,
    projectId,
    taskId: args.task_id,
    taskTitle: args.task_title,
    strictProject: true,
  });
  if (task.error !== undefined) return { error: task.error };
  const taskTitle = typeof args.task_title === 'string' ? args.task_title.trim() : '';

  let start = typeof args.start_time === 'string' ? args.start_time : '';
  let end = typeof args.end_time === 'string' ? args.end_time : '';
  const duration = typeof args.duration_minutes === 'number' ? args.duration_minutes : Number(args.duration_minutes);
  if (start && !validTime(start)) return { error: 'start_time debe ser HH:MM.' };
  if (end && !validTime(end)) return { error: 'end_time debe ser HH:MM.' };
  const initialTimeError =
    (start ? validateEntryTimePart(start, 'start_time') : null) ||
    (end ? validateEntryTimePart(end, 'end_time') : null);
  if (initialTimeError) return { error: initialTimeError };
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
  const timeError = validateEntryTime(date, start, end);
  if (timeError) return { error: timeError };
  if (args.notes !== undefined && args.notes !== null && typeof args.notes !== 'string') {
    return { error: 'notes debe ser texto.' };
  }

  if (calendarEventId) {
    const synced = await loadSyncedEvents(env.DB, user.id);
    const stored = synced.events.find((e) => e.id === calendarEventId);
    const entries = await loadLegacyEntries(env.DB, user.id);
    const requested: LegacyEvent = {
      id: calendarEventId,
      title: (typeof args.notes === 'string' && args.notes.trim()) || stored?.title || '',
      date,
      startTime: start,
      endTime: end,
    };
    const others = synced.events.filter((e) => e.id !== calendarEventId).map(legacyEvent);
    let found: LegacyMatch | undefined;
    const { suggestions } = await suggestForEvents(env.DB, user.id, stored ? [stored] : []);
    if (!stored) {
      const synthetic = { id: calendarEventId, title: requested.title, startIso: '', endIso: '', allDay: false };
      const computed = await suggestForEvents(env.DB, user.id, [synthetic]);
      const sug = computed.suggestions.get(calendarEventId);
      if (sug) suggestions.set(calendarEventId, sug);
    }
    if (stored) found = matchLegacyEntries([legacyEvent(stored), ...others], entries, suggestions).get(calendarEventId);
    if (!found) found = matchLegacyEntries([requested, ...others], entries, suggestions).get(calendarEventId);
    if (!found && !(await loadLegacyRegisterDecisions(env.DB, user.id)).has(calendarEventId)) {
      const possible = findPossibleLegacy(
        [...(stored ? [legacyEvent(stored)] : []), requested, ...others],
        entries,
        suggestions
      );
      const candidate = possible.get(calendarEventId);
      if (candidate) {
        return {
          possible_previous: true,
          calendar_event_id: calendarEventId,
          error: 'Posible registro previo: ' + Math.round(((candidate.entry.duration_seconds || 0) / 3600) * 100) / 100 + ' h en ' + candidate.entry.project_name + (candidate.entry.task_name ? ' / ' + candidate.entry.task_name : '') + '. Revisa el evento en la aplicación web y elige "Sí, es este" o "No, registrar igual".',
          entry_id: candidate.entry.id,
          ...(dryRun ? { dry_run: true, canWrite: false } : {}),
        };
      }
    }
    if (found) {
      const dup = await env.DB.prepare('SELECT * FROM time_entries WHERE id = ? AND user_id = ?')
        .bind(found.entry.id, user.id)
        .first();
      return {
        already_registered: true,
        matched_legacy: true,
        calendar_event_id: calendarEventId,
        message: 'Evento ya registrado en una entrada anterior. No se creó otro registro.',
        entry: dup ? mapEntry(dup as Parameters<typeof mapEntry>[0]) : null,
        ...(dryRun ? { dry_run: true, canWrite: false } : {}),
      };
    }
  }

  const { lockDays, isLocked } = await loadUserLock(env.DB, user.id, user.role === 'admin');
  const locked = isLocked(date);
  if (locked && !dryRun) {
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
  const dismissedEntry =
    typeof calendarEventId === 'string' && calendarEventId
      ? (await loadLegacyRegisterDecisionEntries(env.DB, user.id)).get(calendarEventId)
      : undefined;
  const overlap = hasOverlap(withoutEntry(slices, dismissedEntry), user.id, date, start, end);
  if (overlap && !dryRun) {
    return { error: 'Cruce de horario con otra entrada.' };
  }

  const { startedAt, endedAt, durationSeconds } = entryTimesToIso(date, start, end);
  const notes = typeof args.notes === 'string' ? args.notes : '';

  if (dryRun) {
    const blockingError = locked
      ? 'Período cerrado.'
      : overlap
        ? 'Cruce de horario con otra entrada.'
        : null;
    return {
      dry_run: true,
      canWrite: !blockingError,
      ...(blockingError ? { error: blockingError } : {}),
      project: { id: project.id, name: project.name },
      task: {
        id: task.id,
        name: task.name,
        willCreate: task.willCreate,
        willReactivate: task.willReactivate,
        ...(task.willCreate
          ? { assignedTo: task.general ? null : user.id, estimatedHours: null }
          : {}),
      },
      date,
      start: startedAt,
      end: endedAt,
      startTime: start,
      endTime: end,
      durationMinutes: Math.round(durationSeconds / 60),
      durationSeconds,
      notes,
      source: calendarEventId ? 'calendar' : 'manual',
      calendar_event_id: calendarEventId,
      period: { locked, lockDays },
      overlap,
    };
  }

  const id = randomId('entry');
  const learnTitle = notes.trim() || (!isAbsent(args.task_id) || taskTitle ? taskTitle : '');
  const learning = learnTitle
    ? rememberEntryMatchStatements(env.DB, user.id, learnTitle, projectId, id)
    : [];
  try {
    await writeEntryWithTask(
      env.DB,
      task,
      {
        id,
        userId: user.id,
        projectId,
        description: notes,
        startedAt,
        endedAt,
        durationSeconds,
        source: calendarEventId ? 'calendar' : 'manual',
        calendarEventId,
      },
      learning
    );
  } catch (e) {
    return { error: entryWriteError(e) };
  }

  const row = await env.DB.prepare('SELECT * FROM time_entries WHERE id = ?').bind(id).first();
  return { entry: row ? mapEntry(row as Parameters<typeof mapEntry>[0]) : null };
}

function validateEntryTimePart(value: string, field: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : field + ' debe ser HH:MM.';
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

async function recordTokenUse(env: Env, user: TokenUser, skip: boolean) {
  if (skip) return;
  await env.DB.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), user.tokenId)
    .run();
}

async function callTool(env: Env, user: TokenUser, name: string, args: Record<string, unknown>) {
  if (
    (name === 'timetrack_get_week_summary' || name === 'timetrack_get_calendar_events') &&
    args.include_lock_status !== undefined &&
    typeof args.include_lock_status !== 'boolean'
  ) {
    return toolText({ error: 'include_lock_status debe ser true o false.' }, true);
  }
  switch (name) {
    case 'timetrack_list_projects':
      return toolText(await listProjects(env.DB, args));
    case 'timetrack_list_tasks':
      return toolText(await listTasks(env.DB, user.id, args));
    case 'timetrack_get_calendar_events': {
      const result = await calendarEvents(env, user, args);
      return toolText(result, Boolean((result as { error?: string }).error));
    }
    case 'timetrack_confirm_events': {
      const result = await confirmEvents(env, user, args);
      const dry = (result as { dry_run?: boolean }).dry_run === true;
      return toolText(result, !dry && Boolean((result as { error?: string }).error));
    }
    case 'timetrack_log_time': {
      const result = await logTime(env, user, args);
      const dry = (result as { dry_run?: boolean }).dry_run === true;
      return toolText(result, !dry && Boolean((result as { error?: string }).error));
    }
    case 'timetrack_create_task': {
      const result = await createTask(env.DB, user.id, args);
      return toolText(result, Boolean((result as { error?: string }).error));
    }
    case 'timetrack_get_week_summary': {
      const summary = await weekSummary(env.DB, user.id, args);
      if (args.include_lock_status === true) {
        return toolText({
          ...summary,
          period: await mcpPeriodStatus(env.DB, user, summary.daily.map((d) => d.date)),
        });
      }
      return toolText(summary);
    }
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
    await recordTokenUse(env, user, false);
    return rpcError(null, -32700, 'JSON inválido', 400);
  }

  const id = body.id ?? null;
  const method = body.method || '';
  const callArgs = body.params?.arguments as Record<string, unknown> | undefined;
  const isDryRun =
    method === 'tools/call' &&
    (body.params?.name === 'timetrack_log_time' || body.params?.name === 'timetrack_confirm_events') &&
    callArgs?.dry_run === true;
  await recordTokenUse(env, user, isDryRun);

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
