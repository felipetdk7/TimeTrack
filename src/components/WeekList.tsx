import { useState } from 'react';
import { CalendarPlus, Check, Clock, Edit3, EyeOff, Lock, Plus, Trash2 } from 'lucide-react';
import type { CalendarEvent, Project, Task, TimeEntry } from '../data/store';
import {
  entrySubtitle,
  eventSubtitle,
  formatDurationShort,
  formatHoursEs,
  type CalendarPicksMap,
  type WeekDayGroup,
} from '../data/weekList';
import { ProjectSearchPicker } from './ProjectSearchPicker';

function formatDayHeading(date: string): string {
  const s = new Date(date + 'T12:00:00-05:00').toLocaleDateString('es-CO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'America/Bogota',
  });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function WeekList({
  days,
  projects,
  tasks,
  picks,
  isAdmin,
  batchBusy,
  showDiscarded,
  onToggleDiscarded,
  onPickChange,
  onConfirmEvent,
  onDiscardEvent,
  onRestoreEvent,
  onDecideLegacy,
  onCreateTaskFromEvent,
  onConfirmDay,
  onAddHoursForDate,
  onEditEntry,
  onDeleteEntry,
  onViewOverlapEntry,
  onChangeOverlapTime,
}: {
  days: WeekDayGroup[];
  projects: Project[];
  tasks: Task[];
  picks: CalendarPicksMap;
  isAdmin: boolean;
  batchBusy: boolean;
  showDiscarded: boolean;
  onToggleDiscarded: () => void;
  onPickChange: (eventId: string, next: { projectId: string; taskId: string }) => void;
  onConfirmEvent: (evt: CalendarEvent, projectId: string, taskId: string) => Promise<void>;
  onDiscardEvent: (evt: CalendarEvent) => Promise<void>;
  onRestoreEvent: (evt: CalendarEvent) => Promise<void>;
  onDecideLegacy: (evt: CalendarEvent, action: 'link' | 'register') => Promise<void>;
  onCreateTaskFromEvent: (evt: CalendarEvent) => Promise<void>;
  onConfirmDay: (day: WeekDayGroup) => Promise<void>;
  onAddHoursForDate: (date: string) => void;
  onEditEntry: (entry: TimeEntry) => void;
  onDeleteEntry: (entry: TimeEntry) => void;
  onViewOverlapEntry: (entryId: string) => void;
  onChangeOverlapTime: (evt: CalendarEvent, projectId: string, taskId: string) => void;
}) {
  const [editingPickerFor, setEditingPickerFor] = useState<Record<string, boolean>>({});

  const projectName = (id?: string) => projects.find((p) => p.id === id)?.name || '';
  const taskName = (id?: string) => tasks.find((t) => t.id === id)?.name || '';

  const totalDiscarded = days.reduce((n, d) => n + d.discardedEvents.length, 0);
  const visibleDays = days.filter(
    (d) =>
      d.items.length > 0 ||
      (showDiscarded && d.discardedEvents.length > 0) ||
      d.isToday ||
      Boolean(d.holidayLabel) ||
      (!d.weekend && !d.locked)
  );

  if (visibleDays.every((d) => d.items.length === 0 && (!showDiscarded || d.discardedEvents.length === 0))) {
    return (
      <div className="tt-wk-empty" data-testid="week-empty">
        <p className="font-semibold text-text">No hay eventos ni registros esta semana.</p>
        <p className="text-xs text-text-muted mt-1">
          Agrega horas manualmente o inicia el temporizador desde el encabezado.
        </p>
        <button
          type="button"
          onClick={() => onAddHoursForDate(days.find((d) => d.isToday)?.date || days[0]?.date || '')}
          className="tt-btn tt-btn-secondary mt-3"
        >
          <Plus className="w-3.5 h-3.5" />
          Agregar horas
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="week-list">
      {visibleDays.map((day) => {
        const regHoursText =
          day.registeredMinutes > 0
            ? formatDurationShort(day.registeredMinutes) + ' registradas'
            : 'Sin horas registradas';
        const hasVisibleRows = day.items.length > 0 || (showDiscarded && day.discardedEvents.length > 0);
        const dayCanConfirm = !day.locked && day.batchReadyEvents.length > 0;

        return (
          <section
            key={day.date}
            className={'tt-wk-day' + (day.locked ? ' tt-wk-day-locked' : '')}
            data-testid="week-day"
            data-date={day.date}
          >
            <div className={'tt-wk-dh' + (day.isToday ? ' tt-wk-dh-today' : '')}>
              <h2>
                {formatDayHeading(day.date)}
                {day.isToday && <span className="tt-wk-today-pill">Hoy</span>}
              </h2>
              {day.holidayLabel ? (
                <span className="tt-wk-dh-meta">Festivo · {day.holidayLabel}</span>
              ) : (
                <span className="tt-wk-dh-meta num">
                  {regHoursText}
                  {day.pendingCount > 0 ? ' · ' + day.pendingCount + ' por revisar' : ''}
                </span>
              )}
              <span className="tt-spacer" />
              {day.locked ? (
                <span className="tt-wk-lock" data-testid="day-locked-badge">
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  Cerrado
                </span>
              ) : (
                <div className="tt-wk-dh-acts">
                  {!hasVisibleRows && !day.holidayLabel && (
                    <button
                      type="button"
                      onClick={() => onAddHoursForDate(day.date)}
                      className="tt-btn tt-btn-ghost tt-btn-sm"
                    >
                      + Agregar horas
                    </button>
                  )}
                  {(day.pendingCount > 0 || day.batchReadyEvents.length > 0) && (
                    <button
                      type="button"
                      data-testid="confirm-day"
                      disabled={batchBusy || !dayCanConfirm}
                      onClick={() => void onConfirmDay(day)}
                      className="tt-btn tt-btn-secondary tt-btn-sm"
                    >
                      Confirmar día <span className="tt-count num">{day.batchReadyEvents.length}</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {day.items.map((item) => {
              if (item.kind === 'entry') {
                const entry = item.entry;
                const pName = projectName(entry.projectId) || 'Proyecto';
                const tName = taskName(entry.taskId) || 'General';
                const canModify = !day.locked || isAdmin;
                return (
                  <div
                    key={item.id}
                    className={'tt-wk-row tt-wk-row-reg' + (day.locked ? ' tt-wk-row-locked' : '')}
                    data-testid="week-entry"
                    data-status="Registrado"
                  >
                    <div className="tt-wk-st">
                      <span className="tt-badge tt-badge-registrado" data-status-badge="registrado">
                        <Check className="tt-badge-icon" aria-hidden="true" />
                        <span>Registrado</span>
                      </span>
                    </div>
                    <div className="tt-wk-time num">
                      <b>{entry.startTime}–{entry.endTime}</b> · {formatDurationShort(entry.durationMinutes)}
                    </div>
                    <div className="tt-wk-title">
                      <div className="tt-wk-title-line">
                        <h5>{entry.note || tName}</h5>
                      </div>
                      <small>{entrySubtitle(entry)}</small>
                    </div>
                    <div className="tt-wk-proj">
                      <span>{pName} / {tName}</span>
                    </div>
                    <div className="tt-wk-acts">
                      {canModify && (
                        <details className="tt-menu">
                          <summary className="tt-btn tt-btn-ghost tt-btn-sm" aria-label={'Más acciones para ' + (entry.note || tName)}>
                            ⋯
                          </summary>
                          <div className="tt-menu-pop" role="menu">
                            <button type="button" role="menuitem" onClick={() => onEditEntry(entry)}>
                              <Edit3 className="w-3.5 h-3.5" />
                              Editar
                            </button>
                            <button type="button" role="menuitem" onClick={() => onDeleteEntry(entry)}>
                              <Trash2 className="w-3.5 h-3.5" />
                              Eliminar
                            </button>
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                );
              }

              const evt = item.event;
              const pick = picks[evt.id];
              const pickedProjectId = pick?.projectId ?? evt.matchedProjectId ?? '';
              const pickedTaskId = pick?.taskId ?? (pickedProjectId === evt.matchedProjectId ? evt.matchedTaskId ?? '' : '');
              const projectTasks = tasks.filter((t) => t.projectId === pickedProjectId);
              const isConfirmed = evt.status === 'confirmed';
              const isRowLocked = day.locked || evt.status === 'locked';
              const isPossible = evt.status === 'possible' && Boolean(evt.possiblePrevious);
              const hasOverlap = !isConfirmed && Boolean(evt.overlap);
              const isLowConf = !isConfirmed && !isPossible && !hasOverlap && !isRowLocked && Boolean(pickedProjectId) && !pick?.projectId && evt.confidence === 'low';
              const showPickers = !isConfirmed && !isRowLocked && !isPossible && (!pickedProjectId || Boolean(editingPickerFor[evt.id]));
              const subtitle = eventSubtitle(evt, Boolean(pickedProjectId));
              const displayProj = isConfirmed
                ? evt.registered?.project || projectName(item.linkedEntry?.projectId) || projectName(pickedProjectId)
                : projectName(pickedProjectId);
              const displayTask = isConfirmed
                ? evt.registered?.task || taskName(item.linkedEntry?.taskId) || 'General'
                : taskName(pickedTaskId) || 'General';
              const canModifyEntry = Boolean(item.linkedEntry) && (!day.locked || isAdmin);

              return (
                <div
                  key={item.id}
                  id={'week-evt-' + evt.id}
                  className={
                    'tt-wk-row ' +
                    (isConfirmed ? 'tt-wk-row-reg' : 'tt-wk-row-rev') +
                    (isRowLocked ? ' tt-wk-row-locked' : '')
                  }
                  data-testid="calendar-event"
                  data-status={isConfirmed ? 'Registrado' : 'Por revisar'}
                >
                  <div className="tt-wk-st">
                    {isConfirmed ? (
                      <span className="tt-badge tt-badge-registrado" data-status-badge="registrado">
                        <Check className="tt-badge-icon" aria-hidden="true" />
                        <span>Registrado</span>
                      </span>
                    ) : (
                      <span className="tt-badge tt-badge-pendiente" data-status-badge="pendiente">
                        <Clock className="tt-badge-icon" aria-hidden="true" />
                        <span>Por revisar</span>
                      </span>
                    )}
                  </div>

                  <div className="tt-wk-time num">
                    <b>{evt.startTime}–{evt.endTime}</b> · {formatDurationShort(item.durationMinutes)}
                  </div>

                  <div className="tt-wk-title">
                    <div className="tt-wk-title-line">
                      <h5>{evt.title}</h5>
                      {isLowConf && (
                        <span className="tt-wk-review-chip">Revisa la sugerencia</span>
                      )}
                    </div>
                    {subtitle && <small>{subtitle}</small>}
                  </div>

                  <div className="tt-wk-proj">
                    {showPickers ? (
                      <div className="tt-wk-pickers">
                        <ProjectSearchPicker
                          projects={projects}
                          value={pickedProjectId}
                          onChange={(projectId) =>
                            onPickChange(evt.id, { projectId, taskId: '' })
                          }
                          placeholder="Elige proyecto…"
                          className="tt-wk-proj-picker"
                        />
                        <select
                          aria-label={'Tarea para ' + evt.title}
                          value={pickedTaskId}
                          disabled={!pickedProjectId}
                          onChange={(e) =>
                            onPickChange(evt.id, { projectId: pickedProjectId, taskId: e.target.value })
                          }
                          className="tt-wk-task-select"
                        >
                          <option value="">{pickedProjectId ? 'General' : 'Elige proyecto'}</option>
                          {projectTasks.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : displayProj ? (
                      <span>{displayProj} / {displayTask}</span>
                    ) : null}
                  </div>

                  <div className="tt-wk-acts">
                    {!isConfirmed && !isRowLocked && !isPossible && !hasOverlap && (
                      <button
                        type="button"
                        disabled={!pickedProjectId}
                        title={!pickedProjectId ? 'Elige un proyecto para confirmar' : undefined}
                        onClick={() => void onConfirmEvent(evt, pickedProjectId, pickedTaskId)}
                        className="tt-btn tt-btn-secondary tt-btn-sm"
                      >
                        Confirmar
                      </button>
                    )}

                    {isConfirmed && canModifyEntry && item.linkedEntry && (
                      <details className="tt-menu">
                        <summary className="tt-btn tt-btn-ghost tt-btn-sm" aria-label={'Más acciones para ' + evt.title}>
                          ⋯
                        </summary>
                        <div className="tt-menu-pop" role="menu">
                          <button type="button" role="menuitem" onClick={() => onEditEntry(item.linkedEntry!)}>
                            <Edit3 className="w-3.5 h-3.5" />
                            Editar
                          </button>
                          <button type="button" role="menuitem" onClick={() => onDeleteEntry(item.linkedEntry!)}>
                            <Trash2 className="w-3.5 h-3.5" />
                            Eliminar
                          </button>
                        </div>
                      </details>
                    )}

                    {!isConfirmed && !isRowLocked && (
                      <details className="tt-menu">
                        <summary className="tt-btn tt-btn-ghost tt-btn-sm" aria-label={'Más acciones para ' + evt.title}>
                          ⋯
                        </summary>
                        <div className="tt-menu-pop" role="menu">
                          {!isPossible && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() =>
                                setEditingPickerFor((prev) => ({ ...prev, [evt.id]: !prev[evt.id] }))
                              }
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              {showPickers ? 'Ocultar selector' : 'Cambiar proyecto'}
                            </button>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            disabled={!pickedProjectId}
                            onClick={() => void onCreateTaskFromEvent(evt)}
                          >
                            <CalendarPlus className="w-3.5 h-3.5" />
                            Crear tarea
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => void onDiscardEvent(evt)}
                          >
                            <EyeOff className="w-3.5 h-3.5" />
                            Descartar
                          </button>
                        </div>
                      </details>
                    )}
                  </div>

                  {isPossible && evt.possiblePrevious && !isRowLocked && (
                    <div className="tt-wk-note tt-wk-note-pos" data-testid="possible-previous">
                      <span>
                        <b>¿Ya lo registraste?</b> Hay {formatHoursEs(evt.possiblePrevious.hours)} h en{' '}
                        <b>{evt.possiblePrevious.project}</b>
                        {evt.possiblePrevious.task ? ' / ' + evt.possiblePrevious.task : ''} de{' '}
                        {evt.possiblePrevious.startTime} a {evt.possiblePrevious.endTime}.
                      </span>
                      <div className="tt-wk-note-acts">
                        <button
                          type="button"
                          onClick={() => void onDecideLegacy(evt, 'link')}
                          className="tt-btn tt-btn-secondary tt-btn-sm"
                        >
                          Sí, ya está
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDecideLegacy(evt, 'register')}
                          className="tt-btn tt-btn-secondary tt-btn-sm"
                        >
                          No, registrar
                        </button>
                      </div>
                    </div>
                  )}

                  {hasOverlap && evt.overlap && !isRowLocked && (
                    <div className="tt-wk-note tt-wk-note-warn" data-testid="overlap-detail">
                      <span>
                        <b>Se cruza con</b> {evt.overlap.project}
                        {evt.overlap.task ? ' / ' + evt.overlap.task : ''}, {evt.overlap.startTime}–{evt.overlap.endTime}. ¿Fue dentro de ese bloque?
                      </span>
                      <div className="tt-wk-note-acts">
                        <button
                          type="button"
                          onClick={() => onViewOverlapEntry(evt.overlap!.entryId)}
                          className="tt-btn tt-btn-secondary tt-btn-sm"
                        >
                          Ver entrada
                        </button>
                        <button
                          type="button"
                          onClick={() => onChangeOverlapTime(evt, pickedProjectId, pickedTaskId)}
                          className="tt-btn tt-btn-secondary tt-btn-sm"
                        >
                          Cambiar hora
                        </button>
                      </div>
                    </div>
                  )}

                  {!isConfirmed && isRowLocked && (
                    <div className="tt-wk-note tt-wk-note-lock" data-testid="locked-event-note">
                      <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>No se registró y el día ya está cerrado. Pide la apertura para registrarlo.</span>
                    </div>
                  )}
                </div>
              );
            })}

            {showDiscarded &&
              day.discardedEvents.map((evt) => (
                <div
                  key={'disc:' + evt.id}
                  className="tt-wk-row tt-wk-row-disc"
                  data-testid="calendar-event"
                  data-status="Descartado"
                >
                  <div className="tt-wk-st">
                    <span className="tt-badge tt-badge-descartado" data-status-badge="descartado">
                      <EyeOff className="tt-badge-icon" aria-hidden="true" />
                      <span className="line-through">Descartado</span>
                    </span>
                  </div>
                  <div className="tt-wk-time num">
                    <b>{evt.startTime}–{evt.endTime}</b> · {formatDurationShort(evt.durationMinutes ?? 0)}
                  </div>
                  <div className="tt-wk-title">
                    <h5 className="line-through text-text-muted">{evt.title}</h5>
                  </div>
                  <div className="tt-wk-proj" />
                  <div className="tt-wk-acts">
                    <button
                      type="button"
                      onClick={() => void onRestoreEvent(evt)}
                      className="tt-btn tt-btn-secondary tt-btn-sm"
                    >
                      Recuperar
                    </button>
                  </div>
                </div>
              ))}
          </section>
        );
      })}

      {totalDiscarded > 0 && (
        <div className="tt-wk-disc-foot" data-testid="week-discarded-footer">
          <span>
            {totalDiscarded} {totalDiscarded === 1 ? 'evento descartado' : 'eventos descartados'} esta semana ·{' '}
          </span>
          <button
            type="button"
            onClick={onToggleDiscarded}
            className="font-semibold underline text-text cursor-pointer"
          >
            {showDiscarded ? 'Ocultar descartados' : 'Mostrar descartados'}
          </button>
        </div>
      )}
    </div>
  );
}
