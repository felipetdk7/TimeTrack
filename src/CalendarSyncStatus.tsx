import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { describeCalendarSync } from './data/calendarSync';

export function CalendarSyncStatus({
  lastSync,
  isSyncing,
  onSync,
  variant,
}: {
  lastSync: string | null;
  isSyncing: boolean;
  onSync: () => void;
  variant: 'header' | 'banner';
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const status = describeCalendarSync(lastSync, now);
  const title = lastSync
    ? new Date(lastSync).toLocaleString('es-CO', { timeZone: 'America/Bogota' }) + ' (América/Bogotá)'
    : 'Todavía no has sincronizado Google Calendar';

  const base =
    variant === 'header'
      ? status.stale
        ? 'bg-amber-400 text-slate-950 border-amber-300'
        : 'bg-slate-800 text-slate-100 border-slate-600'
      : status.stale
        ? 'bg-amber-50 text-amber-900 border-amber-300 mt-2'
        : 'bg-slate-50 text-slate-700 border-slate-200 mt-2';

  return (
    <div
      data-testid={'calendar-sync-' + variant}
      className={'inline-flex flex-wrap items-center gap-2 border rounded-lg px-2.5 py-1.5 text-xs font-semibold ' + base}
      role={status.stale ? 'status' : undefined}
      title={title}
    >
      <span>{status.label}</span>
      {status.stale && (
        <>
          <span className="font-normal">
            {lastSync ? 'Conviene sincronizar.' : ''}
          </span>
          <button
            type="button"
            onClick={onSync}
            disabled={isSyncing}
            className="inline-flex items-center gap-1 rounded bg-slate-900 hover:bg-slate-700 text-white px-2 py-1 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={'w-3 h-3 ' + (isSyncing ? 'animate-spin' : '')} />
            {isSyncing ? 'Sincronizando...' : 'Sincronizar ahora'}
          </button>
        </>
      )}
    </div>
  );
}
