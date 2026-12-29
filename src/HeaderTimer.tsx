import { useMemo } from 'react';
import type { Project, Task, TimerState, TimeEntry } from './data/store';
import { apiFetch } from './services/api';
import { useEffect, useState } from 'react';

export function HeaderTimerSwitch({
  timer,
  tasks,
  projects,
  onStart,
}: {
  timer: TimerState;
  tasks: Task[];
  projects: Project[];
  onStart: (taskId: string) => void;
}) {
  const options = useMemo(() => {
    const active = new Map(projects.filter((p) => p.active).map((p) => [p.id, p.name]));
    return tasks
      .filter((t) => active.has(t.projectId) && t.id !== timer.taskId)
      .map((t) => ({ id: t.id, label: '[' + active.get(t.projectId) + '] ' + t.name }))
      .sort((a, b) => a.label.localeCompare(b.label, 'es'));
  }, [tasks, projects, timer.taskId]);

  return (
    <select
      data-testid="header-timer-switch"
      aria-label={timer.taskId ? 'Cambiar temporizador a otra tarea' : 'Iniciar temporizador'}
      value=""
      onChange={(e) => {
        if (e.target.value) onStart(e.target.value);
      }}
      className="max-w-[150px] sm:max-w-[180px] bg-slate-800 border border-slate-600 text-slate-100 rounded-lg px-2 py-1.5 text-xs cursor-pointer"
    >
      <option value="">{timer.taskId ? 'Cambiar de tarea…' : 'Iniciar temporizador…'}</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>{o.label}</option>
      ))}
    </select>
  );
}

export function useTaskHours(enabled: boolean, entries: TimeEntry[]) {
  const [hours, setHours] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    apiFetch<{ hours: Record<string, number> }>('/api/task-hours')
      .then((r) => {
        if (active) setHours(r.hours);
      })
      .catch(() => {
        // Fall back to the entries already loaded in the browser.
        if (active) setHours(null);
      });
    return () => {
      active = false;
    };
  }, [enabled, entries]);
  return hours;
}
