import type { CalendarEvent, TimeEntry } from './store';
import { dayLockStatus, shiftDate, type UnlockWindow } from './periods';
import { colombianHolidays, roundHours } from './timesheet';

export type CalendarPicksMap = Record<string, { projectId: string; taskId: string }>;

export type WeekRowItem =
  | {
      kind: 'event';
      id: string;
      startTime: string;
      endTime: string;
      durationMinutes: number;
      event: CalendarEvent;
      linkedEntry: TimeEntry | null;
    }
  | {
      kind: 'entry';
      id: string;
      startTime: string;
      endTime: string;
      durationMinutes: number;
      entry: TimeEntry;
    };

export type WeekDayGroup = {
  date: string;
  isToday: boolean;
  weekend: boolean;
  holidayLabel: string | null;
  locked: boolean;
  temporarilyOpen: boolean;
  items: WeekRowItem[];
  discardedEvents: CalendarEvent[];
  registeredMinutes: number;
  pendingCount: number;
  batchReadyEvents: CalendarEvent[];
};

export type PrimaryActionState =
  | { mode: 'connect'; batchReadyCount: number; pendingCount: number }
  | { mode: 'confirm'; batchReadyCount: number; pendingCount: number }
  | { mode: 'review'; batchReadyCount: number; pendingCount: number }
  | { mode: 'done'; batchReadyCount: number; pendingCount: number }
  | { mode: 'empty'; batchReadyCount: number; pendingCount: number };

export function eventDurationMinutes(evt: CalendarEvent): number {
  if (typeof evt.durationMinutes === 'number' && evt.durationMinutes >= 0) return evt.durationMinutes;
  const [sh, sm] = evt.startTime.split(':').map(Number);
  const [eh, em] = evt.endTime.split(':').map(Number);
  return Math.max(0, eh * 60 + em - (sh * 60 + sm));
}

export function formatHoursEs(hours: number): string {
  const rounded = roundHours(hours);
  return String(rounded).replace('.', ',');
}

export function formatDurationShort(minutes: number): string {
  const h = roundHours(minutes / 60);
  return formatHoursEs(h) + ' h';
}

/**
 * Counts only clear "Por revisar" events that batch confirmation will register:
 * - status is pending or unmatched (not confirmed, discarded, locked, or possible)
 * - day is open
 * - no schedule overlap
 * - has a project (suggested or user-picked)
 * - not low confidence (unless the user explicitly picked a project)
 */
export function isBatchReady(
  evt: CalendarEvent,
  picks: CalendarPicksMap,
  dayLocked: boolean
): boolean {
  if (dayLocked) return false;
  if (evt.status !== 'pending' && evt.status !== 'unmatched') return false;
  if (evt.overlap) return false;
  const pickedProjectId = picks[evt.id]?.projectId ?? evt.matchedProjectId ?? '';
  if (!pickedProjectId) return false;
  if (!picks[evt.id]?.projectId && evt.confidence === 'low') return false;
  return true;
}

export function isPendingReview(evt: CalendarEvent): boolean {
  return evt.status !== 'confirmed' && evt.status !== 'discarded';
}

export function eventSubtitle(evt: CalendarEvent, hasProject: boolean): string {
  if (evt.status === 'confirmed') {
    return evt.registered?.matchedLegacy ? 'Ya estaba registrado antes' : 'Desde el calendario';
  }
  if (evt.status === 'possible') return '';
  if (!hasProject) return 'No encontramos el proyecto. Elígelo para confirmar.';
  if (evt.confidence === 'low') return 'Sugerencia poco segura';
  if (evt.matchSource === 'history') return 'Sugerido por tu historial';
  if (evt.matchSource === 'exact') return 'Sugerido por el título';
  if (evt.matchSource === 'admin_rule' || evt.matchSource === 'user_rule') return 'Sugerido por una regla';
  if (evt.matchSource === 'suggested') return 'Sugerido por el título';
  return 'Desde el calendario';
}

export function entrySubtitle(entry: TimeEntry): string {
  if (entry.source === 'timer') return 'Con temporizador';
  if (entry.source === 'calendar') return 'Desde el calendario';
  return 'Agregado a mano';
}

export function buildWeekDays(opts: {
  weekStart: string;
  today: string;
  events: CalendarEvent[];
  entries: TimeEntry[];
  picks: CalendarPicksMap;
  lockDays: number;
  isAdmin: boolean;
  unlocks: UnlockWindow[];
  now?: number;
}): WeekDayGroup[] {
  const { weekStart, today, events, entries, picks, lockDays, isAdmin, unlocks } = opts;
  const now = opts.now ?? Date.now();
  const holidaysByYear = new Map<number, Map<string, string>>();
  const getHoliday = (date: string) => {
    const year = Number(date.slice(0, 4));
    if (!holidaysByYear.has(year)) holidaysByYear.set(year, colombianHolidays(year));
    return holidaysByYear.get(year)!.get(date) || null;
  };

  const days: WeekDayGroup[] = [];
  for (let i = 0; i < 7; i++) {
    const date = shiftDate(weekStart, i);
    const lock = dayLockStatus(date, today, lockDays, isAdmin, unlocks, now);
    const dayEvents = events.filter((e) => e.date === date);
    const dayEntries = entries.filter((e) => e.date === date);

    const entryById = new Map(dayEntries.map((e) => [e.id, e]));
    const entryByCalId = new Map<string, TimeEntry>();
    for (const e of dayEntries) {
      if (e.calendarEventId) entryByCalId.set(e.calendarEventId, e);
    }

    const usedEntryIds = new Set<string>();
    const items: WeekRowItem[] = [];
    const discardedEvents: CalendarEvent[] = [];

    for (const evt of dayEvents) {
      if (evt.status === 'discarded') {
        discardedEvents.push(evt);
        continue;
      }
      const linked =
        (evt.registered?.entryId ? entryById.get(evt.registered.entryId) : undefined) ||
        entryByCalId.get(evt.id) ||
        null;
      if (linked && evt.status === 'confirmed') {
        usedEntryIds.add(linked.id);
      }
      items.push({
        kind: 'event',
        id: 'evt:' + evt.id,
        startTime: evt.startTime,
        endTime: evt.endTime,
        durationMinutes: eventDurationMinutes(evt),
        event: evt,
        linkedEntry: linked,
      });
    }

    for (const entry of dayEntries) {
      if (usedEntryIds.has(entry.id)) continue;
      items.push({
        kind: 'entry',
        id: 'entry:' + entry.id,
        startTime: entry.startTime,
        endTime: entry.endTime,
        durationMinutes: entry.durationMinutes,
        entry,
      });
    }

    items.sort((a, b) => a.startTime.localeCompare(b.startTime) || a.id.localeCompare(b.id));

    const registeredMinutes = dayEntries.reduce((sum, e) => sum + e.durationMinutes, 0);
    const pendingCount = dayEvents.filter(isPendingReview).length;
    const batchReadyEvents = dayEvents.filter((e) => isBatchReady(e, picks, lock.locked));

    days.push({
      date,
      isToday: date === today,
      weekend: i >= 5,
      holidayLabel: getHoliday(date),
      locked: lock.locked,
      temporarilyOpen: lock.status === 'temporarily_open',
      items,
      discardedEvents,
      registeredMinutes,
      pendingCount,
      batchReadyEvents,
    });
  }
  return days;
}

export function getPrimaryActionState(
  days: WeekDayGroup[],
  isCalendarConnected: boolean
): PrimaryActionState {
  const batchReadyCount = days.reduce((n, d) => n + d.batchReadyEvents.length, 0);
  const pendingCount = days.reduce((n, d) => n + d.pendingCount, 0);
  const registeredCount = days.reduce(
    (n, d) => n + d.items.filter((it) => it.kind === 'entry' || it.event.status === 'confirmed').length,
    0
  );
  if (!isCalendarConnected && pendingCount === 0 && registeredCount === 0) {
    return { mode: 'connect', batchReadyCount: 0, pendingCount: 0 };
  }
  if (batchReadyCount > 0) {
    return { mode: 'confirm', batchReadyCount, pendingCount };
  }
  if (pendingCount > 0) {
    return { mode: 'review', batchReadyCount: 0, pendingCount };
  }
  if (registeredCount > 0) {
    return { mode: 'done', batchReadyCount: 0, pendingCount: 0 };
  }
  return { mode: 'empty', batchReadyCount: 0, pendingCount: 0 };
}
