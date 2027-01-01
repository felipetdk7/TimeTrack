---
id: SPEC-004
title: Registro de tiempo simplificado y estado persistente de Calendar
status: approved
phase: 1
author: Nova
updated: 2026-12-29
---

## Context
Bloque 1 de las mejoras de UX de TimeTrack TIF aprobado por Felipe, más la recuperación de eventos descartados y la hora de la última sincronización.

## Goals / non-goals
- Registrar tiempo sin elegir tarea.
- No asignar estimaciones predeterminadas.
- Guardar entradas, tareas nuevas y reglas aprendidas de forma atómica.
- Agregar confianza de coincidencias, `dry_run` y corregir el rango de días del MCP.
- Guardar por usuario los eventos descartados y la última sincronización web.
- No incluye la confirmación de un día o semana completos, la vista semanal ni otros bloques.

## Acceptance criteria
1. **AC-1:** Sin tarea, MCP, la entrada web y la confirmación de Calendar usan la tarea `General` del proyecto, creada una sola vez, sin responsable y sin estimado.
2. **AC-2:** Las tareas nuevas quedan sin estimado salvo que se indique uno. Las tareas existentes conservan su estimado.
3. **AC-3:** Si falla el registro, no queda ninguna tarea creada, reactivada o asignada, ni reglas nuevas.
4. **AC-4:** `get_calendar_events` respeta 0 y limita los días entre 0 y 31.
5. **AC-5:** Las sugerencias incluyen `confidence` y `matchSource`; la interfaz muestra la confianza.
6. **AC-6:** `log_time` con `dry_run: true` devuelve el registro previsto sin escribir.
7. **AC-7:** El usuario puede ver y restaurar sus eventos descartados, uno por uno o todos.
8. **AC-8:** La cabecera y Mi Semana muestran la última sincronización y avisan si pasaron más de 24 horas o nunca se sincronizó.

## Database
- `0005_optional_task_estimates.sql`: aditiva. `tasks.estimated_hours` era `NOT NULL`; reconstruir la tabla afectaría las entradas existentes. Se agrega `unestimated` y la columna virtual `estimate_value`, que devuelve NULL cuando no hay estimado. En ese caso `estimated_hours` guarda 0 internamente y la API devuelve `estimatedHours: null`.
- `0006_calendar_user_state.sql`: crea `calendar_discarded_events` y `calendar_sync_state`, ambas por usuario.

## Invariants
- America/Bogota.
- No convertir eventos de Calendar en horas sin confirmación del usuario.

## Test mapping
| AC | Automated | Manual |
|----|-----------|--------|
| AC-1 a AC-8 | `scripts/ux-block1.test.ts`, `scripts/mcp.test.mjs`, `scripts/calendar-parser.test.ts` | M4 en [testing-plan.md](../testing-plan.md) |
