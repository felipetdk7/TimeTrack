import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, Lock, Plus } from 'lucide-react';
import { api, apiFetch } from './services/api';
import type { Project, Task, TimeEntry, User } from './data/store';
import { formatDay, formatRange, shiftDate } from './data/periods';
import {
  findFreeSlot,
  mondayOfWeek,
  roundHours,
  toMin,
  type TimesheetData,
  type TimesheetEntry,
} from './data/timesheet';

type Row = { key: string; projectId: string; taskId: string };

const dayNames = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

function fmt(hours: number): string {
  return String(roundHours(hours));
}

function bogotaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function parseHours(value: string): number | null {
  const text = value.trim().replace(',', '.');
  if (!text) return null;
  if (text.includes(':')) {
    const parts = text.split(':');
    if (parts.length !== 2 || parts[0] === '' || parts[1] === '') return null;
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 60);
}

const rowKey = (projectId: string, taskId: string) => projectId + '|' + taskId;
const sumHours = (entries: TimesheetEntry[]) => entries.reduce((n, e) => n + e.durationMinutes, 0) / 60;

export function Timesheet({
  activeUser,
  users,
  projects,
  tasks,
  onChanged,
  onEditEntry,
  week: controlledWeek,
  onWeekChange,
  embedded = false,
}: {
  activeUser: User;
  users: User[];
  projects: Project[];
  tasks: Task[];
  onChanged: () => Promise<void>;
  onEditEntry: (entry: TimeEntry) => void;
  week?: string;
  onWeekChange?: (w: string) => void;
  embedded?: boolean;
}) {
  const today = bogotaToday();
  const [internalWeek, setInternalWeek] = useState(() => mondayOfWeek(today));
  const week = controlledWeek ?? internalWeek;
  const setWeek = (next: string) => {
    if (onWeekChange) onWeekChange(next);
    else setInternalWeek(next);
  };
  const [userId, setUserId] = useState(activeUser.id);
  const [data, setData] = useState<TimesheetData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [added, setAdded] = useState<Row[]>([]);
  const [adding, setAdding] = useState(false);
  const [newProject, setNewProject] = useState('');
  const [newTask, setNewTask] = useState('');
  const [editing, setEditing] = useState<{ row: string; date: string } | null>(null);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [cellError, setCellError] = useState('');
  const [mobileDay, setMobileDay] = useState(() => {
    const today = bogotaToday();
    const monday = mondayOfWeek(today);
    return today >= monday && today <= shiftDate(monday, 6) ? today : monday;
  });
  const focusAfterEdit = useRef<{ row: string; date: string } | null>(null);
  const moveAfterSave = useRef<'down' | 'next' | null>(null);
  const skipBlurSave = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await apiFetch<TimesheetData>(
        '/api/timesheet?week=' + encodeURIComponent(week) + '&userId=' + encodeURIComponent(userId)
      );
      setData(result);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la hoja de horas.');
    } finally {
      setLoading(false);
    }
  }, [week, userId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setEditing(null);
    setCellError('');
    apiFetch<TimesheetData>('/api/timesheet?week=' + encodeURIComponent(week) + '&userId=' + encodeURIComponent(userId))
      .then((result) => {
        if (active) {
          setData(result);
          setError('');
        }
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : 'No se pudo cargar la hoja de horas.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [week, userId]);

  const projectName = useCallback((id: string) => projects.find((p) => p.id === id)?.name || 'Proyecto', [projects]);
  const taskName = useCallback((id: string) => tasks.find((t) => t.id === id)?.name || 'Tarea', [tasks]);

  const current = data && data.weekStart === week && data.userId === userId ? data : null;

  const rows = useMemo(() => {
    const map = new Map<string, Row>();
    for (const e of current?.entries || []) {
      const key = rowKey(e.projectId, e.taskId);
      map.set(key, { key, projectId: e.projectId, taskId: e.taskId });
    }
    for (const r of added) if (!map.has(r.key)) map.set(r.key, r);
    return [...map.values()].sort(
      (a, b) =>
        projectName(a.projectId).localeCompare(projectName(b.projectId), 'es') ||
        taskName(a.taskId).localeCompare(taskName(b.taskId), 'es')
    );
  }, [current, added, projectName, taskName]);

  function beginEdit(row: Row, date: string) {
    if (!current || saving) return;
    const cell = current.entries.filter((e) => rowKey(e.projectId, e.taskId) === row.key && e.date === date);
    setEditing({ row: row.key, date });
    setValue(cell.length ? fmt(sumHours(cell)) : '');
    setCellError('');
  }

  async function save(e: FormEvent, row: Row, date: string) {
    e.preventDefault();
    if (!current || saving) return;
    const minutes = parseHours(value);
    if (minutes === null) {
      setCellError('Escribe las horas como 1.5, 2 o 1:30.');
      return;
    }
    const dayEntries = current.entries.filter((x) => x.date === date);
    const cell = dayEntries.filter((x) => rowKey(x.projectId, x.taskId) === row.key);
    if (cell.length === 0 && minutes === 0) {
      closeEditor(row.key, date);
      return;
    }
    if (cell.length > 1) return;
    const existing = cell[0];
    if (existing && minutes === Math.round(sumHours(cell) * 60)) {
      closeEditor(row.key, date);
      return;
    }
    if (existing && minutes === 0) {
      setCellError('Para eliminar este registro usa el botón Editar detalles o el Historial de Horas.');
      return;
    }
    if (minutes >= 24 * 60) {
      setCellError('La duración debe caber en un solo día.');
      return;
    }
    const others = dayEntries.filter((x) => x.id !== existing?.id);
    const slot = findFreeSlot(others, minutes, existing ? toMin(existing.startTime) : undefined);
    if (!slot) {
      setCellError('No hay un horario libre suficiente en ese día.');
      return;
    }
    setSaving(true);
    setCellError('');
    try {
      if (existing) {
        await apiFetch('/api/entries/' + encodeURIComponent(existing.id), {
          method: 'PATCH',
          body: JSON.stringify({ startTime: slot.startTime, endTime: slot.endTime }),
        });
      } else {
        await api.createEntry({
          userId: current.userId,
          projectId: row.projectId,
          taskId: row.taskId,
          date,
          startTime: slot.startTime,
          endTime: slot.endTime,
          note: taskName(row.taskId),
          source: 'manual',
        });
      }
      // Keep the row visible in this week after saving.
      setAdded((prev) => (prev.some((r) => r.key === row.key) ? prev : [...prev, row]));
      const move = moveAfterSave.current;
      moveAfterSave.current = null;
      let target = { row: row.key, date };
      if (move) {
        const rowIndex = rows.findIndex((r) => r.key === row.key);
        const dayIndex = current.days.findIndex((d) => d.date === date);
        if (move === 'down') {
          const next = rows[Math.min(rows.length - 1, rowIndex + 1)];
          if (next) target = { row: next.key, date };
        } else {
          const nextDay = current.days[dayIndex + 1];
          if (nextDay) target = { row: row.key, date: nextDay.date };
          else if (rows[rowIndex + 1]) target = { row: rows[rowIndex + 1].key, date: current.days[0].date };
        }
      }
      focusAfterEdit.current = target;
      setEditing(null);
      await Promise.all([load(), onChanged().catch(() => undefined)]);
    } catch (err) {
      setCellError(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setSaving(false);
    }
  }

  function openDetails(entry: TimesheetEntry) {
    setEditing(null);
    setCellError('');
    onEditEntry({
      ...entry,
      source: entry.source as TimeEntry['source'],
    });
  }

  function focusCell(row: string, date: string) {
    const el = document.querySelector<HTMLButtonElement>(
      '[data-cell-row="' + CSS.escape(row) + '"][data-cell-date="' + date + '"]'
    );
    el?.focus();
  }

  useEffect(() => {
    if (editing || !focusAfterEdit.current) return;
    const target = focusAfterEdit.current;
    focusAfterEdit.current = null;
    focusCell(target.row, target.date);
  }, [editing, data]);

  function closeEditor(row: string, date: string) {
    focusAfterEdit.current = { row, date };
    setEditing(null);
    setCellError('');
  }

  function onCellKey(e: KeyboardEvent<HTMLButtonElement>, rowIndex: number, dayIndex: number, row: Row, date: string, locked: boolean) {
    const rowCount = rows.length;
    const move = (r: number, d: number) => {
      const nextRow = rows[Math.max(0, Math.min(rowCount - 1, r))];
      const nextDay = current?.days[Math.max(0, Math.min(6, d))];
      if (nextRow && nextDay) focusCell(nextRow.key, nextDay.date);
    };
    if (e.key === 'ArrowRight') { e.preventDefault(); move(rowIndex, dayIndex + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); move(rowIndex, dayIndex - 1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(rowIndex + 1, dayIndex); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(rowIndex - 1, dayIndex); }
    else if (e.key === 'Enter') { e.preventDefault(); if (!locked) beginEdit(row, date); }
    else if (!locked && /^[0-9]$/.test(e.key)) {
      e.preventDefault();
      beginEdit(row, date);
      setValue(e.key);
    }
  }

  // Reload when the detailed editor closes.
  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener('timetrack:entries-changed', refresh);
    return () => window.removeEventListener('timetrack:entries-changed', refresh);
  }, [load]);

  const total = current ? sumHours(current.entries) : 0;
  const goal = current?.adjustedGoalHours || 0;
  const percent = goal > 0 ? Math.min(100, (total / goal) * 100) : total > 0 ? 100 : 0;

  return (
    <div className="space-y-3" data-testid="timesheet">
      {embedded ? (
        <div className="tt-wk-tools">
          {activeUser.role === 'Admin' && (
            <select
              aria-label="Usuario de la hoja de horas"
              value={userId}
              onChange={(e) => {
                setUserId(e.target.value);
                setAdded([]);
              }}
              className="border border-slate-300 rounded-md px-2 py-1 text-xs bg-white h-8"
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          )}
          <span className="tt-spacer" />
          <span className="text-xs text-text-muted">Haz clic en una celda para escribir las horas · Enter guarda · Tab pasa a la siguiente</span>
        </div>
      ) : (
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between pb-3 border-b border-slate-200 gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Hoja de horas</h1>
          <p className="text-xs text-slate-500">Haz clic en una celda para escribir las horas. Zona horaria: América/Bogotá.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {activeUser.role === 'Admin' && (
            <select
              aria-label="Usuario de la hoja de horas"
              value={userId}
              onChange={(e) => {
                setUserId(e.target.value);
                setAdded([]);
              }}
              className="border border-slate-300 rounded-lg px-2 py-1.5 text-xs bg-white"
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          )}
          <button type="button" aria-label="Semana anterior" onClick={() => setWeek(shiftDate(week, -7))} className="p-1.5 border border-slate-300 rounded-lg bg-white cursor-pointer">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs font-semibold text-slate-700" data-testid="timesheet-week">
            {formatRange(week, shiftDate(week, 6))}
          </span>
          <button type="button" aria-label="Semana siguiente" onClick={() => setWeek(shiftDate(week, 7))} className="p-1.5 border border-slate-300 rounded-lg bg-white cursor-pointer">
            <ChevronRight className="w-4 h-4" />
          </button>
          <button type="button" onClick={() => setWeek(mondayOfWeek(today))} className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs cursor-pointer">
            Esta semana
          </button>
        </div>
      </div>
      )}

      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {!current && loading && <p className="text-sm text-slate-500">Cargando hoja de horas...</p>}

      {current && (
        <>
          {!embedded && (
          <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-2" data-testid="timesheet-summary">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-slate-900">
                Total semanal: <span className="text-xl font-mono">{fmt(total)} h</span> de {fmt(current.adjustedGoalHours)} h
              </p>
              <p className="text-xs text-slate-600">
                {total >= current.adjustedGoalHours
                  ? total > current.adjustedGoalHours
                    ? fmt(total - current.adjustedGoalHours) + ' h sobre la meta'
                    : 'Meta cumplida'
                  : 'Faltan ' + fmt(current.adjustedGoalHours - total) + ' h'}
              </p>
            </div>
            <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden" role="progressbar" aria-label="Progreso de la meta semanal" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
              <div className={'h-full rounded-full ' + (total >= goal ? 'bg-emerald-600' : 'bg-emerald-500')} style={{ width: percent + '%' }} />
            </div>
            {current.adjustedGoalHours !== current.weeklyGoalHours && (
              <p className="text-xs text-slate-500">
                Meta ajustada desde {fmt(current.weeklyGoalHours)} h por festivos o días fuera de la oficina.
              </p>
            )}
            {current.calendarStatus !== 'ok' && (
              <p className="text-xs text-amber-700">
                {current.calendarStatus === 'not_connected'
                  ? 'Google Calendar no está conectado; solo se muestran los festivos de Colombia.'
                  : 'No se pudo leer Google Calendar; solo se muestran los festivos de Colombia.'}
              </p>
            )}
          </section>
          )}

          {cellError && <p role="alert" className="text-xs text-rose-700">{cellError}</p>}

          <div className="md:hidden space-y-2" data-testid="timesheet-mobile">
            <div className="flex gap-1 overflow-x-auto pb-1" role="tablist" aria-label="Día de la hoja de horas">
              {current.days.map((d, i) => (
                <button
                  key={d.date}
                  type="button"
                  role="tab"
                  aria-selected={mobileDay === d.date}
                  onClick={() => setMobileDay(d.date)}
                  className={
                    'shrink-0 rounded-lg border px-2 py-1 text-xs cursor-pointer ' +
                    (mobileDay === d.date ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white border-slate-200 text-slate-700')
                  }
                >
                  {dayNames[i]} {d.date.slice(8, 10)}
                </button>
              ))}
            </div>
            {(() => {
              const d = current.days.find((x) => x.date === mobileDay) || current.days[0];
              return (
                <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
                  <div className="px-3 py-2 text-xs text-slate-600">
                    {formatDay(d.date)} · {fmt(d.expectedHours)} h esperadas
                    {d.absences.map((a) => (
                      <div key={a.kind + a.label} className="text-sky-800">
                        {a.kind === 'holiday' ? 'Festivo: ' + a.label : 'Fuera de la oficina: ' + a.label}
                      </div>
                    ))}
                  </div>
                  {rows.length === 0 && <p className="px-3 py-4 text-xs text-slate-500">No hay horas registradas en esta semana.</p>}
                  {rows.map((row) => {
                    const cell = current.entries.filter((e) => rowKey(e.projectId, e.taskId) === row.key && e.date === d.date);
                    const hours = sumHours(cell);
                    const isEditing = editing?.row === row.key && editing.date === d.date;
                    return (
                      <div key={row.key} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11px] text-slate-500 truncate">{projectName(row.projectId)}</div>
                          <div className="text-xs font-semibold text-slate-800 truncate">{taskName(row.taskId)}</div>
                        </div>
                        {isEditing && cell.length <= 1 ? (
                          <form onSubmit={(e) => void save(e, row, d.date)} className="tt-cell-edit">
                            <input
                              autoFocus
                              inputMode="decimal"
                              aria-label={'Horas de ' + taskName(row.taskId)}
                              value={value}
                              disabled={saving}
                              onChange={(e) => setValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape' && !saving) {
                                  skipBlurSave.current = true;
                                  closeEditor(row.key, d.date);
                                }
                              }}
                              onBlur={(e) => {
                                if (skipBlurSave.current) {
                                  skipBlurSave.current = false;
                                  return;
                                }
                                if (!saving && e.currentTarget.form) e.currentTarget.form.requestSubmit();
                              }}
                              className="tt-cell-input num w-16"
                            />
                          </form>
                        ) : (
                          <button
                            type="button"
                            disabled={d.locked || cell.length > 1}
                            onClick={() => (cell.length > 1 ? undefined : beginEdit(row, d.date))}
                            className="min-w-14 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                          >
                            {hours > 0 ? fmt(hours) : '–'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full min-w-[900px] text-xs text-slate-700 border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th scope="col" className="text-left px-3 py-2 min-w-[200px]">Proyecto / Tarea</th>
                  {current.days.map((d, i) => (
                    <th
                      key={d.date}
                      scope="col"
                      data-testid={'timesheet-day-' + d.date}
                      className={
                        'px-1.5 py-2 text-center align-top min-w-[84px] border-l border-slate-200 ' +
                        (d.date === today ? 'tt-col-today ' : '') +
                        (d.absences.length || d.weekend ? 'tt-col-off' : '')
                      }
                    >
                      <div className={d.date === today ? 'tt-today-label font-bold' : 'font-semibold'}>
                        {dayNames[i]} {d.date.slice(8, 10)}/{d.date.slice(5, 7)}
                        {d.locked && <Lock className="inline w-3 h-3 ml-1 text-slate-400" aria-label="Bloqueado" />}
                      </div>
                      {d.absences.map((a) => (
                        <div key={a.kind + a.label} className="mt-1 text-[10px] font-medium text-sky-800 whitespace-normal">
                          {a.kind === 'holiday' ? 'Festivo: ' + a.label : 'Fuera de la oficina: ' + a.label}
                        </div>
                      ))}
                      <div className="mt-1 text-[10px] font-normal text-slate-500">
                        {fmt(d.expectedHours)} h esperadas
                      </div>
                    </th>
                  ))}
                  <th scope="col" className="px-2 py-2 text-center border-l border-slate-200">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-3 py-8 text-center text-slate-500">
                      No hay horas registradas en esta semana. Agrega una fila para registrar tiempo.
                    </td>
                  </tr>
                )}
                {rows.map((row, rowIndex) => {
                  const rowEntries = current.entries.filter((e) => rowKey(e.projectId, e.taskId) === row.key);
                  return (
                    <tr key={row.key} data-testid="timesheet-row">
                      <th scope="row" className="text-left px-3 py-2 font-normal">
                        <div className="text-[11px] text-slate-500">{projectName(row.projectId)}</div>
                        <div className="font-semibold text-slate-800">{taskName(row.taskId)}</div>
                      </th>
                      {current.days.map((d, dayIndex) => {
                        const cell = rowEntries.filter((e) => e.date === d.date);
                        const hours = sumHours(cell);
                        const isEditing = editing?.row === row.key && editing.date === d.date;
                        const label = projectName(row.projectId) + ' / ' + taskName(row.taskId) + ', ' + formatDay(d.date);
                        return (
                          <td
                            key={d.date}
                            className={
                              'tt-td border-l border-slate-100 p-0 text-center align-middle ' +
                              (d.date === today ? 'tt-col-today ' : '') +
                              (d.locked ? 'tt-col-locked ' : '') +
                              (d.absences.length || d.weekend ? 'tt-col-off' : '')
                            }
                          >
                            {isEditing ? (
                              cell.length > 1 ? (
                                <div className="space-y-1">
                                  {cell.map((entry) => (
                                    <button
                                      type="button"
                                      key={entry.id}
                                      onClick={() => openDetails(entry)}
                                      className="block w-full rounded border border-slate-200 bg-white px-1 py-1 text-[10px] hover:bg-slate-50 cursor-pointer"
                                    >
                                      {entry.startTime}–{entry.endTime}
                                    </button>
                                  ))}
                                  <button type="button" onClick={() => setEditing(null)} className="text-[10px] underline cursor-pointer">
                                    Cerrar
                                  </button>
                                </div>
                              ) : (
                                <form onSubmit={(e) => void save(e, row, d.date)} className="tt-cell-edit">
                                  <input
                                    autoFocus
                                    inputMode="decimal"
                                    aria-label={'Horas de ' + label}
                                    value={value}
                                    disabled={saving}
                                    onChange={(e) => setValue(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Escape' && !saving) {
                                        moveAfterSave.current = null;
                                        skipBlurSave.current = true;
                                        closeEditor(row.key, d.date);
                                      } else if (e.key === 'Enter') {
                                        moveAfterSave.current = 'down';
                                      } else if (e.key === 'Tab' && !e.shiftKey) {
                                        e.preventDefault();
                                        moveAfterSave.current = 'next';
                                        e.currentTarget.form?.requestSubmit();
                                      }
                                    }}
                                    onBlur={(e) => {
                                      if (skipBlurSave.current) {
                                        skipBlurSave.current = false;
                                        return;
                                      }
                                      if (!saving && e.currentTarget.form) e.currentTarget.form.requestSubmit();
                                    }}
                                    className="tt-cell-input num"
                                  />
                                  {cell[0] && (
                                    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => openDetails(cell[0])} className="tt-cell-details">
                                      Editar detalles
                                    </button>
                                  )}
                                </form>
                              )
                            ) : (
                              <button
                                type="button"
                                data-cell-row={row.key}
                                data-cell-date={d.date}
                                aria-label={(d.locked ? 'Bloqueado: ' : 'Editar horas: ') + label}
                                aria-disabled={d.locked}
                                onClick={() => beginEdit(row, d.date)}
                                onKeyDown={(e) => onCellKey(e, rowIndex, dayIndex, row, d.date, d.locked)}
                                title={cell.map((e) => e.startTime + '–' + e.endTime).join(', ')}
                                className={
                                  'tt-cell num ' +
                                  (d.locked ? 'tt-cell-locked' : '') +
                                  (cell.length > 1 ? ' tt-cell-multi' : '')
                                }
                              >
                                {hours > 0 ? fmt(hours) : <span className="tt-cell-empty">–</span>}
                                {cell.length > 1 && <span className="tt-cell-dot" aria-label="Varios registros" title="Varios registros" />}
                              </button>
                            )}
                          </td>
                        );
                      })}
                      <td className="border-l border-slate-200 px-2 py-2 text-center font-mono font-semibold align-top">
                        {fmt(sumHours(rowEntries))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-50 border-t border-slate-200">
                <tr>
                  <th scope="row" className="text-left px-3 py-2">Total del día</th>
                  {current.days.map((d) => {
                    const hours = sumHours(current.entries.filter((e) => e.date === d.date));
                    const gap = d.expectedHours - hours;
                    const isGap = d.date <= today && gap > 0.01;
                    return (
                      <td key={d.date} data-testid={'timesheet-total-' + d.date} className="border-l border-slate-200 px-1 py-2 text-center">
                        <div className="font-mono font-bold">{fmt(hours)} h</div>
                        {isGap ? (
                          <div className="text-[11px] text-text-muted">Faltan {fmt(gap)} h</div>
                        ) : hours - d.expectedHours > 0.01 && d.expectedHours > 0 ? (
                          <div className="text-[11px] font-semibold tt-over">+{fmt(hours - d.expectedHours)} h</div>
                        ) : d.absences.length && !d.weekend ? (
                          <div className="text-[10px] text-sky-700">Día no laborable</div>
                        ) : null}
                      </td>
                    );
                  })}
                  <td className="border-l border-slate-200 px-2 py-2 text-center font-mono font-bold">{fmt(total)} h</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {embedded && (
            <p className="text-xs text-text-muted">
              Las horas escritas aquí se guardan como registros del día. Los eventos del calendario por revisar siguen en la vista Lista.
            </p>
          )}

          <ul className="tt-legend" aria-label="Leyenda de la hoja de horas">
            <li><span className="tt-sw" /> Normal</li>
            <li><span className="tt-sw tt-sw-hover" /> Hover</li>
            <li><span className="tt-sw tt-sw-focus" /> Foco</li>
            <li><span className="tt-sw tt-sw-focus" /> Editando</li>
            <li><span className="tt-sw tt-sw-off" /> Fin de semana / festivo</li>
            <li><span className="tt-sw tt-sw-locked" /> Bloqueado</li>
            <li><span className="tt-sw tt-sw-multi" /> Varios registros</li>
            <li><span className="tt-sw tt-sw-today" /> Hoy</li>
          </ul>

          {adding ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newProject || !newTask) return;
                const key = rowKey(newProject, newTask);
                setAdded((prev) => (prev.some((r) => r.key === key) ? prev : [...prev, { key, projectId: newProject, taskId: newTask }]));
                setAdding(false);
                setNewProject('');
                setNewTask('');
              }}
              className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-3"
            >
              <label className="text-xs font-semibold text-slate-700">
                Proyecto
                <select aria-label="Proyecto" required value={newProject} onChange={(e) => { setNewProject(e.target.value); setNewTask(''); }} className="mt-1 block border border-slate-300 rounded-lg px-2 py-1.5 bg-white font-normal">
                  <option value="">Selecciona un proyecto</option>
                  {projects.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Tarea
                <select aria-label="Tarea" required value={newTask} disabled={!newProject} onChange={(e) => setNewTask(e.target.value)} className="mt-1 block border border-slate-300 rounded-lg px-2 py-1.5 bg-white font-normal">
                  <option value="">Selecciona una tarea</option>
                  {tasks.filter((t) => t.projectId === newProject).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <button type="submit" className="rounded-lg bg-slate-900 text-white px-3 py-1.5 text-xs font-semibold cursor-pointer">Agregar</button>
              <button type="button" onClick={() => setAdding(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs cursor-pointer">Cancelar</button>
            </form>
          ) : (
            <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 text-white px-3 py-2 text-xs font-semibold cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Agregar fila
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function TaskProgress({
  logged,
  estimated,
}: {
  logged: number;
  estimated: number | null;
}) {
  if (estimated == null) {
    return (
      <div data-testid="task-progress" className="text-xs text-slate-600">
        Registrado: <span className="font-mono">{fmt(logged)} h</span>
      </div>
    );
  }
  const over = logged > estimated;
  const width = estimated > 0 ? Math.min(100, (logged / estimated) * 100) : over ? 100 : 0;
  return (
    <div data-testid="task-progress" data-over={over ? 'true' : 'false'} className="space-y-1">
      <div className={'flex justify-between gap-2 text-xs ' + (over ? 'text-red-700 font-semibold' : 'text-slate-600')}>
        <span>
          <span className="font-mono">{fmt(logged)} h</span> de <span className="font-mono">{fmt(estimated)} h</span>
        </span>
        {over && <span>Excedido en {fmt(logged - estimated)} h</span>}
      </div>
      <div
        role="progressbar"
        aria-label="Horas registradas frente a estimadas"
        aria-valuemin={0}
        aria-valuemax={Math.max(estimated, 0)}
        aria-valuenow={Math.min(Math.max(logged, 0), Math.max(estimated, 0))}
        className="h-2 rounded-full bg-slate-100 overflow-hidden"
      >
        <div className={'h-full rounded-full ' + (over ? 'bg-red-600' : 'bg-emerald-500')} style={{ width: width + '%' }} />
      </div>
    </div>
  );
}
