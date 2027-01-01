import { readFileSync } from 'node:fs';
import {
  matchEventToCatalog,
  parseCalendarTitle,
  shouldSkipCalendarTitle,
} from '../worker/lib/calendar-parser';

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error('FAIL:', msg);
    process.exitCode = 1;
  } else {
    console.log('ok:', msg);
  }
}

const clients = [{ id: 'c1', name: 'ATT' }];
const projects = [
  { id: 'p1', name: 'Rediseño Web', clientId: 'c1', clientName: 'ATT' },
  { id: 'p2', name: 'App Móvil', clientId: 'c1' },
];
const tasks = [
  { id: 't1', name: 'Wireframes', projectId: 'p1' },
  { id: 't2', name: 'Páginas de producto', projectId: 'p2' },
];

const bracket = parseCalendarTitle('[Rediseño Web] Wireframes');
assert(bracket?.kind === 'bracket', 'bracket parse kind');
if (bracket?.kind === 'bracket') {
  assert(bracket.projectName === 'Rediseño Web', 'bracket project');
}

const dash = parseCalendarTitle('ATT - Páginas de producto');
assert(dash?.kind === 'dash', 'dash parse kind');
if (dash?.kind === 'dash') {
  assert(dash.clientName === 'ATT', 'dash client');
}

assert(shouldSkipCalendarTitle('Lunch'), 'skip Lunch');
assert(shouldSkipCalendarTitle('Out of office'), 'skip OOO');
assert(shouldSkipCalendarTitle('Festivo'), 'skip Festivo');

const m1 = matchEventToCatalog(
  '[Rediseño Web] Wireframes',
  projects,
  tasks,
  clients
);
assert(m1.projectId === 'p1' && m1.taskId === 't1', 'match bracket');

const m2 = matchEventToCatalog(
  'ATT - Páginas de producto',
  projects,
  tasks,
  clients
);
assert(m2.taskId === 't2', 'match CLIENTE - Tarea');


// --- Prefix matching against a TIF-like catalog ---
const tifClients = [
  { id: 'cALT', name: 'ALT - ALTURA CARAVANS' },
  { id: 'cRM', name: 'RM - RELATIONSHIP MATTERS' },
  { id: 'cBML', name: 'BML - BESPOKE MODULAR LIVING' },
  { id: 'cIOA', name: 'IOA - INSTITUTE OF THE AMERICAS' },
  { id: 'cIOALJ', name: 'IOA - LAJOLLA' },
  { id: 'cCAP', name: 'CAP - CAPRINA' },
];
const tifProjects = [
  { id: 'altav', name: 'ALT - AV', clientId: 'cALT' },
  { id: 'rmhub', name: 'RM - HUB MEETING', clientId: 'cRM' },
  { id: 'rmweb', name: 'RM - WEB', clientId: 'cRM' },
  { id: 'bmlweb', name: 'BML - Web', clientId: 'cBML' },
  { id: 'bmldesign', name: 'BML - Design', clientId: 'cBML' },
  { id: 'ioadesign', name: 'IOA - DESIGN', clientId: 'cIOA' },
  { id: 'ioalj', name: 'IOA - LAJOLLA - DIGITAL GROWTH', clientId: 'cIOALJ' },
  { id: 'capemails', name: 'CAP - EMAILS', clientId: 'cCAP' },
];
const tifTasks = [
  { id: 'rmwebabout', name: 'Publicar About Us', projectId: 'rmweb' },
];
const tmHistory = (title: string, learned: { patternType: 'exact_title' | 'prefix'; patternKey: string; projectId: string; taskId: string | null }[]) =>
  matchEventToCatalog(title, tifProjects, tifTasks, tifClients, [], learned);
const tm = (title: string) =>
  matchEventToCatalog(title, tifProjects, tifTasks, tifClients);

let m = tm('RM - Publicar About Us');
assert(m.projectId === 'rmweb' && m.taskId === 'rmwebabout', 'RM prefix + existing task picks that project');
m = tm('RM - Otra cosa nueva');
assert(!m.projectId, 'RM prefix with several projects and no task stays blank');
m = tm('BML - Conexión Merchant');
assert(m.projectId === 'bmlweb' && m.matchSource === 'suggested', 'BML merchant keyword suggests BML - Web');
m = tm('Bespoke Modular - Cotizaciones fix');
assert(m.projectId === 'bmlweb' && m.matchSource === 'suggested', 'Bespoke Modular cotizaciones suggests BML - Web');
m = tm('IOA / RM - Correo solicitudes');
assert(!m.projectId, 'multi-client prefix stays blank when area score ties');
m = tm('Todos los clientes - Revisión sitios en vivo y correo');
assert(!m.projectId, 'Todos los clientes stays blank');
m = tm('Validaciones SEO (conexiones y accesos)');
assert(!m.projectId, 'title without prefix stays blank');
m = tm('CAP - EMAILS');
assert(m.projectId === 'capemails', 'exact project name matches');
m = tm('CAP - Facturas');
assert(m.projectId === 'capemails', 'client with a single project preselects it');
m = tm('[BML - Web] Ajustes');
assert(m.projectId === 'bmlweb', 'bracket exact project matches');
m = tm('FLW - QF auditoría');
assert(!m.projectId, 'unknown prefix stays blank');
for (const title of ['RM - Otra cosa nueva', 'BML - Conexión Merchant', 'Todos los clientes - x', 'Validaciones SEO']) {
  assert(tm(title).projectId !== 'altav', 'never falls back to first project: ' + title);
}

// --- No projects[0] fallback in Calendar UI ---
const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
assert(!/defaultProjId/.test(appSource), 'extract drafts have no default project');
assert(!/matchedProjectId \|\| defaultProjId/.test(appSource), 'unmatched events are not assigned a default project');
const extractStart = appSource.indexOf('const openCalendarExtractModal');
const extractEnd = appSource.indexOf('const getFilteredEntries');
const extractBody = appSource.slice(extractStart, extractEnd);
assert(!/projects\[0\]/.test(extractBody), 'extract modal never falls back to projects[0]');
assert(/projectId: evt\.matchedProjectId \|\| ''/.test(extractBody), 'unmatched extract drafts keep project blank');


const learnedPrefix = tmHistory('RM - Otra cosa nueva', [
  { patternType: 'prefix', patternKey: 'rm', projectId: 'rmhub', taskId: null },
]);
assert(learnedPrefix.projectId === 'rmhub' && learnedPrefix.matchSource === 'history', 'learned prefix beats blank smart match');
const learnedExact = matchEventToCatalog('BML - Conexión Merchant', tifProjects, tifTasks, tifClients, [], [
  { patternType: 'exact_title', patternKey: 'bml conexion merchant', projectId: 'bmldesign', taskId: null },
  { patternType: 'prefix', patternKey: 'bml', projectId: 'bmlweb', taskId: null },
]);
assert(learnedExact.projectId === 'bmldesign' && learnedExact.matchSource === 'history', 'learned exact title beats prefix history and keyword suggestion');
assert(tm('RM - Publicar About Us').projectId === 'rmweb', 'RM publicar resolves to RM WEB');

// --- Confidence ---
assert(tm('[BML - Web] Ajustes').confidence === 'high', 'exact match has high confidence');
assert(learnedExact.confidence === 'high', 'exact history match has high confidence');
assert(learnedPrefix.confidence === 'medium', 'prefix history match has medium confidence');
assert(tm('BML - Conexión Merchant').confidence === 'medium', 'keyword suggestion has medium confidence');
assert(tm('CAP - Facturas').confidence === 'low', 'single-client project without keywords has low confidence');
const noMatch = tm('Validaciones SEO');
assert(!noMatch.matchSource && noMatch.confidence === undefined, 'no match has no confidence');

if (process.exitCode) {
  console.error('\nCalendar parser tests failed.');
  process.exit(1);
}
console.log('\nAll calendar parser tests passed.');