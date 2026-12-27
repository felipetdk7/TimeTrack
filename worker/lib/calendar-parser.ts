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
  const dash = trimmed.match(/^(.+?)\s+-\s+(.+)$/);
  if (dash) {
    return {
      kind: 'dash',
      clientName: dash[1].trim(),
      taskName: dash[2].trim(),
    };
  }
  return null;
}

function norm(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9&]+/g, ' ')
    .trim();
}

function codeOf(name: string): string {
  const m = name.trim().match(/^([^\s\-–]+)\s*[-–]/);
  return m ? norm(m[1]) : '';
}

function containsPhrase(haystack: string, needle: string): boolean {
  if (!needle) return false;
  return (' ' + haystack + ' ').includes(' ' + needle + ' ');
}

/**
 * Resolve the project (and task when possible) for a Calendar event title.
 * Returns {} when there is no clear match, so the UI leaves the project blank.
 * Never picks a default/first project.
 */
export function matchEventToCatalog(
  title: string,
  projects: CatalogProject[],
  tasks: CatalogTask[],
  clients: CatalogClient[],
  rules: CalendarRule[] = []
): { projectId?: string; taskId?: string } {
  for (const rule of [...rules].sort((a, b) => b.priority - a.priority)) {
    if (rule.pattern && title.toLowerCase().includes(rule.pattern.toLowerCase())) {
      if (rule.projectId && rule.taskId) {
        return { projectId: rule.projectId, taskId: rule.taskId };
      }
    }
  }

  const parsed = parseCalendarTitle(title);
  if (!parsed) return {};

  const prefixRaw = parsed.kind === 'bracket' ? parsed.projectName : parsed.clientName;
  const taskName = norm(parsed.taskName);
  const prefix = norm(prefixRaw);
  if (!prefix) return {};

  // Multiple clients in one prefix (e.g. "IOA / RM") is ambiguous.
  const multi = /[\/,&+]|\by\b/.test(prefixRaw.toLowerCase()) && prefixRaw.includes('/');

  const taskIn = (projectId: string) =>
    tasks.find((t) => t.projectId === projectId && norm(t.name) === taskName);

  // 1. Exact project name (bracket form or "Project - Task").
  const exactProjects = projects.filter((p) => norm(p.name) === prefix);
  if (exactProjects.length === 1) {
    const task = taskIn(exactProjects[0].id);
    return { projectId: exactProjects[0].id, taskId: task?.id };
  }
  if (multi) return {};

  // 2. Candidate projects by client code/name or project prefix.
  const clientIds = new Set<string>();
  for (const c of clients) {
    const cn = norm(c.name);
    const code = codeOf(c.name);
    if (cn === prefix || (code && code === prefix)) {
      clientIds.add(c.id);
      continue;
    }
    // Longer names such as "Bespoke Modular" inside "BML - BESPOKE MODULAR LIVING".
    if (prefix.length >= 4 && !prefix.includes(' ') === false && containsPhrase(cn, prefix)) {
      clientIds.add(c.id);
    } else if (prefix.length >= 5 && !prefix.includes(' ') && containsPhrase(cn, prefix)) {
      clientIds.add(c.id);
    }
  }

  const candidates = new Map<string, CatalogProject>();
  for (const p of projects) {
    if (clientIds.has(p.clientId)) candidates.set(p.id, p);
    const pn = norm(p.name);
    const pcode = codeOf(p.name);
    if ((pcode && pcode === prefix) || pn === prefix) candidates.set(p.id, p);
    else if (prefix.length >= 5 && containsPhrase(pn, prefix)) candidates.set(p.id, p);
  }

  const list = [...candidates.values()];
  if (list.length === 0) return {};

  // Prefer a project that already has a task with the same name.
  const taskHits = list
    .map((p) => ({ p, t: taskIn(p.id) }))
    .filter((x) => x.t);
  if (taskHits.length === 1) {
    return { projectId: taskHits[0].p.id, taskId: taskHits[0].t!.id };
  }

  if (list.length === 1) return { projectId: list[0].id };
  return {};
}
