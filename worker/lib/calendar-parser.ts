export type CatalogClient = { id: string; name: string };
export type CatalogProject = {
  id: string;
  name: string;
  clientId: string;
  clientName?: string;
};
export type CatalogTask = { id: string; name: string; projectId: string };
export type CalendarRule = {
  pattern: string;
  projectId: string | null;
  taskId: string | null;
  priority: number;
};

export type ParsedCalendarTitle =
  | { kind: 'bracket'; projectName: string; taskName: string }
  | { kind: 'dash'; clientName: string; taskName: string };

const SKIP_TITLE_PATTERNS = [
  /^\[?\s*lunch\s*\]?$/i,
  /^almuerzo$/i,
  /\bout of (the )?office\b/i,
  /^ooo\b/i,
  /^fuera de (la )?oficina$/i,
  /\bfestivos?\b/i,
  /\bholiday\b/i,
];

export function shouldSkipCalendarTitle(title: string): boolean {
  const t = title.trim();
  return SKIP_TITLE_PATTERNS.some((re) => re.test(t));
}

export function parseCalendarTitle(title: string): ParsedCalendarTitle | null {
  const trimmed = title.trim();
  const bracket = trimmed.match(/^\[([^\]]+)\]\s*(.+)$/);
  if (bracket) {
    return {
      kind: 'bracket',
      projectName: bracket[1].trim(),
      taskName: bracket[2].trim(),
    };
  }
  const dash = trimmed.match(/^([^-]+)\s*-\s*(.+)$/);
  if (dash) {
    return {
      kind: 'dash',
      clientName: dash[1].trim(),
      taskName: dash[2].trim(),
    };
  }
  return null;
}

export function matchEventToCatalog(
  title: string,
  projects: CatalogProject[],
  tasks: CatalogTask[],
  clients: CatalogClient[],
  rules: CalendarRule[] = []
): { projectId?: string; taskId?: string } {
  for (const rule of rules.sort((a, b) => b.priority - a.priority)) {
    if (rule.pattern && title.toLowerCase().includes(rule.pattern.toLowerCase())) {
      if (rule.projectId && rule.taskId) {
        return { projectId: rule.projectId, taskId: rule.taskId };
      }
    }
  }

  const parsed = parseCalendarTitle(title);
  if (!parsed) return {};

  if (parsed.kind === 'bracket') {
    const projName = parsed.projectName.toLowerCase();
    const taskName = parsed.taskName.toLowerCase();
    const proj = projects.find((p) => p.name.toLowerCase() === projName);
    if (!proj) return {};
    const task = tasks.find(
      (t) =>
        t.projectId === proj.id && t.name.toLowerCase() === taskName
    );
    return { projectId: proj.id, taskId: task?.id };
  }

  const clientName = parsed.clientName.toLowerCase();
  const taskName = parsed.taskName.toLowerCase();
  const client = clients.find((c) => c.name.toLowerCase() === clientName);
  if (!client) return {};
  const clientProjects = projects.filter((p) => p.clientId === client.id);
  for (const proj of clientProjects) {
    const task = tasks.find(
      (t) =>
        t.projectId === proj.id && t.name.toLowerCase() === taskName
    );
    if (task) return { projectId: proj.id, taskId: task.id };
  }
  if (clientProjects.length === 1) {
    const task = tasks.find(
      (t) =>
        t.projectId === clientProjects[0].id &&
        t.name.toLowerCase() === taskName
    );
    if (task) return { projectId: clientProjects[0].id, taskId: task.id };
  }
  return {};
}