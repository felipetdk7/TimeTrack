import { useEffect, useState, type FormEvent } from 'react';
import { Clock, Lock, Unlock, X } from 'lucide-react';
import { apiFetch } from './services/api';
import type { PeriodController } from './data/usePeriods';
import {
  dayLockStatus,
  formatDay,
  formatExpiry,
  formatRange,
  periodOverview,
  shiftDate,
  type UnlockRequest,
} from './data/periods';

function bogotaToday(now: number) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now));
}

function currentWeek(today: string) {
  const day = new Date(today + 'T00:00:00Z').getUTCDay();
  return shiftDate(today, -((day + 6) % 7));
}

function describePeriod(periods: PeriodController, lockDays: number) {
  const today = bogotaToday(periods.now);
  const overview = periodOverview(today, lockDays);
  const first = overview.firstOpenDate;
  const weekStart = currentWeek(today);
  const start = first && first > weekStart ? first : weekStart;
  const remaining = first ? lockDays - Math.round((Date.parse(today) - Date.parse(start)) / 86400000) : 0;
  const range = formatRange(start, today);
  const message =
    remaining === 0
      ? 'Hoy es el último día para registrar horas de ' + formatDay(start) +
        (start !== today ? '. El resto de ' + range + ' se cierra en los días siguientes' : '')
      : 'Te ' + (remaining === 1 ? 'queda 1 día' : 'quedan ' + remaining + ' días') +
        ' para registrar horas de ' + range;
  const earlierEnd = shiftDate(start, -1);
  return {
    today,
    overview,
    start,
    remaining,
    message,
    earlier: first && first <= earlierEnd ? { start: first, end: earlierEnd } : null,
  };
}

const statusLabels: Record<UnlockRequest['status'], string> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  rejected: 'Rechazada',
  expired: 'Vencida',
};

function effectiveStatus(r: UnlockRequest, now: number): UnlockRequest['status'] {
  if (r.status === 'approved' && r.expiresAt && Date.parse(r.expiresAt) <= now) return 'expired';
  return r.status;
}

function StatusBadge({ request, now }: { request: UnlockRequest; now: number }) {
  const status = effectiveStatus(request, now);
  const colors = {
    pending: 'bg-amber-50 text-amber-800 border-amber-200',
    approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    rejected: 'bg-rose-50 text-rose-700 border-rose-200',
    expired: 'bg-slate-100 text-slate-600 border-slate-200',
  };
  return (
    <span className={'inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ' + colors[status]}>
      {statusLabels[status]}
    </span>
  );
}

export function PeriodHeaderHint({
  periods,
  lockDays,
  isAdmin,
  onOpen,
}: {
  periods: PeriodController;
  lockDays: number;
  isAdmin: boolean;
  onOpen: () => void;
}) {
  const info = describePeriod(periods, lockDays);
  const pending = isAdmin ? periods.data?.pendingCount || 0 : 0;
  if (!lockDays && !pending) return null;
  return (
    <button
      type="button"
      data-testid="period-header-hint"
      onClick={onOpen}
      title={lockDays ? info.message + '. Bloqueado hasta el ' + formatDay(info.overview.lastLockedDate!) + ' inclusive.' : 'Solicitudes de apertura'}
      className="inline-flex items-center gap-1.5 border rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-slate-800 text-slate-100 border-slate-600 hover:bg-slate-700 cursor-pointer"
    >
      <Clock className="w-3 h-3" />
      {lockDays ? (
        <span>
          {info.remaining === 0
            ? 'Hoy se cierra ' + formatDay(info.start)
            : formatDay(info.start) + ' se cierra en ' + info.remaining + (info.remaining === 1 ? ' día' : ' días')}
        </span>
      ) : (
        <span>Solicitudes de apertura</span>
      )}
      {pending > 0 && (
        <span
          data-testid="unlock-pending-badge"
          aria-label={pending + ' solicitudes de apertura pendientes'}
          className="rounded-full bg-amber-400 text-slate-950 px-1.5 py-0.5 text-[10px] font-bold"
        >
          {pending}
        </span>
      )}
    </button>
  );
}

export function PeriodBanner({
  periods,
  lockDays,
  isAdmin,
  onRequest,
  onAdmin,
}: {
  periods: PeriodController;
  lockDays: number;
  isAdmin: boolean;
  onRequest: (date?: string) => void;
  onAdmin: () => void;
}) {
  const info = describePeriod(periods, lockDays);
  const { today, overview } = info;
  const requests = periods.data?.requests || [];
  const pending = isAdmin ? periods.data?.pendingCount || 0 : 0;
  const now = Date.now();

  const days: string[] = [];
  if (overview.firstOpenDate) {
    const firstDetail = shiftDate(today, -Math.min(lockDays, 13) - 3);
    for (let d = today; d >= firstDetail; d = shiftDate(d, -1)) days.push(d);
  }
  const weekStart = currentWeek(today);
  const lockedThisWeek: string[] = [];
  if (overview.lastLockedDate) {
    for (let d = weekStart; d <= today && d <= overview.lastLockedDate; d = shiftDate(d, 1)) {
      if (dayLockStatus(d, today, lockDays, false, periods.unlocks, now).locked) lockedThisWeek.push(d);
    }
  }

  if (!lockDays && requests.length === 0 && pending === 0) return null;

  return (
    <section
      data-testid="period-banner"
      aria-label="Cierre de períodos"
      className="tt-period"
    >
      <div className="tt-period-line">
        <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
        <p className="tt-period-msg">
          {lockDays ? info.message + '.' : 'El cierre automático de períodos está desactivado.'}
          {lockDays > 0 && info.earlier ? ' También siguen abiertos días anteriores: ' + formatRange(info.earlier.start, info.earlier.end) + '.' : ''}
        </p>
        <span className="tt-spacer" />
        <div className="tt-period-actions">
          {!isAdmin && (lockDays > 0 || requests.length > 0) && (
            <button
              type="button"
              onClick={() => onRequest()}
              className="rounded-lg bg-slate-900 hover:bg-slate-700 text-white px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {lockDays > 0 ? 'Pedir apertura al Admin' : 'Mis solicitudes'}
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={onAdmin}
              className="rounded-lg bg-slate-900 hover:bg-slate-700 text-white px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              Solicitudes de apertura{pending > 0 ? ' (' + pending + ')' : ''}
            </button>
          )}
        
        </div>
      </div>
      <details className="tt-period-details text-xs">
        <summary className="tt-period-more">Ver detalle</summary>
        <div className="tt-period-body space-y-1">
        <div className="space-y-1 min-w-0">
          <p className="font-semibold text-amber-950 flex items-start gap-2">
            <Clock className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{lockDays ? info.message + '.' : 'El cierre automático de períodos está desactivado.'}</span>
          </p>
          {lockDays > 0 && overview.lastLockedDate && (
            <>
              <p className="text-xs text-slate-700">
                {formatDay(info.start)} se puede registrar hasta el final de{' '}
                {formatDay(shiftDate(info.start, lockDays))} (hora de Bogotá). Cada día se cierra después de{' '}
                {lockDays} {lockDays === 1 ? 'día' : 'días'}.
              </p>
              {info.earlier && (
                <p className="text-xs text-slate-700">
                  También siguen abiertos días anteriores: {formatRange(info.earlier.start, info.earlier.end)}.
                  {' '}Hoy es el último día para registrar el {formatDay(info.earlier.start)}.
                </p>
              )}
              <p className="text-xs font-medium text-slate-700 flex items-start gap-1.5" data-testid="period-locked-days">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Días bloqueados: {formatDay(overview.lastLockedDate)} y anteriores.
                  {lockedThisWeek.length > 0 && (
                    <> En esta semana están bloqueados:{' '}
                      {lockedThisWeek.map(formatDay).join(', ')}.</>
                  )}
                </span>
              </p>
            </>
          )}
          {periods.unlocks.map((u) => (
            <p key={u.startDate + u.endDate + u.expiresAt} className="text-xs font-semibold text-emerald-800 flex items-start gap-1.5">
              <Unlock className="w-3.5 h-3.5 shrink-0" />
              <span>
                Apertura temporal para ti: {formatRange(u.startDate, u.endDate)}, hasta{' '}
                {formatExpiry(u.expiresAt)} (hora de Bogotá).
              </span>
            </p>
          ))}
          {isAdmin && lockDays > 0 && (
            <p className="text-xs text-slate-600">Como administrador puedes registrar y editar cualquier fecha.</p>
          )}
        </div>

      {!isAdmin && requests.length > 0 && (
        <div className="text-xs flex flex-wrap items-center gap-2" data-testid="latest-unlock-request">
          <span className="font-medium">Tu última solicitud: {formatRange(latestRequest(requests).startDate, latestRequest(requests).endDate)}</span>
          <StatusBadge request={latestRequest(requests)} now={now} />
          {latestRequest(requests).adminNote && <span>Nota del Admin: {latestRequest(requests).adminNote}</span>}
          <button type="button" onClick={() => onRequest()} className="underline cursor-pointer text-slate-700">
            Ver mis solicitudes
          </button>
        </div>
      )}
      {periods.error && <p role="alert" className="text-xs text-rose-700">{periods.error}</p>}


      {days.length > 0 && (
          <ul className="mt-2 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {days.map((date) => {
              const d = dayLockStatus(date, today, lockDays, false, periods.unlocks, now);
              return (
                <li key={date} className="rounded-md bg-white/80 border border-amber-100 px-2 py-1.5 flex justify-between gap-2">
                  <span className="font-medium">{formatDay(date)}</span>
                  <span className={d.status === 'locked' ? 'text-rose-700' : d.status === 'temporarily_open' ? 'text-emerald-700' : 'text-slate-600'}>
                    {d.status === 'locked'
                      ? 'Bloqueado'
                      : d.status === 'temporarily_open'
                        ? 'Abierto temporalmente'
                        : d.daysRemaining === 0
                          ? 'Se cierra hoy'
                          : 'Quedan ' + d.daysRemaining + (d.daysRemaining === 1 ? ' día' : ' días')}
                  </span>
                </li>
              );
            })}
          </ul>
      )}

        </div>
      </details>
    </section>
  );
}

function latestRequest(requests: UnlockRequest[]): UnlockRequest {
  return requests.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
}

export function UnlockRequestDialog({
  periods,
  lockDays,
  initialDate,
  onClose,
}: {
  periods: PeriodController;
  lockDays: number;
  initialDate?: string;
  onClose: () => void;
}) {
  const today = bogotaToday(Date.now());
  const lastLocked = periodOverview(today, lockDays).lastLockedDate;
  const [start, setStart] = useState(initialDate || lastLocked || today);
  const [end, setEnd] = useState(initialDate || lastLocked || today);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      await apiFetch('/api/unlock-requests', {
        method: 'POST',
        body: JSON.stringify({ startDate: start, endDate: end, reason }),
      });
      setReason('');
      setSuccess('Solicitud enviada al Admin. Puedes ver aquí su estado.');
      await periods.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo enviar la solicitud.');
    } finally {
      setBusy(false);
    }
  }

  const requests = periods.data?.requests || [];
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unlock-dialog-title"
        className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="unlock-dialog-title" className="text-lg font-bold text-slate-900">Pedir apertura al Admin</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="p-1 rounded text-slate-500 hover:bg-slate-100 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>
        {lockDays > 0 && lastLocked && (
          <form onSubmit={submit} className="space-y-3">
            <p className="text-xs text-slate-600">
              Indica un día bloqueado o un rango. La solicitud se guarda en TimeTrack; el Admin puede abrir esas fechas solo para ti durante un tiempo limitado.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs font-semibold text-slate-700">
                Desde
                <input
                  type="date"
                  required
                  autoFocus
                  max={lastLocked}
                  value={start}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (end === start || end < value) setEnd(value);
                    setStart(value);
                  }}
                  className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Hasta
                <input
                  type="date"
                  required
                  min={start}
                  max={today}
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                  className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-2 text-sm"
                />
              </label>
            </div>
            <label className="block text-xs font-semibold text-slate-700">
              Motivo (opcional)
              <textarea
                value={reason}
                maxLength={1000}
                rows={3}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-2 text-sm font-normal"
              />
            </label>
            {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
            {success && <p role="status" className="text-xs text-emerald-700">{success}</p>}
            <div className="flex justify-end">
              <button type="submit" disabled={busy} className="rounded-lg bg-slate-900 hover:bg-slate-700 disabled:opacity-50 text-white px-3 py-2 text-xs font-semibold cursor-pointer">
                {busy ? 'Enviando...' : 'Enviar solicitud'}
              </button>
            </div>
          </form>
        )}
        <div className="border-t border-slate-200 pt-3">
          <h3 className="text-sm font-bold text-slate-900 mb-2">Mis solicitudes</h3>
          {requests.length === 0 ? (
            <p className="text-xs text-slate-500">Todavía no has enviado solicitudes.</p>
          ) : (
            <ul className="space-y-2" data-testid="my-unlock-requests">
              {requests.map((r) => (
                <li key={r.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="font-semibold text-slate-800">{formatRange(r.startDate, r.endDate)}</span>
                    <StatusBadge request={r} now={Date.now()} />
                  </div>
                  {r.reason && <p className="text-slate-600 whitespace-pre-wrap break-words">Motivo: {r.reason}</p>}
                  {effectiveStatus(r, Date.now()) === 'approved' && r.expiresAt && (
                    <p className="text-emerald-700">Abierta hasta {formatExpiry(r.expiresAt)} (hora de Bogotá).</p>
                  )}
                  {effectiveStatus(r, Date.now()) === 'expired' && r.expiresAt && (
                    <p className="text-slate-500">Venció el {formatExpiry(r.expiresAt)} (hora de Bogotá).</p>
                  )}
                  {r.adminNote && <p className="text-slate-600 whitespace-pre-wrap break-words">Nota del Admin: {r.adminNote}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function AdminUnlockItem({ request, reload }: { request: UnlockRequest; reload: () => Promise<void> }) {
  const [hours, setHours] = useState('48');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function decide(action: 'approve' | 'reject') {
    setError('');
    const value = Number(hours);
    if (action === 'approve' && (!Number.isInteger(value) || value < 1 || value > 720)) {
      setError('Indica una duración entre 1 y 720 horas.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/admin/unlock-requests/' + encodeURIComponent(request.id) + '/decision', {
        method: 'POST',
        body: JSON.stringify({
          action,
          note,
          ...(action === 'approve' ? { expiresInHours: value } : {}),
        }),
      });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la decisión.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="border border-slate-200 rounded-lg p-3 text-xs space-y-2" data-testid="admin-unlock-request">
      <div className="flex flex-wrap justify-between gap-2">
        <div>
          <p className="font-bold text-slate-900">{request.userName}</p>
          <p className="text-slate-500">{request.userEmail}</p>
        </div>
        <StatusBadge request={request} now={Date.now()} />
      </div>
      <p className="font-semibold text-slate-800">{formatRange(request.startDate, request.endDate)}</p>
      <p className="text-slate-600 whitespace-pre-wrap break-words">
        {request.reason ? 'Motivo: ' + request.reason : 'Sin motivo indicado'}
      </p>
      {request.status === 'pending' ? (
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap gap-2">
            <label className="font-semibold text-slate-700">
              Abrir durante (horas)
              <input
                type="number"
                min={1}
                max={720}
                step={1}
                value={hours}
                onChange={(e) => setHours(e.target.value)}
                className="mt-1 block w-28 border border-slate-300 rounded-lg px-2 py-1.5 text-sm font-normal"
              />
            </label>
            <label className="flex-1 min-w-40 font-semibold text-slate-700">
              Nota para el usuario (opcional)
              <input
                type="text"
                maxLength={1000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="mt-1 block w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm font-normal"
              />
            </label>
          </div>
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void decide('approve')} className="rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-3 py-1.5 font-semibold cursor-pointer">
              Aprobar
            </button>
            <button type="button" disabled={busy} onClick={() => void decide('reject')} className="rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 px-3 py-1.5 font-semibold cursor-pointer">
              Rechazar
            </button>
          </div>
        </div>
      ) : (
        <div className="text-slate-600 space-y-1">
          {request.expiresAt && <p>Vencimiento: {formatExpiry(request.expiresAt)} (hora de Bogotá).</p>}
          {request.decidedBy && <p>Resuelta por {request.decidedBy}.</p>}
          {request.adminNote && <p className="whitespace-pre-wrap break-words">Nota: {request.adminNote}</p>}
        </div>
      )}
    </li>
  );
}

export function AdminUnlockPanel({ periods }: { periods: PeriodController }) {
  const requests = periods.data?.adminRequests || [];
  const pending = requests.filter((r) => r.status === 'pending');
  const resolved = requests.filter((r) => r.status !== 'pending');
  return (
    <section data-testid="admin-unlock-panel" className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          Solicitudes de apertura
          {pending.length > 0 && (
            <span className="rounded-full bg-amber-400 text-slate-950 px-2 py-0.5 text-xs">{pending.length}</span>
          )}
        </h2>
        <button type="button" onClick={() => void periods.reload()} className="text-xs underline text-slate-600 cursor-pointer">
          Actualizar
        </button>
      </div>
      <p className="text-xs text-slate-500">
        Aprobar abre únicamente las fechas solicitadas y solo para ese usuario. El plazo empieza al aprobar y no cambia el cierre general.
      </p>
      {periods.error && <p role="alert" className="text-xs text-rose-700">{periods.error}</p>}
      {pending.length === 0 ? (
        <p className="text-xs text-slate-500">No hay solicitudes pendientes.</p>
      ) : (
        <ul className="space-y-2">
          {pending.map((r) => <AdminUnlockItem key={r.id} request={r} reload={periods.reload} />)}
        </ul>
      )}
      {resolved.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer font-semibold text-slate-700">Solicitudes resueltas ({resolved.length})</summary>
          <ul className="space-y-2 mt-2">
            {resolved.slice(0, 30).map((r) => <AdminUnlockItem key={r.id} request={r} reload={periods.reload} />)}
          </ul>
        </details>
      )}
    </section>
  );
}
