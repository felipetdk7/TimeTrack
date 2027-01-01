export type NavTab = 'week' | 'tasks' | 'settings' | 'reports';
export type WeekViewMode = 'list' | 'timesheet';
export type SettingsSection = 'rules' | 'projects' | 'agents' | 'theme' | 'team';

export type ResolvedNav = {
  tab: NavTab;
  weekView?: WeekViewMode;
  settingsSection?: SettingsSection;
};

/**
 * Resolves current and legacy tab/route names into the new 4-tab structure
 * so old links, bookmarks, or handlers never hit a dead end.
 */
export function resolveNavigation(raw: string | null | undefined, isAdmin: boolean): ResolvedNav {
  const key = (raw || '').trim().toLowerCase().replace(/^#/, '');
  switch (key) {
    case 'week':
    case 'mi-semana':
    case 'calendar':
    case 'calendario':
    case 'entries':
    case 'historial':
      return { tab: 'week', weekView: 'list' };
    case 'timesheet':
    case 'hoja':
    case 'hoja-de-horas':
      return { tab: 'week', weekView: 'timesheet' };
    case 'tasks':
    case 'tareas':
      return { tab: 'tasks' };
    case 'projects':
    case 'proyectos':
      return { tab: 'settings', settingsSection: 'projects' };
    case 'agents':
    case 'agentes':
    case 'mcp':
      return { tab: 'settings', settingsSection: 'agents' };
    case 'rules':
    case 'reglas':
      return { tab: 'settings', settingsSection: 'rules' };
    case 'settings':
    case 'configuracion':
      return { tab: 'settings' };
    case 'reports':
    case 'reportes':
      return isAdmin ? { tab: 'reports' } : { tab: 'week', weekView: 'list' };
    default:
      return { tab: 'week', weekView: 'list' };
  }
}

export function readInitialNavigation(search: string, hash: string, isAdmin: boolean): ResolvedNav | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('tab') || params.get('view') || hash.replace(/^#\/?/, '');
    if (!raw) return null;
    return resolveNavigation(raw, isAdmin);
  } catch {
    return null;
  }
}
