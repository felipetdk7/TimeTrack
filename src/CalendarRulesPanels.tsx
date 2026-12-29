import React, { useEffect, useState } from 'react';
import { api, ApiError, type AdminPrefixRule, type CalendarUserRule } from './services/api';

type ProjectOption = { id: string; name: string; client: string; active: boolean };
type TaskOption = { id: string; name: string; projectId: string };

const inputClass =
  'w-full text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white text-slate-800 focus:outline-none focus:border-emerald-500';

function errorText(e: unknown, fallback: string) {
  return e instanceof ApiError ? e.message : fallback;
}

function ProjectTaskSelects({
  projects,
  tasks,
  projectId,
  taskId,
  onProject,
  onTask,
}: {
  projects: ProjectOption[];
  tasks: TaskOption[];
  projectId: string;
  taskId: string;
  onProject: (id: string) => void;
  onTask: (id: string) => void;
}) {
  return (
    <>
      <select value={projectId} onChange={(e) => onProject(e.target.value)} className={inputClass} aria-label="Proyecto">
        <option value="">Proyecto…</option>
        {projects
          .filter((p) => p.active)
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.client}
            </option>
          ))}
      </select>
      <select
        value={taskId}
        disabled={!projectId}
        onChange={(e) => onTask(e.target.value)}
        className={inputClass + ' disabled:bg-slate-50'}
        aria-label="Tarea"
      >
        <option value="">{projectId ? 'General / sin tarea fija' : 'Elige un proyecto'}</option>
        {tasks
          .filter((t) => t.projectId === projectId)
          .map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
      </select>
    </>
  );
}

const TYPE_LABEL: Record<CalendarUserRule['type'], string> = {
  exact_title: 'Título exacto',
  prefix: 'Prefijo',
  contains: 'Contiene',
};

export function MyCalendarRulesPanel({
  projects,
  tasks,
}: {
  projects: ProjectOption[];
  tasks: TaskOption[];
}) {
  const [rules, setRules] = useState<CalendarUserRule[]>([]);
  const [error, setError] = useState('');
  const [pattern, setPattern] = useState('');
  const [type, setType] = useState<CalendarUserRule['type']>('contains');
  const [projectId, setProjectId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState({ type: 'contains' as CalendarUserRule['type'], pattern: '', projectId: '', taskId: '' });
  const [open, setOpen] = useState(false);

  const load = async () => {
    try {
      const res = await api.myCalendarRules();
      setRules(res.rules);
    } catch (e) {
      setError(errorText(e, 'No se pudieron cargar tus reglas.'));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const add = async () => {
    setError('');
    try {
      const res = await api.saveMyCalendarRule({ type, pattern, projectId, taskId: taskId || null });
      setRules(res.rules);
      setPattern('');
      setTaskId('');
    } catch (e) {
      setError(errorText(e, 'No se pudo guardar la regla.'));
    }
  };

  const saveEdit = async (id: string) => {
    setError('');
    try {
      const res = await api.updateMyCalendarRule(id, {
        type: edit.type,
        pattern: edit.pattern,
        projectId: edit.projectId,
        taskId: edit.taskId || null,
      });
      setRules(res.rules);
      setEditing(null);
    } catch (e) {
      setError(errorText(e, 'No se pudo actualizar la regla.'));
    }
  };

  const remove = async (id: string) => {
    setError('');
    try {
      const res = await api.deleteMyCalendarRule(id);
      setRules(res.rules);
    } catch (e) {
      setError(errorText(e, 'No se pudo eliminar la regla.'));
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3" data-testid="my-rules">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between text-left cursor-pointer"
        aria-expanded={open}
      >
        <h3 className="text-sm font-bold text-slate-900">Mis reglas</h3>
        <span className="text-xs text-slate-500">{rules.length} · {open ? 'Ocultar' : 'Ver'}</span>
      </button>
      {open && (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">
            Reglas aprendidas de tus registros y reglas propias: si el título contiene X, va a Y.
          </p>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <select value={type} onChange={(e) => setType(e.target.value as CalendarUserRule['type'])} className={inputClass} aria-label="Tipo de regla">
                <option value="contains">Si el título contiene</option>
                <option value="exact_title">Si el título es exactamente</option>
                <option value="prefix">Si el título empieza por (prefijo)</option>
              </select>
              <input
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="Texto del título"
                className={inputClass}
                aria-label="Texto de la regla"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <ProjectTaskSelects
                projects={projects}
                tasks={tasks}
                projectId={projectId}
                taskId={taskId}
                onProject={(id) => {
                  setProjectId(id);
                  setTaskId('');
                }}
                onTask={setTaskId}
              />
            </div>
            <button
              type="button"
              disabled={!pattern.trim() || !projectId}
              onClick={() => void add()}
              className="bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
            >
              Agregar regla
            </button>
          </div>
          <ul className="divide-y divide-slate-100">
            {rules.length === 0 && <li className="text-xs text-slate-400 py-2">Todavía no tienes reglas.</li>}
            {rules.map((rule) => (
              <li key={rule.id} className="py-2 text-xs space-y-1" data-testid="my-rule">
                {editing === rule.id ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={edit.type}
                        onChange={(e) => setEdit({ ...edit, type: e.target.value as CalendarUserRule['type'] })}
                        className={inputClass}
                      >
                        <option value="contains">Contiene</option>
                        <option value="exact_title">Título exacto</option>
                        <option value="prefix">Prefijo</option>
                      </select>
                      <input value={edit.pattern} onChange={(e) => setEdit({ ...edit, pattern: e.target.value })} className={inputClass} />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <ProjectTaskSelects
                        projects={projects}
                        tasks={tasks}
                        projectId={edit.projectId}
                        taskId={edit.taskId}
                        onProject={(id) => setEdit({ ...edit, projectId: id, taskId: '' })}
                        onTask={(id) => setEdit({ ...edit, taskId: id })}
                      />
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => void saveEdit(rule.id)} className="text-emerald-700 font-semibold cursor-pointer">
                        Guardar
                      </button>
                      <button type="button" onClick={() => setEditing(null)} className="text-slate-500 cursor-pointer">
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-slate-800 break-words">
                        <span className="font-semibold">{TYPE_LABEL[rule.type]}</span> “{rule.pattern}” →{' '}
                        {rule.projectName}
                        {rule.taskName ? ' / ' + rule.taskName : ''}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {rule.learned ? 'Aprendida' : 'Propia'} · {rule.hitCount} {rule.hitCount === 1 ? 'uso' : 'usos'}
                      </p>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(rule.id);
                          setEdit({
                            type: rule.type,
                            pattern: rule.pattern,
                            projectId: rule.projectId,
                            taskId: rule.taskId || '',
                          });
                        }}
                        className="text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        Editar
                      </button>
                      <button type="button" onClick={() => void remove(rule.id)} className="text-red-600 hover:text-red-700 cursor-pointer">
                        Eliminar
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function AdminPrefixRulesPanel({
  projects,
  tasks,
}: {
  projects: ProjectOption[];
  tasks: TaskOption[];
}) {
  const [rules, setRules] = useState<AdminPrefixRule[]>([]);
  const [error, setError] = useState('');
  const [prefix, setPrefix] = useState('');
  const [projectId, setProjectId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState({ prefix: '', projectId: '', taskId: '' });

  const load = async () => {
    try {
      const res = await api.adminPrefixRules();
      setRules(res.rules);
    } catch (e) {
      setError(errorText(e, 'No se pudieron cargar las reglas.'));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const add = async () => {
    setError('');
    try {
      await api.addAdminPrefixRule({ prefix, projectId, taskId: taskId || null });
      setPrefix('');
      setTaskId('');
      await load();
    } catch (e) {
      setError(errorText(e, 'No se pudo guardar la regla.'));
    }
  };
  const saveEdit = async (id: string) => {
    setError('');
    try {
      await api.updateAdminPrefixRule(id, { prefix: edit.prefix, projectId: edit.projectId, taskId: edit.taskId || null });
      setEditing(null);
      await load();
    } catch (e) {
      setError(errorText(e, 'No se pudo actualizar la regla.'));
    }
  };
  const remove = async (id: string) => {
    setError('');
    try {
      await api.deleteAdminPrefixRule(id);
      await load();
    } catch (e) {
      setError(errorText(e, 'No se pudo eliminar la regla.'));
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4" data-testid="admin-prefix-rules">
      <div>
        <h3 className="text-sm font-bold text-slate-900">Reglas por prefijo de cliente</h3>
        <p className="text-xs text-slate-500 mt-1">
          Si el título de un evento empieza por el prefijo, se sugiere ese proyecto. Ejemplo: “ATT -” → “ATT - GROWTH WEB”.
          Tu historial exacto y una coincidencia exacta del catálogo tienen prioridad sobre estas reglas.
        </p>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <input
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          placeholder="Prefijo, ej. ATT -"
          className={inputClass}
          aria-label="Prefijo"
        />
        <ProjectTaskSelects
          projects={projects}
          tasks={tasks}
          projectId={projectId}
          taskId={taskId}
          onProject={(id) => {
            setProjectId(id);
            setTaskId('');
          }}
          onTask={setTaskId}
        />
      </div>
      <button
        type="button"
        disabled={!prefix.trim() || !projectId}
        onClick={() => void add()}
        className="bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
      >
        Agregar regla
      </button>
      <ul className="divide-y divide-slate-100">
        {rules.length === 0 && <li className="text-xs text-slate-400 py-2">No hay reglas por prefijo todavía.</li>}
        {rules.map((rule) => (
          <li key={rule.id} className="py-2 text-xs" data-testid="admin-prefix-rule">
            {editing === rule.id ? (
              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input value={edit.prefix} onChange={(e) => setEdit({ ...edit, prefix: e.target.value })} className={inputClass} />
                  <ProjectTaskSelects
                    projects={projects}
                    tasks={tasks}
                    projectId={edit.projectId}
                    taskId={edit.taskId}
                    onProject={(id) => setEdit({ ...edit, projectId: id, taskId: '' })}
                    onTask={(id) => setEdit({ ...edit, taskId: id })}
                  />
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => void saveEdit(rule.id)} className="text-emerald-700 font-semibold cursor-pointer">
                    Guardar
                  </button>
                  <button type="button" onClick={() => setEditing(null)} className="text-slate-500 cursor-pointer">
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <p className="text-slate-800 break-words">
                  <span className="font-mono font-semibold">{rule.prefix}</span> → {rule.projectName}
                  {rule.taskName ? ' / ' + rule.taskName : ''}
                </p>
                <div className="flex gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(rule.id);
                      setEdit({ prefix: rule.prefix, projectId: rule.projectId, taskId: rule.taskId || '' });
                    }}
                    className="text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Editar
                  </button>
                  <button type="button" onClick={() => void remove(rule.id)} className="text-red-600 hover:text-red-700 cursor-pointer">
                    Eliminar
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
