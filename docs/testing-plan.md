# Plan de pruebas de TimeTrack

Estado: implementación parcial. Actualizado el 2026-12-29 con las pruebas del bloque 1 de mejoras de UX.
Las pruebas existentes y las nuevas están indicadas abajo; el resto sigue propuesto. Complementa [SPEC-002](./specs/002-quality-tooling.md) y [SPEC-003](./specs/003-cloudflare-workers-d1.md). Al final del proyecto se realiza la [auditoría de seguridad](./security-audit-checklist.md).

## 1. Estado actual

Instalación: `npm install` necesita hoy `--legacy-peer-deps` por conflictos de dependencias entre pares.

```bash
npm install --legacy-peer-deps
npm run lint                 # tsc del frontend y de worker/ (tsconfig.worker.json excluye worker/index.ts)
npm run build                # genera dist/
npx wrangler d1 migrations apply timetrack-tif-db --local --env=""

npm run test:calendar        # tsx scripts/calendar-parser.test.ts, no necesita servidor
npm run test:smoke           # tsx scripts/smoke-test.ts

# MCP: terminar antes el Worker del puerto que se vaya a usar y levantar uno aparte
npx wrangler dev --local --ip 127.0.0.1 --port 8799 --var ENVIRONMENT:development
node scripts/mcp.test.mjs
node scripts/task-order.test.mjs  # orden de tarjetas; solo Worker y D1 locales
npm run test:ux-block1       # D1 en memoria y Google Calendar simulado
npm run test:ux-block2       # bloque 2: vista por día, confirmación por lote, reglas y MCP
npm run test:calendar-legacy # registros anteriores sin calendar_event_id, deduplicación y backfill
npm run test:ux-block3       # bloque 3: cierre de períodos y solicitudes de apertura
npm run test:ux-block4       # bloque 4: hoja de horas, asignaciones y temporizador único

# Base aislada para las pruebas HTTP
npx wrangler d1 migrations apply timetrack-tif-db --local --env="" --persist-to /tmp/timetrack-test
npx wrangler dev --local --env="" --ip 127.0.0.1 --port 8799 --persist-to /tmp/timetrack-test --var ENVIRONMENT:development
TIMETRACK_TEST_PERSIST=/tmp/timetrack-test node scripts/mcp.test.mjs
TIMETRACK_TEST_PERSIST=/tmp/timetrack-test node scripts/task-order.test.mjs
```

| Prueba | Qué cubre hoy |
| --- | --- |
| `scripts/calendar-parser.test.ts` | Formatos `[Proyecto] Tarea` y `CLIENTE - Tarea`, filtros Lunch / Out of office / Festivo, prefijos y palabras clave, títulos ambiguos, historial y una revisión textual de que la UI no usa el primer proyecto como valor por defecto. No necesita servidor. |
| `scripts/smoke-test.ts` | Levanta `wrangler dev` en 8787 y recorre health, dev-login de Admin y empleado, importación de catálogo, temporizador, entrada manual, cruce de horarios, bloqueo de período, resumen, CSV y rechazo de `/api/entries?userId=all` para un empleado. Acepta `SMOKE_BASE_URL` y `SMOKE_SPAWN_WORKER=0` para reutilizar un Worker ya iniciado. |
| `scripts/mcp.test.mjs` | Contra `http://127.0.0.1:8799`: creación y hash de tokens, 401 sin token o con token inválido, initialize, notificaciones, ping, tools/list, listar proyectos, crear tarea repetida, registrar tiempo, resumen semanal, Calendar sin conectar, revocación y preflight CORS. |
| `scripts/task-order.test.mjs` | Contra `http://127.0.0.1:8799`: `PUT /api/tasks/order`, autenticación, visibilidad por usuario, persistencia, validación, columnas grandes y eliminación. Ejecutarlo desde el mismo directorio que usa el Worker local para su D1; acepta `TIMETRACK_TEST_URL` y `TIMETRACK_TEST_PERSIST`. |

El lint actual solo comprueba tipos; todavía no hay ESLint, Vitest, Playwright ni workflows en `.github/workflows/`.

### Limitaciones de las pruebas existentes

- El smoke test termina cualquier proceso que ocupe el puerto 8787 (`scripts/smoke-test.ts:45`) y oculta la salida del Worker.
- Los tres scripts usan o dejan datos en la D1 local predeterminada (`.wrangler/`). El smoke cambia `lockDays` y lo deja en 3.
- `scripts/mcp.test.mjs` solo imprime resultados: no contiene aserciones, así que puede terminar con éxito aunque algo falle. Usa fechas fijas (2026-12-27, que quedan fuera del período con el tiempo) y al limpiar borra todas las filas de `calendar_match_rules` y `api_tokens` locales.
- Smoke y MCP usan `POST /api/auth/dev-login`, que devuelve 404 si `ENVIRONMENT=production`. El `wrangler.toml` versionado trae `development`; una copia local de staging puede traer `production`. En ese caso, iniciar el Worker manualmente con `--var ENVIRONMENT:development` y correr `SMOKE_SPAWN_WORKER=0 npm run test:smoke`. No versionar los ajustes locales de `wrangler.toml`.
- La comprobación de dev-login en producción dentro del smoke no falla nunca (`scripts/smoke-test.ts:266-276`).
- La comprobación del CSV acepta tanto el BOM como el encabezado `Fecha`, así que no garantiza el BOM.
- Ninguna prueba simula Google OAuth, Calendar ni Sheets.

Corregir estas limitaciones antes o junto con las primeras pruebas nuevas. Usar aserciones (`node:assert` o Vitest), una base aislada por ejecución y archivos de limpieza limitados a los datos propios.

### Pruebas del bloque 1 de UX

`npm run test:ux-block1` ejecuta `scripts/ux-block1.test.ts`. Crea una D1 en memoria, aplica las migraciones y simula Google Calendar; no necesita un servidor ni llama a servicios externos.

## 2. Prioridades

| Prioridad | Alcance | Criterio |
| --- | --- | --- |
| **P0** | Autenticación y roles, dev-login en producción, aislamiento entre usuarios, cierre de período, tokens MCP y duplicados. CI mínimo con las pruebas existentes. | Bloquea la salida a producción. Correr en cada PR. |
| **P1** | Calendar y memoria de coincidencias, tareas y Kanban, las seis herramientas MCP, importación y exportaciones, regresiones conocidas. | Necesario antes de salir; las regresiones se escriben junto con su corrección. |
| **P2** | E2E secundarios, móvil y teclado, paginación, volumen, rendimiento y accesibilidad. | Antes de salir o en las primeras iteraciones posteriores; los flujos E2E principales pueden correr en P1. |

## 3. Datos y fixtures

- Usar datos sintéticos. No copiar calendarios, correos ni horas reales de usuarios. Correos de prueba con dominio `theideasfactory.com.co` porque el login filtra por ese dominio (por ejemplo `ana.prueba@...`, `bruno.prueba@...`) y cuentas externas en `example.com`.
- **Usuarios:** Admin definido mediante `ADMIN_EMAILS` de prueba, empleados A y B, empleado nuevo C sin datos y empleado inactivo D.
- **Catálogo:** dejar `ALT - AV` como primer proyecto para detectar cualquier uso de `projects[0]`. Agregar RM con `RM - WEB`, `RM - DESIGN` y `RM - HUB MEETING`; BML con `BML - Web` y `BML - Design`; ATT con `ATT - GROWTH WEB` y otro proyecto ATT; IOA con dos proyectos; un proyecto y una tarea archivados. Una prueba opcional de carga puede generar un catálogo del tamaño real (28 clientes, 230 proyectos, 680 tareas).
- **Tareas:** asignada a A, asignada a B, sin asignar creada por A, sin asignar con horas de A, sin asignar sin relación con nadie, con varias entradas y otra sin entradas.
- **Fechas:** reloj controlado, por ejemplo 2026-12-29 10:00 en `America/Bogota`. En pruebas contra `wrangler dev`, si no se puede fijar el reloj, calcular fechas relativas a hoy en Bogotá. Probar también con el proceso o navegador en otra zona horaria (UTC, Asia/Tokyo).
- **Configuración:** restaurar `lockDays = 5` y `allowedDomain = theideasfactory.com.co` antes de cada caso.
- **Secretos:** generar `SESSION_SECRET` y tokens aleatorios en cada ejecución. Nunca imprimir cookies ni tokens completos en fallos o artefactos.
- **Google simulado:** guardar en la D1 de prueba tokens ficticios cifrados con `encryptSecret` y simular token, userinfo, Calendar y Sheets. Para el Worker local se puede usar `app.request()` / `app.fetch()` con `fetch` simulado y un binding D1 local de Miniflare, o una opción de simulación disponible solo en pruebas. Las pruebas del navegador pueden interceptar `/api/calendar/suggestions`. Ninguna prueba debe llamar a Google ni usar `--remote`.
- **Aislamiento:** aplicar `0001_init`, `0002_match_rules_and_mcp_tokens` y `0003_task_creator` sobre un directorio temporal con `--persist-to`, y lanzar `wrangler dev --local` con el mismo directorio. Los scripts existentes no usan `--persist-to`; habrá que parametrizarlos. Hacer que rechacen cualquier URL que no sea localhost.
- En cada caso negativo, comprobar además que las tablas afectadas no cambiaron.

## 4. Pruebas unitarias

Ubicación sugerida: los helpers de `worker/lib/` y funciones extraídas de `src/`. Se puede seguir con `tsx` o usar Vitest como propone SPEC-002.

### U1. Fechas, cruces y cierre de período (P0)

Archivos: `worker/lib/bogota.ts`, `worker/lib/entries-logic.ts`, `worker/lib/mappers.ts`.

- `2026-12-30T04:59:00Z` es 2026-12-29 23:59 en Bogotá; `2026-12-30T05:00:00Z` es 2026-12-30 00:00. Incluir domingo a lunes y cambio de año.
- Con `lockDays = 5`, un empleado puede registrar hoy, hace 4 días y hace exactamente 5; hace 6 días queda bloqueado (`diffDays > lockDays`). El Admin nunca queda bloqueado.
- El límite cambia al pasar la medianoche de Bogotá, no la de UTC.
- Definir el comportamiento esperado de `lockDays = 0`: hoy la función de `entries-logic.ts` lo trata como bloqueo desactivado, pero `getSettings` convierte 0 en 5 (`worker/lib/settings.ts:12`). Incluir valores inválidos y negativos.
- Cruces: intervalos idénticos, parciales y contenidos se rechazan; intervalos contiguos (`09:00–10:00` y `10:00–11:00`) se permiten; editar excluye la propia entrada; usuarios distintos o días distintos no chocan.

### U2. Lectura y matching de Calendar (P1)

Archivo: `worker/lib/calendar-parser.ts`.

- Parsear `[RM - WEB] Publicar About Us` y `RM - Publicar About Us`, con espacios extra, mayúsculas y tildes. Un título `[RM - WEB]` sin tarea, un título vacío o `RM-Publicar` sin espacios alrededor del guion no deben producir una separación incorrecta.
- Omitir `Lunch`, `lunch`, `[Lunch]`, `Almuerzo`, `Out of office`, `OOO`, `Fuera de la oficina`, `Festivo`, `Festivos` y `Holiday`. Conservar títulos de trabajo cercanos, como `RM - Lunch menu web`. Revisar que filtros amplios como `holiday` o `festivo` no oculten trabajo legítimo; documentar la decisión.
- Prioridad exacta:
  1. **Historial** (`history`): la regla de título exacto gana sobre la de prefijo; ambas ganan sobre las siguientes capas.
  2. **Reglas globales** de `calendar_rules`, por prioridad descendente, y luego **coincidencia exacta** (`exact`) de proyecto o tarea.
  3. **Sugerencia** por prefijo de cliente y palabras clave (`suggested`): `RM - Publicar landing` → `RM - WEB`, `RM - Banner Figma` → `RM - DESIGN`, `BML - Conexión Merchant` → `BML - Web`. También se sugiere el único proyecto de un cliente.
  4. **En blanco**: sin coincidencia y sin valor por defecto.
- Casos en blanco: `Todos los clientes - Revisión`, `Validaciones SEO`, `IOA / RM - Correo`, cliente desconocido, empate entre dos proyectos y catálogo vacío. Repetir invirtiendo el orden del catálogo; ninguno debe devolver `ALT - AV`.
- Una regla aprendida cuyo proyecto se archivó se ignora; si solo se archivó la tarea, conserva el proyecto y deja la tarea vacía.
- Prefijos genéricos (`General`, `TIF`, `Reunión`) no generan regla de prefijo.
- Agregar un conjunto anonimizado de casos **ATT** con varios proyectos. Se reportó que el matching falló en 24 de 29 bloques, incluidos todos los de ATT. Para la futura regla de prefijo por cliente (por ejemplo `ATT -` → `ATT - GROWTH WEB`), probar que la regla global resuelva el título sin afectar otros clientes, cuando esa mejora se apruebe.
- Si se agrega nivel de confianza a las sugerencias, verificar el valor de cada capa.

### U3. Cifrado y tokens (P0)

- `encryptSecret` / `decryptSecret`: ida y vuelta, IV distinto para el mismo texto, fallo con otro secreto o con datos alterados, cadena vacía.
- `randomToken`, `hashToken` y `isAdminEmail`: formato, determinismo del hash y lista de correos con espacios y mayúsculas.

## 5. Integración de API contra D1 local con `wrangler dev`

Propuesta: crear `scripts/` o `tests/integration/` con un cliente HTTP por usuario y comprobar estado HTTP, cuerpo y filas de D1. Reutilizar la conexión local del smoke.

### A1. Migraciones (P0)

- Base vacía: aplicar las tres migraciones; volver a aplicarlas no cambia nada. Una base con `0001` y datos existentes conserva esos datos al aplicar `0002` y `0003`; las tareas antiguas quedan con `created_by = NULL`.
- Índices únicos: un solo temporizador activo por usuario y un solo registro por usuario y evento de calendario.

### A2. OAuth, sesiones y roles (P0)

- `GET /api/auth/google` redirige a Google con `state` igual a la cookie `tt_oauth_state` y usa el `GOOGLE_REDIRECT_URI` configurado. Sin configuración devuelve 503.
- Callback válido de `theideasfactory.com.co` crea usuario y sesión. Correo en mayúsculas se normaliza.
- Callback sin `code`, sin `state`, con `state` distinto o sin cookie redirige a `/?auth_error=invalid_state` y no crea sesión. Usuario que cancela en Google, error al intercambiar el código y userinfo fallido terminan en error sin sesión.
- Rechazar `ana@example.com`, dominios parecidos como `theideasfactory.com.co.example.com` y `x@otra-theideasfactory.com.co`, y perfil sin correo. Agregar pruebas de `hd` y `email_verified` según lo que decida la auditoría.
- `ADMIN_EMAILS` hace Admin a quien esté en la lista (por ejemplo `digital@`); los demás quedan como empleados. Quitar un correo de la lista cambia el rol en el siguiente login.
- Cookie `tt_session`: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` en producción; en D1 solo queda su SHA-256. Sesión vencida, cookie alterada o usuario inactivo reciben 401.
- Logout borra la sesión: reutilizar la cookie anterior falla. Las demás sesiones del mismo usuario siguen la política que se defina.
- **Dev-login:** en `development` permite entrar como el correo indicado. Con un segundo Worker en `ENVIRONMENT=production`, `POST /api/auth/dev-login` devuelve 404 y no crea usuario ni sesión, incluso con el correo del Admin. Insertar una sesión directamente en la D1 temporal para probar lo demás en ese modo. Decidir y probar qué pasa si `ENVIRONMENT` falta.

### A3. Visibilidad por usuario (P0)

- C recién creado ve Inicio / Mi Semana, Tareas y Proyectos vacíos, pero puede elegir cualquier proyecto y tarea activa en los selectores.
- A ve las tareas asignadas a A, las creadas por A y aquellas donde registró horas o tiene un temporizador. No ve las de B. Para una tarea creada por A que luego queda sin asignar: hoy `src/App.tsx:1387-1396` muestra asignadas o con horas; las creadas por el usuario se le asignan al crearlas. Confirmar si una tarea creada por A y luego dejada sin asignar debe seguir visible.
- Proyectos muestra solo proyectos con tareas o entradas propias. Al borrar la única relación, el proyecto desaparece si corresponde.
- Admin ve todo el catálogo y todas las entradas.
- `/api/bootstrap`, `/api/catalog` y `/api/entries` nunca devuelven entradas de B a A, ni tokens de Google. Las tareas y proyectos archivados no aparecen en selectores.

### A4. Entradas, temporizador y cierre de período (P0)

- Crear, editar y borrar una entrada propia. A no puede leer, crear, editar ni borrar entradas de B (403); Admin sí puede registrar para otro usuario.
- Rechazar cruces de horario, también dos solicitudes concurrentes si se decide garantizarlo.
- Enviar fin anterior al inicio, fecha inexistente (`2026-02-30`), horas fuera de rango, campos faltantes y JSON inválido. Hoy `entryTimesToIso` fuerza un mínimo de 60 segundos (`worker/lib/mappers.ts:107-118`); definir y probar el rechazo esperado.
- Rechazar o definir la respuesta cuando la tarea pertenece a otro proyecto o no existe.
- Con `lockDays = 5`, probar el límite en `POST/PATCH/DELETE /api/entries`, `POST /api/calendar/confirm`, detener temporizador y MCP `log_time`. Editar una entrada cerrada o mover una entrada abierta a una fecha cerrada se rechaza.
- El Admin no tiene ese bloqueo. Un empleado no puede cambiar `lockDays` mediante `PATCH /api/admin/settings`. Cambiar el valor a 2 u 8 aplica el nuevo límite.
- Temporizador: iniciar, rechazar un segundo inicio (también concurrente), detener y guardar, detener descartando, detener sin temporizador y detener con cruce (409). B no puede detener el temporizador de A.

### A5. Calendar: sincronización y memoria (P1)

- Sincronizar solo genera sugerencias; no crea entradas de tiempo.
- Omitir eventos de todo el día, Lunch, Out of office y Festivo, y los eventos sin título. Un evento ya confirmado por A no vuelve a aparecer para A; el mismo evento en el calendario de B sí aparece para B.
- Ventana de la web: 7 días atrás y 7 adelante, en hora de Bogotá. Probar más de 250 eventos y decidir si se sigue `nextPageToken` (hoy no se pagina).
- Sin Google conectado, token vencido que se renueva, refresh revocado y errores 401/403/500 de Google: respuesta controlada con `needsGoogleAuth` cuando corresponda. Cada usuario consulta solo su calendario.
- Confirmar un evento guarda `calendar_event_id` y aprende reglas en `calendar_match_rules`: `exact_title` con proyecto y tarea, y `prefix` solo con proyecto. Confirmar de nuevo otro evento con el mismo título incrementa `hit_count` y usa la última elección.
- Las reglas de A no afectan a B.
- Confirmar dos veces el mismo evento, incluso en paralelo, deja una sola entrada. Una confirmación rechazada por período cerrado o cruce no crea entrada ni regla.
- **Descartar:** oculta la sugerencia, persiste al recargar y al volver a sincronizar, no crea horas ni reglas aprendidas. Hoy se guarda en `localStorage` bajo la clave global `tt_discarded_calendar_ids` (`src/data/store.ts:118-128`). Documentar y probar qué ocurre con dos usuarios en el mismo navegador, otro navegador y MCP (que no lee ese descarte).

### A6. Tareas y Kanban (P1)

- `PATCH /api/tasks/:id`: A cambia entre `To do`, `In progress` y `Done` sus tareas asignadas, las no asignadas creadas por A y las no asignadas donde registró horas. El cambio persiste en D1. Regresión: la UI antes llamaba a una ruta inexistente.
- A recibe 403 en una tarea de B, en una no asignada sin relación y al intentar cambiar `name`, `assigneeId` o `estimatedHours`. Admin puede cambiar cualquier tarea y editar esos campos.
- Estados inválidos, cuerpo vacío, arreglo, JSON inválido y campos desconocidos → 400; tarea inexistente o archivada → 404; nombre duplicado → 409; horas negativas → 400.
- **Crear:** `POST /api/tasks` guarda `created_by` y asigna al creador. Un empleado no puede asignar la tarea a otra persona enviando `assigneeId`. Proyecto inexistente o archivado → 404; nombre vacío → 400.
- **Idempotencia:** repetir la creación con el mismo nombre, con espacios o distintas mayúsculas, devuelve el mismo id y `existed: true`. El mismo nombre en otro proyecto crea otra tarea. Si existía sin asignar, pasa a asignarse al solicitante; si estaba asignada a B, B la conserva. Si estaba archivada, se reactiva. Probar dos creaciones concurrentes.
- **Eliminar:** tarea asignada a A sin referencias se borra (`mode: deleted`). Con entradas de tiempo o reglas globales se archiva (`mode: archived`) y conserva el historial y los reportes. A no puede borrar tareas de B ni tareas sin asignar; Admin sí.
- Caso adicional: borrar una tarea sin entradas que solo está referenciada por `calendar_match_rules`. La consulta de `worker/routes/calendar.ts:367-378` no cuenta esa tabla; comprobar que la eliminación no falle o que archive la tarea.
- `DELETE /api/admin/tasks/:id` siempre archiva.

### A6.1. Orden personal de tarjetas (P1)

- Migración aditiva `0004_task_order.sql`: crea `user_task_order` sin modificar clientes, proyectos, tareas ni entradas existentes.
- `PUT /api/tasks/order` con `{ "status": "To do", "orderedTaskIds": [...] }` guarda el orden y `GET /api/bootstrap` lo devuelve en `taskOrder` tras recargar y en una sesión nueva.
- Dos usuarios guardan órdenes distintos sobre una tarea compartida; cada uno recibe solo el suyo. Cerrar sesión y entrar con otro usuario no muestra el orden anterior.
- Sin sesión → 401. Un empleado puede ordenar tareas asignadas a él y tareas donde registró horas o tiene un temporizador. Una lista que incluye una tarea oculta → 403 y no escribe nada. Admin puede ordenar cualquier tarea activa. Enviar `userId` u otros campos desconocidos → 400.
- Estado inválido, JSON inválido, lista que no es arreglo, ids duplicados o no textuales → 400. Tarea inexistente o archivada → 404. Tarea visible en otra columna → 409.
- Una columna con más de 100 tareas se guarda correctamente, sin superar el límite de parámetros de D1.
- Tareas sin posición guardada aparecen al final, en el orden predeterminado.
- Eliminar o archivar una tarea limpia sus filas de orden; el tablero sigue cargando. Si la tarea se reactiva, aparece como nueva al final.

### A7.### A7. Administración, importación y exportación (P1)

- Toda ruta `/api/admin/*` devuelve 401 sin sesión y 403 a un empleado. El Admin no puede desactivarse a sí mismo; desactivar a B invalida su sesión y sus tokens MCP.
- Importar el mismo catálogo dos veces como JSON y como CSV (con encabezados en inglés y español, separados por coma, punto y coma o tabulación): mismos ids y mismo número de clientes, proyectos y tareas; la segunda vez `tasksAdded = 0`.
- Duplicados dentro del mismo archivo, nombres que solo difieren en mayúsculas, proyecto sin cliente (va a `General`), filas sin proyecto, archivo vacío y proyecto sin tareas.
- Reimportar no debe cambiar estado, asignación, estimación ni historial de tareas existentes.
- Catálogo generado de 230 proyectos y 680 tareas termina sin exceder límites de D1.
- CSV exportado: verificar los bytes del BOM UTF-8, encabezados, `Content-Disposition`, fechas de Bogotá y rango inclusivo. El empleado exporta solo lo suyo aunque envíe el `userId` de B o `all`; el Admin puede filtrar por usuario.
- Escapar comas, comillas, saltos de línea y tildes en todas las columnas. Hoy solo la columna Nota va entre comillas (`worker/routes/reports.ts:126-137`). Neutralizar celdas que empiezan por `=`, `+`, `-` o `@`.
- Sheets: exportar crea la hoja con el token del solicitante, escribe en la pestaña devuelta por Google con `valueInputOption=RAW` y devuelve la URL. Revisar si las columnas deben mostrar nombres: hoy se envían ids de usuario, proyecto y tarea (`worker/routes/reports.ts:183-190`).
- Vista previa de Sheets: usa la primera pestaña si no se indica otra y limita a 500 filas. Sin conexión a Google y con errores de Google, ambas rutas devuelven un error comprensible.

## 6. Pruebas MCP (`/mcp`)

Convertir `scripts/mcp.test.mjs` en pruebas con aserciones o crear una suite equivalente.

### M1. Tokens y protocolo (P0)

- `POST /api/tokens` devuelve el token `tt_live_...` una sola vez. `GET /api/tokens` no incluye el token ni su hash. En D1, `token_hash` es el SHA-256 del token. Nombre vacío usa `Token`; más de 80 caracteres → 400.
- 401 en `/mcp` y `/mcp/`: sin cabecera, esquema distinto de Bearer, token vacío, token desconocido, token revocado y token de usuario inactivo. Una cookie de sesión web sola no autentica `/mcp`; un token MCP no autentica las rutas `/api`.
- Revocar: la siguiente llamada devuelve 401; revocar dos veces es seguro; B no puede revocar tokens de A (404). Los demás tokens de A siguen funcionando.
- `last_used_at` empieza en null, se actualiza tras una llamada válida y no cambia con un token inválido o revocado.
- `initialize`, `notifications/initialized` (202), `ping` y `tools/list` (exactamente las seis herramientas, con su prefijo `timetrack_`). JSON inválido → -32700; método desconocido → -32601; llamada sin nombre → -32602; herramienta desconocida → `isError`. GET → 405; OPTIONS sin autenticación → 204. Enviar cuerpos JSON que sean `null` o arreglos y esperar un error controlado.

### M2. Las seis herramientas, limitadas al dueño del token (P0/P1)

- `timetrack_list_projects`: solo proyectos activos, filtro sin distinguir tildes, límite máximo 230.
- `timetrack_list_tasks`: filtro por proyecto y texto; `only_mine` devuelve solo las asignadas al dueño; límite máximo 500.
- `timetrack_get_calendar_events`: devuelve el calendario y las sugerencias del dueño, filtra eventos no laborales e informa `needsGoogleAuth`. Comparar con la web cuando existen reglas globales: MCP pasa una lista vacía (`worker/mcp.ts:279-286`).
- `timetrack_log_time`: registra con `task_id`, con `task_title`, con inicio y fin y con `duration_minutes`; aprende de las notas. Rechaza tarea de otro proyecto, proyecto archivado, cruce y período cerrado.
- `timetrack_create_task`: crea, reutiliza una existente, no cambia la asignación de una tarea de B y rechaza título vacío o proyecto inactivo.
- `timetrack_get_week_summary`: semana de lunes a domingo en Bogotá, siete días con ceros, excluye temporizadores activos.
- En todas, el token de A nunca lee calendario ni horas de B ni escribe a nombre de B, aunque la solicitud incluya `user_id` o `userId` de otro usuario. Repetir con un token de Admin para confirmar que el resumen sigue siendo solo el suyo.

### M3. Regresiones conocidas (P1)

Escribir estas pruebas con el comportamiento deseado. Hasta corregirlas, marcarlas como pendientes o como fallo esperado de forma explícita, sin ocultarlas.

| ID | Problema reportado | Ubicación | Prueba propuesta |
| --- | --- | --- | --- |
| R1 | `timetrack_log_time` rechaza el registro sin `task_id` ni `task_title`, aunque el esquema solo exige `project_id` y `date`. | `worker/mcp.ts:99`, `worker/mcp.ts:378-380` | Llamar solo con proyecto, fecha y horario. Resultado propuesto: registrar en la tarea `General` del proyecto, creándola una vez y reutilizándola después, incluso con llamadas concurrentes. La elección debe coincidir con el esquema publicado. |
| R2 | Si se usa un título nuevo y el registro falla por período cerrado, la tarea queda creada. El caso ocurre en `timetrack_log_time` con `task_title`; `timetrack_create_task` por sí solo crea una tarea independiente. | `worker/mcp.ts:375-377`, validaciones posteriores en `worker/mcp.ts:382-423` | Para tarea nueva, archivada y existente sin asignar: intentar registrar en período cerrado, con cruce y con horario inválido. No debe crearse, reactivarse ni asignarse ninguna tarea, ni guardarse reglas. |
| R3 | Se reportó que `timetrack_get_calendar_events` ignora `days_back` y `days_ahead`. En `1e46cdb` la función sí calcula la ventana con esos valores, pero `clampLimit` trata 0 como valor por defecto (7). | `worker/mcp.ts:152-156`, `worker/mcp.ts:246-263` | Capturar la solicitud a Google y comprobar `timeMin` y `timeMax` para 1/2, 0/0, valores omitidos, negativos, no numéricos y mayores de 31. Definir qué significa 0 y verificar en staging que el despliegue corresponde al código. |
| R4 | Las tareas nuevas quedan con 8 horas estimadas cuando no se indica estimación. | `migrations/0001_init.sql:60`, `worker/routes/calendar.ts:340`, `worker/routes/admin.ts:104`, `worker/routes/admin.ts:253`, `worker/mcp.ts:329` | Crear sin estimación por web, Admin, importación y MCP: la tarea queda sin estimación. Crear con una estimación explícita la conserva. La migración debe conservar las estimaciones existentes que el usuario sí definió. |

Cuando se implemente el modo de prueba (dry-run) de `log_time`, comprobar que devuelve la entrada prevista o el mismo error, sin escribir tareas, entradas ni reglas.

Estado al 2026-12-29: R1–R4 están corregidas y cubiertas por `scripts/ux-block1.test.ts`.

### M4. Bloque 1 de UX y estado del calendario (P1)

Archivo principal: `scripts/ux-block1.test.ts`.

| Cambio | Comprobaciones |
| --- | --- |
| Tarea opcional | El esquema de `timetrack_log_time` solo exige proyecto y fecha. MCP, `POST /api/entries` y `POST /api/calendar/confirm` usan una sola tarea `General` por proyecto, sin responsable y sin estimado, incluso con llamadas concurrentes. Reutilizan una `General` existente sin modificarla. Editar una entrada y quitar la tarea también usa `General`. |
| Sin estimado predeterminado | Web, Calendar, Admin, importación JSON/CSV y MCP dejan la estimación en NULL. Se conservan los estimados explícitos, incluido 0, y los de tareas existentes. La migración `0005` conserva tareas y entradas anteriores. |
| Atomicidad | Tarea nueva, archivada, existente sin asignar y `General`: período cerrado, cruce de horario, fecha u hora inválida y falta de permiso no dejan tareas ni reglas. Un fallo de escritura en D1 revierte todo el lote en web, Calendar y MCP. |
| Rango de Calendar | `days_back` y `days_ahead` en 0 devuelven solo hoy; valores omitidos o no numéricos usan 7; negativos quedan en 0 y el máximo es 31. |
| Confianza | Web y MCP devuelven los mismos `matchSource` y `confidence`: historial exacto y coincidencia exacta = `high`; prefijo del historial = `medium`; sugerencia = `medium` o `low`; sin coincidencia = sin confianza. También en `scripts/calendar-parser.test.ts`. |
| `dry_run` | Devuelve proyecto, tarea existente o por crear, inicio, fin, duración y estado de cierre. No escribe tareas, entradas, reglas ni `last_used_at`. Un valor que no es booleano se rechaza. |
| Eventos descartados | `POST /api/calendar/discarded` y `DELETE /api/calendar/discarded` requieren sesión y afectan solo al usuario actual. Descartar es idempotente; restaurar uno o todos persiste. Los descartes locales anteriores se migran una vez al iniciar sesión. |
| Última sincronización | `GET /api/calendar/suggestions` guarda la hora solo si la sincronización web termina bien. `GET /api/bootstrap` y `GET /api/calendar/state` la recuperan en otra sesión sin volver a sincronizar. Se prueban las etiquetas relativas y el aviso después de 24 horas. |

Pruebas manuales de interfaz:

- En Google Calendar, descartar todos los eventos: aparece, por ejemplo, **2 eventos: 2 descartados, 0 ya registrados**. **Mostrar descartados (N)** muestra cada evento con **Restaurar**, y **Restaurar todos** los recupera.
- La cabecera y el aviso de Mi Semana muestran **Última sincronización: hace 2 h**. Si pasaron más de 24 horas o nunca se sincronizó, muestran un aviso con **Sincronizar ahora**.
- Una tarea sin estimación muestra **Sin estimado** y conserva **Reg: Xh**.

`scripts/mcp.test.mjs` también comprueba la tarea `General`, la ausencia de estimado, `dry_run` y el fallo por cruce de horario; acepta `TIMETRACK_TEST_URL` y `TIMETRACK_TEST_PERSIST`.

### M5. Bloque 2 de UX: confirmar desde el calendario (P1)

Archivo principal: `scripts/ux-block2.test.ts` (D1 en memoria, Google Calendar simulado). Comando: `npm run test:ux-block2`.

| Cambio | Comprobaciones |
| --- | --- |
| Migración `0007` | Aditiva: crea `calendar_admin_prefix_rules` y `calendar_user_contains_rules` vacías. Entradas, reglas aprendidas y tareas existentes quedan iguales; `PRAGMA foreign_key_check` sin errores. |
| Vista por día | `GET /api/calendar/suggestions` y `GET /api/calendar/state` devuelven también los eventos ya registrados, con `status` `registered`, `discarded`, `locked`, `unmatched` o `pending`, `durationMinutes` y `registered: {entryId, hours, project, task}`. Orden: más reciente primero. |
| Confirmar día / semana | `POST /api/calendar/confirm-batch` con `events: [{eventId, projectId?, taskId?}]` o `eventIds`. Registra los pendientes con proyecto (`General` si no hay tarea), respeta el proyecto elegido y omite ya registrados, descartados, sin proyecto, bloqueados y cruces. Devuelve `summary`, por ejemplo "Registrados 2 · Omitidos 1 sin proyecto · 1 descartado". `dryRun` no escribe. |
| Idempotencia | Repetir el mismo lote, confirmar uno a uno un evento ya registrado o repetir por MCP no crea otra entrada: índice único `(user_id, calendar_event_id)` y comprobación previa por evento. Cada evento se escribe en su propio lote de D1. |
| MCP | `timetrack_get_calendar_events` incluye `calendar_event_id` y `registered: {entry_id, hours, project, task} | null`. Nueva herramienta `timetrack_confirm_events` con `event_ids` o `selections`, `days_back`, `days_ahead` y `dry_run`. `timetrack_log_time` acepta `calendar_event_id`; si ya existe un registro de ese usuario con ese id devuelve el existente con `already_registered: true` sin escribir. |
| Reglas de prefijo de Admin | `/api/admin/calendar-prefix-rules` (GET, POST, PUT, DELETE) solo para Admin (empleado 403, sin sesión 401). Prefijo duplicado 409, proyecto inexistente 400. |
| Mis reglas | `/api/calendar/my-rules` lista reglas aprendidas y propias (`contains`), permite agregar, editar (incluido cambiar tipo) y eliminar solo las del usuario. |
| Prioridad de matching | Historial exacto del usuario > regla propia "contiene" > coincidencia exacta del catálogo > regla de prefijo de Admin (confianza alta) > historial normalizado (confianza media) > prefijo del historial > puntaje por palabras clave > sin coincidencia. |
| Historial normalizado | "Validaciones SEO (conexiones y accesos)" coincide con la regla aprendida "validaciones seo" o con descripciones/tareas de entradas anteriores del mismo usuario, hacia TIF-GENERAL, confianza media. Sin ese historial sigue sin coincidencia. Se ignoran sufijos entre paréntesis, puntuación y tildes. |

Pruebas manuales de interfaz (Worker local con D1 aislada):

- Google Calendar agrupa por día, semana más reciente primero, con **Confirmar semana** arriba y **Confirmar día** por día.
- **Confirmar día** muestra el resumen y las filas pasan a **Registrado** con horas, proyecto y tarea. **Confirmar semana** registra el resto de pendientes con proyecto.
- Repetir **Confirmar semana** o recargar no duplica; el resumen indica los ya registrados, bloqueados y descartados.
- **Mostrar descartados** sigue mostrando **Descartado** con **Restaurar**.
- Admin agrega, edita y elimina una regla "ATT -" en Configuración. Cada usuario ve, agrega, edita y elimina reglas en **Mis reglas**.

## 7. Pruebas E2E (por ejemplo, Playwright)

Propuesta: Playwright contra el Worker local que sirve `dist/`, con una D1 temporal. Contextos de navegador separados por usuario, zona `America/Bogota` y captura de traza solo si falla. Agregar `test-results/` y `playwright-report/` a `.gitignore`.

- **E1 (P0):** iniciar sesión, cerrar sesión y volver a entrar con otro usuario; no quedan datos del anterior en pantalla. En modo producción no se puede entrar como demo/Admin.
- **E2 (P0):** usuario nuevo ve sus vistas vacías; elige un proyecto del catálogo completo y registra horas; la tarea aparece en su vista. Otro usuario no la ve.
- **E3 (P1):** sincronizar Calendar, corregir una sugerencia, confirmar y comprobar que sincronizar de nuevo ya no la muestra; un evento similar usa la sugerencia aprendida. Un evento ambiguo queda sin proyecto. Descartar otro evento y recargar.
- **E4 (P1):** Kanban entre **Por hacer**, **En progreso** y **Terminadas** con ratón, teclado y pulsación larga en móvil. Recargar y comprobar persistencia. El selector de estado hace el mismo cambio.
- **E5 (P1):** interceptar `PATCH /api/tasks/:id` con 403, 404, 500 y con fallo de red: la tarjeta vuelve a su columna y aparece un mensaje de error (`src/data/store.ts:442-485`).
- **E6 (P2):** soltar en la misma columna, fuera del tablero o cancelar con Escape no envía cambios. **Medir**, **Eliminar** y el selector no inician un arrastre. Una tarea sin permiso no se puede arrastrar.
- **E7 (P2):** eliminar una tarea con y sin horas mediante el diálogo de confirmación; cancelar no elimina nada.
- **E7a (P1):** reordenar dentro de **Por hacer**, **En progreso** y **Terminadas** con ratón hacia arriba y hacia abajo; las demás tarjetas se desplazan con una transición. Repetir con pulsación larga en móvil y con teclado (espacio, flechas arriba/abajo, espacio). Recargar y comprobar que el orden persiste para ese usuario.
- **E7b (P1):** mover una tarjeta a otra columna y soltarla al inicio, entre dos tarjetas, al final y en una columna vacía. Con teclado, usar flechas izquierda/derecha para cambiar de columna y arriba/abajo para elegir posición. El cambio de estado usa `PATCH /api/tasks/:id` y el orden usa `PUT /api/tasks/order`.
- **E7c (P1):** interceptar `PUT /api/tasks/order` con 403, 500 o fallo de red: la UI muestra primero el cambio, luego restaura el orden anterior y muestra un mensaje de error. Si falla `PATCH` al cambiar de columna, restaurar columna y orden sin enviar el orden. Si `PATCH` funciona y falla el guardado del orden, conservar el estado ya guardado, restaurar el orden y avisar. Hacer varios reordenamientos rápidos y comprobar que se guardan en secuencia.
- **E8 (P1):**- **E8 (P1):** mostrar el error de período cerrado en la UI sin crear la entrada.
- **E9 (P1):** crear un token en **Agentes / MCP**, copiarlo, recargar y comprobar que ya no se muestra; revocarlo y comprobar que `/mcp` devuelve 401.
- **E10 (P2):** Admin importa catálogo y descarga CSV; un empleado no ve acciones de administración.
- **E11 (P1):** un evento y una tarea con texto similar a HTML se muestran como texto literal en Calendar, Kanban y reportes.

## 8. CI mínimo propuesto

Crear `.github/workflows/ci.yml` para pull requests y para `main`. No necesita secretos ni despliega nada. Preferir `npm ci --legacy-peer-deps`, que respeta `package-lock.json`; si el lock no lo permite, la alternativa es `npm install --legacy-peer-deps`. Resolver después el conflicto de dependencias para quitar la opción.

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    env:
      CI: "true"
      WRANGLER_SEND_METRICS: "false"
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci --legacy-peer-deps
      - run: npm run lint
      - run: npm run build
      - run: npm run test:calendar
      - name: Preparar Worker local
        run: |
          printf 'SESSION_SECRET=%s\nENVIRONMENT=development\n' "$(openssl rand -hex 32)" > .dev.vars
          npx wrangler d1 migrations apply timetrack-tif-db --local --env=""
          npx wrangler dev --local --env="" --ip 127.0.0.1 --port 8799 > worker.log 2>&1 &
          for i in $(seq 1 60); do
            curl -fsS http://127.0.0.1:8799/api/health && exit 0
            sleep 1
          done
          cat worker.log
          exit 1
      - run: SMOKE_SPAWN_WORKER=0 SMOKE_BASE_URL=http://127.0.0.1:8799 npm run test:smoke
      - run: node scripts/mcp.test.mjs
      - run: npm audit --omit=dev --audit-level=high
```

- Comprobar al crear el workflow que `.dev.vars` activa `ENVIRONMENT=development` y que los comandos D1 del smoke y de MCP apuntan a la misma base local. Cuando exista un directorio aislado, usarlo en todos los pasos.
- Agregar las suites nuevas en el mismo trabajo. Los E2E pueden ir en un trabajo aparte con `npx playwright install --with-deps chromium`; empezar con los flujos P0 y P1.
- Agregar una comprobación con un Worker en `production` para dev-login.
- Marcar CI como obligatorio para los PRs. No ejecutar PRs de forks con secretos y no desplegar desde este workflow.

## 9. Orden de trabajo sugerido

1. Endurecer los scripts existentes y montar el CI mínimo.
2. Escribir P0: autenticación, permisos, cierre de período y tokens MCP.
3. Escribir P1 junto con las regresiones R1–R4.
4. Agregar E2E y los casos P2.
5. Ejecutar todo antes de la [auditoría de seguridad final](./security-audit-checklist.md).

## Registros anteriores sin calendar_event_id

Si un usuario ya tiene una entrada sin `calendar_event_id` en la misma fecha, el evento se considera registrado cuando coinciden inicio y fin, se cruzan al menos un 80 %, empiezan con un máximo de 5 minutos de diferencia y se cruzan, o tienen el mismo título normalizado. Cada entrada se asocia a un solo evento. La vista por día y `timetrack_get_calendar_events` lo muestran como registrado; `confirm-batch`, la confirmación individual, `timetrack_confirm_events` y `timetrack_log_time` con `calendar_event_id` lo omiten e informan `matched_legacy`.

Para vincular esas entradas de forma permanente existe `scripts/calendar-backfill.ts` y `POST /api/admin/calendar-backfill` (solo admin). Ambos simulan por defecto. Solo escriben coincidencias únicas y seguras en entradas con `calendar_event_id` NULL, sin cambiar horas, proyecto ni tarea y sin borrar registros. Antes de aplicar en remoto hay que tomar un bookmark de D1 Time Travel.

```bash
node --import tsx scripts/calendar-backfill.ts --remote --user persona@example.com
node --import tsx scripts/calendar-backfill.ts --remote --user persona@example.com --apply --bookmark <bookmark>
```

Pruebas: `npm run test:calendar-legacy`.

## Bloque 3: cierre de períodos y apertura temporal

Mi Semana y Google Calendar muestran un aviso con los días abiertos y los bloqueados, y el encabezado muestra un aviso breve. Un día sigue abierto hasta el final de la fecha más `lockDays`, en hora de Bogotá.

Un empleado usa **Pedir apertura al Admin** para un día o un rango de hasta 31 días, con motivo opcional. La solicitud se guarda en `period_unlock_requests` (migración `0008`) y no envía correo. El Admin la aprueba desde **Configuración**, eligiendo entre 1 y 720 horas (48 por defecto), o la rechaza con una nota. La aprobación solo abre esas fechas para ese usuario hasta su vencimiento y no modifica `lockDays`.

API: `GET` y `POST /api/unlock-requests`; para admins, `GET /api/admin/unlock-requests` y `POST /api/admin/unlock-requests/:id/decision`.

MCP: `timetrack_get_week_summary` y `timetrack_get_calendar_events` aceptan `include_lock_status: true` para devolver el estado de cada día y los días restantes. MCP no permite aprobar solicitudes.

Pruebas: `npm run test:ux-block3`.

## Bloque 4: hoja de horas, tablero y temporizador

**Hoja de horas** muestra de lunes a domingo las filas por proyecto y tarea. Las celdas permiten crear o cambiar horas; si una celda tiene varios registros, cada uno se abre por separado. La meta común es **weeklyGoalHours**, inicialmente 43 horas, editable por un Admin. Se reparte entre lunes y viernes. Los festivos de Colombia y los eventos de todo el día fuera de la oficina reducen las horas esperadas.

El tablero muestra horas registradas frente a estimadas, en rojo si se supera el estimado. Al registrar horas en una tarea sin responsable, esta se asigna al usuario. La migración **0009** agrega la meta y los disparadores de asignación automática.

API: **GET /api/timesheet**, **GET /api/task-hours** y, para admins, **POST /api/admin/task-assignment-backfill**, que solo simula salvo con **dryRun: false**. Solo asigna tareas en las que una única persona activa registró horas.

Cada usuario tiene un solo temporizador, visible en el encabezado. Iniciar otra tarea guarda el tiempo anterior y cambia a la nueva.

MCP: **timetrack_confirm_events** busca directamente por id los eventos que no están en el rango predeterminado y acepta **date_from** y **date_to** opcionales.

Pruebas: **npm run test:ux-block4**.

Si no se indican ids ni selecciones y se envían date_from y date_to, timetrack_confirm_events confirma los eventos pendientes de ese rango (máximo 31 días) con las reglas de Confirmar semana. También admite dry_run.
