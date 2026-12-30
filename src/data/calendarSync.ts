export function describeCalendarSync(
  lastSync: string | null,
  now: number = Date.now()
): { label: string; stale: boolean } {
  const time = lastSync ? new Date(lastSync).getTime() : NaN;
  if (!Number.isFinite(time)) {
    return { label: 'Calendario sin sincronizar', stale: true };
  }
  const elapsed = Math.max(0, now - time);
  const minutes = Math.floor(elapsed / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  let relative = 'justo ahora';
  if (days >= 1) relative = 'hace ' + days + (days === 1 ? ' día' : ' días');
  else if (hours >= 1) relative = 'hace ' + hours + ' h';
  else if (minutes >= 1) relative = 'hace ' + minutes + ' min';
  const stale = elapsed > 24 * 60 * 60 * 1000;
  return {
    label: (stale ? 'Calendario · ' : 'Calendario al día · ') + relative,
    stale,
  };
}

export function calendarEmptySummary(events: Array<{ status: string }>, registeredBeforeSync: number) {
  const discarded = events.filter((e) => e.status === 'discarded').length;
  // Registered events are now listed with status "registered" (or "confirmed" in the UI).
  const registeredInList = events.filter((e) => e.status === 'confirmed' || e.status === 'registered').length;
  const registered = Math.max(registeredBeforeSync, registeredInList);
  const pending = events.filter((e) => e.status === 'pending' || e.status === 'unmatched' || e.status === 'locked').length;
  return { total: discarded + registered + pending, discarded, registered, pending };
}
