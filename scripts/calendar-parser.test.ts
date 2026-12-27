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

if (process.exitCode) {
  console.error('\nCalendar parser tests failed.');
  process.exit(1);
}
console.log('\nAll calendar parser tests passed.');