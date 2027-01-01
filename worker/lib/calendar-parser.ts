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

export type MatchSource = 'history' | 'exact' | 'suggested' | 'admin_rule' | 'user_rule';

export type LearnedRule = {
  patternType: 'exact_title' | 'prefix' | 'contains';
  patternKey: string;
  projectId: string;
  taskId: string | null;
};

export type MatchConfidence = 'high' | 'medium' | 'low';

export type AdminPrefixRule = {
  prefix: string;
  projectId: string;
  taskId: string | null;
};

export type UserContainsRule = {
  patternKey: string;
  projectId: string;
  taskId: string | null;
};

// Past time entries of the same user, used for normalized history matching.
export type HistoryEntry = {
  description: string;
  projectId: string;
  taskId: string | null;
  taskName?: string | null;
};

export type MatchContext = {
  adminPrefixRules?: AdminPrefixRule[];
  containsRules?: UserContainsRule[];
  historyEntries?: HistoryEntry[];
};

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

/**
 * Normalized title for loose history matching: drops parenthetical parts,
 * a leading "Calendario:" / "Sincronizado de Calendar:" note prefix,
 * punctuation and accents.
 */
export function calendarHistoryKey(title: string): string {
  const stripped = title
    .replace(/^\s*(calendario|sincronizado de calendar)\s*:\s*/i, '')
    .replace(/\([^)]*\)/g, ' ')
  return norm(stripped);
}

function phrasePrefix(longer: string, shorter: string): boolean {
  return longer === shorter || longer.startsWith(shorter + ' ');
}

function looseHistoryMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (Math.min(a.length, b.length) < 4) return false;
  if (phrasePrefix(a, b) || phrasePrefix(b, a)) return true;
  return containsPhrase(a, b) || containsPhrase(b, a);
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
  learned: LearnedRule[] = [],
  context: MatchContext = {}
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

  const historyKey = calendarHistoryKey(title);
  const titleNormAll = norm(title);

  // Explicit user "contains" rules.
  const containsHits = (context.containsRules || []).filter(
    (r) => r.patternKey && containsPhrase(titleNormAll, r.patternKey) && activeProject(r.projectId)
  );
  if (containsHits.length > 0) {
    const longest = Math.max(...containsHits.map((r) => r.patternKey.length));
    const best = containsHits.filter((r) => r.patternKey.length === longest);
    if (new Set(best.map((r) => r.projectId)).size === 1) {
      const hit = best[0];
      return {
        projectId: hit.projectId,
        taskId: activeTask(hit.taskId, hit.projectId) ? hit.taskId! : undefined,
        matchSource: 'user_rule',
        confidence: 'high',
      };
    }
  }

  const parsedEarly = parseCalendarTitle(title);
  if (parsedEarly) {
    const prefixRaw = parsedEarly.kind === 'bracket' ? parsedEarly.projectName : parsedEarly.clientName;
    const exactProjects = projects.filter((p) => norm(p.name) === norm(prefixRaw));
    if (exactProjects.length === 1) {
      const task = taskNamed(tasks, exactProjects[0].id, norm(parsedEarly.taskName));
      return { projectId: exactProjects[0].id, taskId: task?.id, matchSource: 'exact' };
    }
  }
  const exactTitleProjectsEarly = projects.filter((p) => norm(p.name) === titleNormAll);
  if (exactTitleProjectsEarly.length === 1) {
    return { projectId: exactTitleProjectsEarly[0].id, matchSource: 'exact' };
  }
  const exactTitleTasksEarly = tasks.filter((t) => norm(t.name) === titleNormAll);
  if (exactTitleTasksEarly.length === 1 && activeProject(exactTitleTasksEarly[0].projectId)) {
    return {
      projectId: exactTitleTasksEarly[0].projectId,
      taskId: exactTitleTasksEarly[0].id,
      matchSource: 'exact',
    };
  }

  // Admin client-prefix rules: the title starts with the prefix.
  const adminHits = (context.adminPrefixRules || [])
    .map((r) => ({ r, key: norm(r.prefix) }))
    .filter(({ r, key }) => {
      if (!key || !activeProject(r.projectId)) return false;
      const rawPrefix = r.prefix.trim().toLowerCase();
      const rawTitle = title.trim().toLowerCase();
      return rawTitle.startsWith(rawPrefix) || phrasePrefix(titleNormAll, key);
    })
    .sort((a, b) => b.key.length - a.key.length);
  if (adminHits.length > 0) {
    const hit = adminHits[0].r;
    return {
      projectId: hit.projectId,
      taskId: activeTask(hit.taskId, hit.projectId) ? hit.taskId! : undefined,
      matchSource: 'admin_rule',
      confidence: 'high',
    };
  }

  // Legacy admin calendar_rules (substring match), kept at admin priority.
  for (const rule of [...rules].sort((a, b) => b.priority - a.priority)) {
    if (rule.pattern && title.toLowerCase().includes(rule.pattern.toLowerCase())) {
      if (rule.projectId && activeProject(rule.projectId)) {
        return {
          projectId: rule.projectId,
          taskId: rule.taskId && activeTask(rule.taskId, rule.projectId) ? rule.taskId : undefined,
          matchSource: 'admin_rule',
          confidence: 'high',
        };
      }
    }
  }

  // Normalized history: learned rules and past entries of the same user.
  {
    type Vote = { projectId: string; taskId: string | null; weight: number };
    const votes: Vote[] = [];
    for (const r of learned) {
      if (!activeProject(r.projectId)) continue;
      if (r.patternType === 'prefix') {
        const key = r.patternKey;
        if (key && key.length >= 2 && (phrasePrefix(titleNormAll, key) || phrasePrefix(historyKey, key))) {
          votes.push({ projectId: r.projectId, taskId: r.taskId, weight: 1 });
        }
        continue;
      }
      const key = calendarHistoryKey(r.patternKey);
      if (looseHistoryMatch(historyKey, key)) {
        votes.push({ projectId: r.projectId, taskId: r.taskId, weight: 1 });
      }
    }
    for (const e of context.historyEntries || []) {
      if (!activeProject(e.projectId)) continue;
      const descKey = calendarHistoryKey(e.description || '');
      const taskKey = e.taskName && norm(e.taskName) !== 'general' ? calendarHistoryKey(e.taskName) : '';
      if (looseHistoryMatch(historyKey, descKey) || (taskKey && looseHistoryMatch(historyKey, taskKey))) {
        votes.push({ projectId: e.projectId, taskId: e.taskId, weight: 1 });
      }
    }
    if (votes.length > 0) {
      const byProject = new Map<string, Vote[]>();
      for (const v of votes) byProject.set(v.projectId, [...(byProject.get(v.projectId) || []), v]);
      const ranked = [...byProject.entries()].sort((a, b) => b[1].length - a[1].length);
      if (ranked.length === 1 || ranked[0][1].length > ranked[1][1].length) {
        const [projectId, list] = ranked[0];
        const taskCounts = new Map<string, number>();
        for (const v of list) {
          if (activeTask(v.taskId, projectId)) taskCounts.set(v.taskId!, (taskCounts.get(v.taskId!) || 0) + 1);
        }
        const taskRanked = [...taskCounts.entries()].sort((a, b) => b[1] - a[1]);
        const taskId =
          taskRanked.length > 0 && (taskRanked.length === 1 || taskRanked[0][1] > taskRanked[1][1])
            ? taskRanked[0][0]
            : undefined;
        return { projectId, taskId, matchSource: 'history', confidence: 'medium' };
      }
    }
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

  if (!parsed) return looseClientSuggestion(title, titleNorm, projects, clients, tasks);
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

/**
 * Title without the "CLIENTE - tarea" format, e.g. "BML revisión cliente".
 * If a whole word equals a client or project code, suggest that client's project
 * with low confidence. The UI labels it and batches exclude it by default.
 */
function looseClientSuggestion(
  title: string,
  titleNorm: string,
  projects: CatalogProject[],
  clients: CatalogClient[],
  tasks: CatalogTask[]
): CatalogMatch {
  void title;
  void tasks;
  const words = new Set(titleNorm.split(' ').filter((w) => w.length >= 2 && !GENERIC_PREFIXES.has(w)));
  if (words.size === 0) return {};
  const clientIds = new Set<string>();
  for (const c of clients) {
    const code = codeOf(c.name);
    if (code && words.has(code)) clientIds.add(c.id);
  }
  const direct = projects.filter((p) => {
    const code = codeOf(p.name);
    return code && words.has(code);
  });
  for (const p of direct) if (p.clientId) clientIds.add(p.clientId);
  const list = projects.filter((p) => direct.some((d) => d.id === p.id) || (p.clientId && clientIds.has(p.clientId)));
  if (list.length === 0) return {};
  if (clientIds.size > 1) return {};
  if (list.length === 1) {
    return { projectId: list[0].id, matchSource: 'suggested', confidence: 'low' };
  }
  const scored = list
    .map((p) => ({ p, score: projectAreaScore(p.name, titleNorm) }))
    .sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name));
  if (scored[0].score > 0 && scored[0].score > (scored[1]?.score ?? 0)) {
    return { projectId: scored[0].p.id, matchSource: 'suggested', confidence: 'low' };
  }
  // Several projects of the same client and no area hint: still suggest one, labeled low.
  return { projectId: scored[0].p.id, matchSource: 'suggested', confidence: 'low' };
}

export function matchEventToCatalog(
  ...args: Parameters<typeof findEventMatch>
): CatalogMatch {
  const match = findEventMatch(...args);
  if (!match.projectId || !match.matchSource) return {};
  if (match.confidence) return match;
  const confidence: MatchConfidence =
    match.matchSource === 'exact' || match.matchSource === 'admin_rule' || match.matchSource === 'user_rule'
      ? 'high'
      : match.matchSource === 'history'
        ? 'medium'
        : 'low';
  return { ...match, confidence };
}
