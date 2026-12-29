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

export type MatchSource = 'history' | 'exact' | 'suggested';

export type LearnedRule = {
  patternType: 'exact_title' | 'prefix';
  patternKey: string;
  projectId: string;
  taskId: string | null;
};

export type MatchConfidence = 'high' | 'medium' | 'low';

export type CatalogMatch = {
  projectId?: string;
  taskId?: string;
  matchSource?: MatchSource;
  confidence?: MatchConfidence;
};

export function normalizeCalendarText(value: string): string {
  return norm(value);
}

const GENERIC_PREFIXES = new Set([
  'todos los clientes',
  'todos',
  'todas',
  'general',
  'varios',
  'equipo',
  'tif',
  'interno',
  'reunion',
  'meeting',
  'clientes',
]);

export function calendarPrefixKey(title: string): string | null {
  const parsed = parseCalendarTitle(title);
  if (!parsed || parsed.kind !== 'dash') return null;
  const key = norm(parsed.clientName);
  if (!key || key.length < 2) return null;
  if (GENERIC_PREFIXES.has(key)) return null;
  if (key.split(' ').every((part) => part.length < 2)) return null;
  return key;
}

export function calendarExactTitleKey(title: string): string {
  return norm(title);
}

const AREA_RULES: Array<{ keys: string[]; targets: string[] }> = [
  {
    keys: ['web', 'publicar', 'sitio', 'landing', 'merchant', 'cotizaciones', 'fix', 'bug', 'deploy', 'dev', 'plugin', 'wordpress', 'webflow', 'shopify'],
    targets: ['growth web', 'web'],
  },
  {
    keys: ['seo', 'aeo', 'analytics', 'search console', 'gsc'],
    targets: ['digital growth', 'growth digital', 'seo', 'web'],
  },
  {
    keys: ['design', 'diseno', 'banner', 'ppt', 'visual', 'figma', 'ui', 'ux'],
    targets: ['creativity design', 'design', 'diseno'],
  },
  {
    keys: ['content', 'copy', 'blog', 'redes', 'social', 'post'],
    targets: ['creativity content', 'content copy', 'content', 'copy'],
  },
  {
    keys: ['meeting', 'reunion', 'call', 'sync', 'daily', 'weekly', 'kick'],
    targets: ['hub meeting', 'meeting'],
  },
  {
    keys: ['correo', 'solicitudes', 'pm', 'gestion', 'seguimiento', 'coordinacion'],
    targets: ['project management', 'pm', 'web'],
  },
];

function titleHasKey(titleNorm: string, key: string): boolean {
  return containsPhrase(titleNorm, key);
}

function projectAreaScore(projectName: string, titleNorm: string): number {
  const pn = norm(projectName);
  let score = 0;
  for (const area of AREA_RULES) {
    if (!area.keys.some((k) => titleHasKey(titleNorm, k))) continue;
    for (let i = 0; i < area.targets.length; i++) {
      const target = area.targets[i];
      const weight = area.targets.length - i;
      if (pn === target || pn.endsWith(' ' + target)) score += 10 + weight;
      else if (containsPhrase(pn, target)) score += 3 + weight;
    }
  }
  if (score > 0 && (containsPhrase(pn, 'freelancer') || containsPhrase(pn, 'pipeline'))) {
    score -= 6;
  }
  if (score > 0) {
    const words = pn.split(' ').length;
    score += Math.max(0, 4 - words);
  }
  return score;
}

function prefixParts(prefixRaw: string): string[] {
  return prefixRaw
    .split(/[\/,&+]/)
    .map((part) => norm(part))
    .filter((part) => part.length >= 2 && !GENERIC_PREFIXES.has(part));
}

function collectCandidates(
  prefixRaw: string,
  projects: CatalogProject[],
  clients: CatalogClient[]
): CatalogProject[] {
  const parts = prefixParts(prefixRaw);
  const whole = norm(prefixRaw);
  const needles = parts.length > 1 ? parts : [whole];
  const clientIds = new Set<string>();
  for (const needle of needles) {
    if (!needle) continue;
    for (const c of clients) {
      const cn = norm(c.name);
      const code = codeOf(c.name);
      if (cn === needle || (code && code === needle)) {
        clientIds.add(c.id);
        continue;
      }
      if (needle.length >= 4 && needle.includes(' ') && containsPhrase(cn, needle)) {
        clientIds.add(c.id);
      } else if (needle.length >= 5 && !needle.includes(' ') && containsPhrase(cn, needle)) {
        clientIds.add(c.id);
      }
    }
  }
  const candidates = new Map<string, CatalogProject>();
  for (const p of projects) {
    if (clientIds.has(p.clientId)) candidates.set(p.id, p);
    const pn = norm(p.name);
    const pcode = codeOf(p.name);
    for (const needle of needles) {
      if ((pcode && pcode === needle) || pn === needle) candidates.set(p.id, p);
      else if (needle.length >= 5 && containsPhrase(pn, needle)) candidates.set(p.id, p);
    }
  }
  return [...candidates.values()];
}

function taskNamed(tasks: CatalogTask[], projectId: string, taskName: string) {
  if (!taskName) return undefined;
  return tasks.find((t) => t.projectId === projectId && norm(t.name) === taskName);
}

/**
 * Resolve the project (and task when possible) for a Calendar event title.
 * Returns {} when there is no clear match, so the UI leaves the project blank.
 * Never picks a default/first project.
 */
function findEventMatch(
  title: string,
  projects: CatalogProject[],
  tasks: CatalogTask[],
  clients: CatalogClient[],
  rules: CalendarRule[] = [],
  learned: LearnedRule[] = []
): CatalogMatch {
  const activeProject = (id: string) => projects.some((p) => p.id === id);
  const activeTask = (id: string | null | undefined, projectId: string) =>
    Boolean(id && tasks.some((t) => t.id === id && t.projectId === projectId));

  const titleKey = calendarExactTitleKey(title);
  const prefixKey = calendarPrefixKey(title);

  const exactLearned = learned.find(
    (r) => r.patternType === 'exact_title' && r.patternKey === titleKey && activeProject(r.projectId)
  );
  if (exactLearned) {
    return {
      projectId: exactLearned.projectId,
      taskId: activeTask(exactLearned.taskId, exactLearned.projectId) ? exactLearned.taskId! : undefined,
      matchSource: 'history',
      confidence: 'high',
    };
  }

  if (prefixKey) {
    const prefixHits = learned.filter(
      (r) => r.patternType === 'prefix' && r.patternKey === prefixKey && activeProject(r.projectId)
    );
    const prefixProjects = new Set(prefixHits.map((r) => r.projectId));
    if (prefixProjects.size === 1) {
      const hit = prefixHits[0];
      return {
        projectId: hit.projectId,
        taskId: activeTask(hit.taskId, hit.projectId) ? hit.taskId! : undefined,
        matchSource: 'history',
      };
    }
    const parts = prefixKey.split(' ').length > 0 ? prefixParts(parseCalendarTitle(title)?.kind === 'dash' ? (parseCalendarTitle(title) as { clientName: string }).clientName : '') : [];
    if (parts.length > 1) {
      const partHits = learned.filter(
        (r) => r.patternType === 'prefix' && parts.includes(r.patternKey) && activeProject(r.projectId)
      );
      const partProjects = new Set(partHits.map((r) => r.projectId));
      if (partProjects.size === 1) {
        const hit = partHits[0];
        return { projectId: hit.projectId, matchSource: 'history' };
      }
    }
  }

  for (const rule of [...rules].sort((a, b) => b.priority - a.priority)) {
    if (rule.pattern && title.toLowerCase().includes(rule.pattern.toLowerCase())) {
      if (rule.projectId && activeProject(rule.projectId)) {
        return {
          projectId: rule.projectId,
          taskId: rule.taskId && activeTask(rule.taskId, rule.projectId) ? rule.taskId : undefined,
          matchSource: 'exact',
        };
      }
    }
  }

  const parsed = parseCalendarTitle(title);
  const titleNorm = norm(title);

  if (parsed) {
    const prefixRaw = parsed.kind === 'bracket' ? parsed.projectName : parsed.clientName;
    const taskName = norm(parsed.taskName);
    const prefix = norm(prefixRaw);
    const exactProjects = projects.filter((p) => norm(p.name) === prefix);
    if (exactProjects.length === 1) {
      const task = taskNamed(tasks, exactProjects[0].id, taskName);
      return { projectId: exactProjects[0].id, taskId: task?.id, matchSource: 'exact' };
    }
  }

  const exactTitleProjects = projects.filter((p) => norm(p.name) === titleNorm);
  if (exactTitleProjects.length === 1) {
    return { projectId: exactTitleProjects[0].id, matchSource: 'exact' };
  }
  const exactTitleTasks = tasks.filter((t) => norm(t.name) === titleNorm);
  if (exactTitleTasks.length === 1 && activeProject(exactTitleTasks[0].projectId)) {
    return {
      projectId: exactTitleTasks[0].projectId,
      taskId: exactTitleTasks[0].id,
      matchSource: 'exact',
    };
  }

  if (!parsed) return {};
  const prefixRaw = parsed.kind === 'bracket' ? parsed.projectName : parsed.clientName;
  const taskName = norm(parsed.taskName);
  const prefix = norm(prefixRaw);
  if (!prefix || GENERIC_PREFIXES.has(prefix)) return {};

  const list = collectCandidates(prefixRaw, projects, clients);
  if (list.length === 0) return {};
  const mentionedClients = new Set(list.map((p) => p.clientId));
  if (prefixParts(prefixRaw).length > 1 && mentionedClients.size > 1) return {};

  const taskHits = list
    .map((p) => ({ p, t: taskNamed(tasks, p.id, taskName) }))
    .filter((x) => x.t);
  if (taskHits.length === 1) {
    return { projectId: taskHits[0].p.id, taskId: taskHits[0].t!.id, matchSource: 'exact' };
  }

  if (list.length === 1) {
    const task = taskNamed(tasks, list[0].id, taskName);
    return {
      projectId: list[0].id,
      taskId: task?.id,
      matchSource: 'suggested',
      confidence: task || projectAreaScore(list[0].name, titleNorm) >= 10 ? 'medium' : 'low',
    };
  }

  const scored = list
    .map((p) => ({ p, score: projectAreaScore(p.name, titleNorm) }))
    .sort((a, b) => b.score - a.score);
  if (scored[0].score > 0 && scored[0].score > (scored[1]?.score ?? 0)) {
    const task = taskNamed(tasks, scored[0].p.id, taskName);
    return {
      projectId: scored[0].p.id,
      taskId: task?.id,
      matchSource: 'suggested',
      confidence: scored[0].score >= 10 ? 'medium' : 'low',
    };
  }
  return {};
}

export function matchEventToCatalog(
  ...args: Parameters<typeof findEventMatch>
): CatalogMatch {
  const match = findEventMatch(...args);
  if (!match.projectId || !match.matchSource) return {};
  if (match.confidence) return match;
  const confidence: MatchConfidence =
    match.matchSource === 'exact' ? 'high' : match.matchSource === 'history' ? 'medium' : 'low';
  return { ...match, confidence };
}
