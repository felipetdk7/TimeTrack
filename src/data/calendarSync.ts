export function describeCalendarSync(
  lastSync: string | null,
  now: number = Date.now()
): { label: string; stale: boolean } {
  const time = lastSync ? new Date(lastSync).getTime() : NaN;
  if (!Number.isFinite(time)) {
    return { label: 'Última sincronización: nunca', stale: true };
  }
  const elapsed = Math.max(0, now - time);
  const minutes = Math.floor(elapsed / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  let relative = 'justo ahora';
  if (days >= 1) relative = 'hace ' + days + (days === 1 ? ' día' : ' días');
  else if (hours >= 1) relative = 'hace ' + hours + ' h';
  else if (minutes >= 1) relative = 'hace ' + minutes + ' min';
  return {
    label: 'Última sincronización: ' + relative,
    stale: elapsed > 24 * 60 * 60 * 1000,
  };
}

export function calendarEmptySummary(events: Array<{ status: string }>, registeredBeforeSync: number) {
  const discarded = events.filter((e) => e.status === 'discarded').length;
  const registered = registeredBeforeSync + events.filter((e) => e.status === 'confirmed').length;
  const pending = events.filter((e) => e.status === 'pending').length;
  return { total: discarded + registered + pending, discarded, registered, pending };
}
