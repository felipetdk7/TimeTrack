import { shiftDate } from './periods';

export function mondayOfWeek(date: string): string {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return shiftDate(date, -((day + 6) % 7));
}

export function weekDatesFrom(date: string): string[] {
  const monday = mondayOfWeek(date);
  return Array.from({ length: 7 }, (_, i) => shiftDate(monday, i));
}

function iso(year: number, month: number, day: number): string {
  return String(year) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}

/** Gregorian Easter Sunday (anonymous algorithm). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

function nextMonday(date: string): string {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return day === 1 ? date : shiftDate(date, (8 - day) % 7);
}

const cache = new Map<number, Map<string, string>>();

/** Colombian public holidays, including Ley Emiliani transfers to Monday. */
export function colombianHolidays(year: number): Map<string, string> {
  const cached = cache.get(year);
  if (cached) return cached;
  const out = new Map<string, string>();
  const add = (date: string, name: string) => {
    const prev = out.get(date);
    out.set(date, prev ? prev + ' / ' + name : name);
  };
  const fixed: Array<[number, number, string]> = [
    [1, 1, 'Año Nuevo'],
    [5, 1, 'Día del Trabajo'],
    [7, 20, 'Día de la Independencia'],
    [8, 7, 'Batalla de Boyacá'],
    [12, 8, 'Inmaculada Concepción'],
    [12, 25, 'Navidad'],
  ];
  const moved: Array<[number, number, string]> = [
    [1, 6, 'Reyes Magos'],
    [3, 19, 'San José'],
    [6, 29, 'San Pedro y San Pablo'],
    [8, 15, 'Asunción de la Virgen'],
    [10, 12, 'Día de la Raza'],
    [11, 1, 'Todos los Santos'],
    [11, 11, 'Independencia de Cartagena'],
  ];
  for (const [m, d, n] of fixed) add(iso(year, m, d), n);
  for (const [m, d, n] of moved) add(nextMonday(iso(year, m, d)), n);
  // Ley 2578 de 2026: trasladable al lunes, desde 2026.
  if (year >= 2026) add(nextMonday(iso(year, 7, 9)), 'Virgen de Chiquinquirá');
  const easter = easterSunday(year);
  add(shiftDate(easter, -3), 'Jueves Santo');
  add(shiftDate(easter, -2), 'Viernes Santo');
  add(shiftDate(easter, 43), 'Ascensión del Señor');
  add(shiftDate(easter, 64), 'Corpus Christi');
  add(shiftDate(easter, 71), 'Sagrado Corazón');
  cache.set(year, out);
  return out;
}

export function roundHours(value: number): number {
  return Math.round(value * 100) / 100;
}

export type DayAbsence = { date: string; kind: 'holiday' | 'out_of_office'; label: string };

export type TimesheetEntry = {
  id: string;
  userId: string;
  projectId: string;
  taskId: string;
  date: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  note: string;
  source: string;
  calendarEventId?: string;
};

export type TimesheetDay = {
  date: string;
  weekend: boolean;
  absences: DayAbsence[];
  expectedHours: number;
  locked: boolean;
};

export type TimesheetData = {
  weekStart: string;
  weekEnd: string;
  userId: string;
  weeklyGoalHours: number;
  adjustedGoalHours: number;
  days: TimesheetDay[];
  entries: TimesheetEntry[];
  calendarStatus: 'ok' | 'not_connected' | 'error';
};

export function buildTimesheetDays(
  weekStart: string,
  goal: number,
  outOfOffice: Array<{ date: string; label: string }>,
  isLocked: (date: string) => boolean = () => false
) {
  const daily = goal / 5;
  const days: TimesheetDay[] = weekDatesFrom(weekStart).map((date, index) => {
    const weekend = index >= 5;
    const absences: DayAbsence[] = [];
    const holiday = colombianHolidays(Number(date.slice(0, 4))).get(date);
    if (holiday) absences.push({ date, kind: 'holiday', label: holiday });
    for (const o of outOfOffice) {
      if (o.date === date && !absences.some((a) => a.kind === 'out_of_office' && a.label === o.label)) {
        absences.push({ date, kind: 'out_of_office', label: o.label });
      }
    }
    return {
      date,
      weekend,
      absences,
      expectedHours: weekend || absences.length > 0 ? 0 : roundHours(daily),
      locked: isLocked(date),
    };
  });
  const offDays = days.filter((d) => !d.weekend && d.absences.length > 0).length;
  return { days, adjustedGoalHours: roundHours(goal - daily * offDays) };
}

export function clock(minutes: number): string {
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
}

export function toMin(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

/** Finds a free slot of the given length. Prefers starting at 08:00, then after the last entry, then any gap. */
export function findFreeSlot(
  occupied: Array<{ startTime: string; endTime: string }>,
  duration: number,
  preferred?: number
): { startTime: string; endTime: string } | null {
  if (duration <= 0) return null;
  const busy = occupied
    .map((o) => [toMin(o.startTime), toMin(o.endTime)] as const)
    .sort((a, b) => a[0] - b[0]);
  const limit = 23 * 60 + 59;
  const free = (start: number) =>
    start >= 0 &&
    start + duration <= limit &&
    !busy.some(([s, e]) => start < e && s < start + duration);
  const candidates = [
    ...(preferred !== undefined ? [preferred] : []),
    8 * 60,
    ...busy.map(([, e]) => e),
    ...busy.map(([s]) => s - duration),
    0,
  ];
  for (const c of candidates) {
    if (free(c)) return { startTime: clock(c), endTime: clock(c + duration) };
  }
  return null;
}
