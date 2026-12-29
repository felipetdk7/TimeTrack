import { useState } from 'react';
import { apiFetch } from './services/api';

export function WeeklyGoalSettings({
  value,
  onSaved,
}: {
  value: number;
  onSaved: (value: number) => void;
}) {
  const [goal, setGoal] = useState(String(value));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  return (
    <form
      className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const n = Number(goal);
        setMessage('');
        setError('');
        if (!Number.isFinite(n) || n <= 0 || n > 168) {
          setError('La meta semanal debe ser mayor que 0 y máximo 168 horas.');
          return;
        }
        setBusy(true);
        try {
          await apiFetch('/api/admin/settings', {
            method: 'PATCH',
            body: JSON.stringify({ weeklyGoalHours: n }),
          });
          onSaved(n);
          setMessage('Meta semanal guardada.');
        } catch (err) {
          setError(err instanceof Error ? err.message : 'No se pudo guardar la meta.');
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="block text-xs font-bold text-slate-700">
        Meta semanal de horas (para todo el equipo)
        <input aria-label="Meta semanal de horas (para todo el equipo)"
          type="number"
          min="0.5"
          max="168"
          step="0.5"
          required
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          className="mt-1.5 w-full bg-slate-50 border border-slate-200 px-3 py-2 rounded-lg text-sm text-slate-700 font-normal"
        />
      </label>
      <p className="text-xs text-slate-500">
        Se distribuye de lunes a viernes. Los festivos de Colombia y los días completos fuera de la oficina reducen las horas esperadas.
      </p>
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      {message && <p role="status" className="text-xs text-emerald-700">{message}</p>}
      <div className="flex justify-end">
        <button type="submit" disabled={busy} className="bg-slate-900 hover:bg-slate-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer">
          Guardar meta
        </button>
      </div>
    </form>
  );
}

type Plan = {
  dryRun: boolean;
  assigned: number;
  assign: Array<{ taskId: string; task: string; project: string; hours: number; userName: string }>;
  skipped: Array<{ taskId: string; task: string; project: string; hours: number; reason: 'multiple_users' | 'inactive_user'; users: number }>;
};

export function TaskAssignmentPanel({ onChanged }: { onChanged: () => Promise<void> }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(dryRun: boolean) {
    setBusy(true);
    setError('');
    try {
      const result = await apiFetch<Plan>('/api/admin/task-assignment-backfill', {
        method: 'POST',
        body: JSON.stringify({ dryRun }),
      });
      setPlan(result);
      if (!dryRun) await onChanged().catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la asignación.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3" data-testid="task-assignment-panel">
      <h2 className="text-sm font-bold text-slate-900">Asignar tareas anteriores sin responsable</h2>
      <p className="text-xs text-slate-500">
        Cuando alguien registra horas en una tarea sin responsable, queda asignada a esa persona. Para tareas anteriores, revisa primero la propuesta: solo se asignan las tareas en las que una única persona registró horas.
      </p>
      <button type="button" disabled={busy} onClick={() => void run(true)} className="border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50">
        Ver propuesta
      </button>
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      {plan && (
        <div className="space-y-2 text-xs">
          <p role="status" className="font-semibold text-slate-800">
            {plan.dryRun
              ? 'Se asignarían ' + plan.assign.length + ' tareas.'
              : 'Se asignaron ' + plan.assigned + ' tareas.'}
            {' '}Omitidas: {plan.skipped.length}.
          </p>
          {plan.assign.length > 0 && (
            <ul className="max-h-60 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-lg">
              {plan.assign.map((a) => (
                <li key={a.taskId} className="px-2 py-1.5">
                  {a.project} / <strong>{a.task}</strong> → {a.userName} ({a.hours} h)
                </li>
              ))}
            </ul>
          )}
          {plan.skipped.length > 0 && (
            <ul className="max-h-40 overflow-y-auto text-slate-600 space-y-1">
              {plan.skipped.map((a) => (
                <li key={a.taskId}>
                  {a.project} / {a.task}: {a.reason === 'multiple_users' ? a.users + ' personas registraron horas' : 'usuario inactivo'}
                </li>
              ))}
            </ul>
          )}
          {plan.dryRun && plan.assign.length > 0 && (
            <button type="button" disabled={busy} onClick={() => void run(false)} className="bg-emerald-600 text-white rounded-lg px-3 py-1.5 font-semibold cursor-pointer disabled:opacity-50">
              Aplicar {plan.assign.length} asignaciones
            </button>
          )}
        </div>
      )}
    </section>
  );
}
