# Lista de auditoría de seguridad final

Estado: pendiente. Hacer esta auditoría **al final**, antes de publicar en `timetrack.tifagency.com`, sobre el commit candidato. Las referencias corresponden a `1e46cdb` (2026-12-29); volver a ubicarlas si el código cambió.

Los puntos **Por verificar (to verify)** son observaciones de una lectura del código, no vulnerabilidades confirmadas. No se corrigió nada al escribir este documento. Auditar en local o en staging con cuentas de prueba. Ver también el [plan de pruebas](./testing-plan.md).

Para cada punto registrar: resultado (correcto / hallazgo / no aplica), evidencia sin secretos y responsable. Un hallazgo crítico o alto bloquea la salida; los demás requieren corrección o aceptación explícita de Felipe.

## 1. Google Workspace OAuth

- [ ] Revisar el flujo completo en `worker/routes/auth.ts` y `worker/lib/google.ts`. Hoy el inicio genera `state` aleatorio, lo guarda 10 minutos en `tt_oauth_state` (`HttpOnly`, `Secure`, `SameSite=Lax`) y lo borra tras un callback correcto (`worker/routes/auth.ts:24-43`, `worker/routes/auth.ts:120-129`).
- [ ] **Por verificar (to verify):** no se usa PKCE: la autorización y el intercambio del código no envían `code_challenge` ni `code_verifier` (`worker/lib/google.ts:17-48`). Evaluar agregarlo aunque el cliente sea confidencial.
- [ ] **Por verificar (to verify):** en callbacks fallidos la cookie de `state` no se elimina de inmediato (`worker/routes/auth.ts:41-57`, `worker/routes/auth.ts:132-134`); expira a los 10 minutos. Comprobar que un código usado no pueda repetirse.
- [ ] Redirect URI: sale de `GOOGLE_REDIRECT_URI` en ambos lados (`worker/lib/google.ts:20`, `worker/lib/google.ts:44`). Confirmar coincidencia exacta con Google Cloud y que no haya redirecciones abiertas. Separar clientes OAuth de staging y producción si es posible.
- [ ] **Por verificar (to verify):** el dominio se valida solo por el sufijo del correo (`worker/routes/auth.ts:57-65`). No se solicita `hd` ni se comprueban `hd`, `email_verified` o el id_token. Validar en el servidor que `hd = theideasfactory.com.co` y que el correo esté verificado.
- [ ] **Por verificar (to verify):** `app_settings.allowedDomain` prevalece sobre `ALLOWED_DOMAIN`, y si ambos quedan vacíos se omite el filtro (`worker/routes/auth.ts:60-65`). Un Admin puede cambiar ese dominio sin validación de formato (`worker/routes/admin.ts:169-173`). Comprobar que falle de forma cerrada.
- [ ] **Por verificar (to verify):** los usuarios se identifican por correo y el login sobrescribe `google_sub` sin comparar el valor anterior (`worker/routes/auth.ts:68-72`, `worker/routes/auth.ts:84-87`).
- [ ] **Por verificar (to verify):** el callback no comprueba si el usuario está inactivo antes de actualizar sus tokens de Google y emitir una cookie (`worker/routes/auth.ts:68-130`). Las solicitudes posteriores sí rechazan usuarios inactivos (`worker/lib/session.ts:61`).
- [ ] Tokens de Google: acceso y refresh se guardan cifrados con AES-GCM e IV aleatorio (`worker/lib/crypto.ts:5-43`, `migrations/0001_init.sql`). La clave se deriva con SHA-256 de `SESSION_SECRET`. Definir rotación y separación de claves; rotar `SESSION_SECRET` hoy impide descifrar los tokens existentes.
- [ ] **Por verificar (to verify):** no se encontró validación de que `SESSION_SECRET` exista y sea robusto antes de derivar la clave (`worker/lib/crypto.ts:5-12`). Si falta, el login debería fallar de forma segura.
- [ ] **Por verificar (to verify):** ni el logout ni la desactivación de un usuario borran o revocan los tokens de Google (`worker/routes/auth.ts:157-165`, `worker/routes/admin.ts:329-338`).
- [ ] Confirmar que ninguna respuesta de API ni el navegador expongan tokens de Google guardados. Revisar la diferencia entre el Worker, que guarda tokens cifrados, y la regla de `AGENTS.md` sobre `cachedAccessToken` en memoria.
- [ ] Scopes: `openid`, `email`, `profile`, `calendar.readonly` y `spreadsheets` (`worker/lib/google.ts:9-15`). Evaluar un scope más restringido para Sheets. `POST /api/calendar/events` intenta crear eventos (`worker/routes/sheets.ts:51-93`) aunque el scope de Calendar es de solo lectura; decidir si esa ruta sigue siendo necesaria.
- [ ] **Google OAuth consent:** confirmar en Google Cloud Console que el público sea **Internal**, limitado a la organización Workspace de `theideasfactory.com.co`. Revisar dominios autorizados, URIs de redirección y restricciones de APIs de Workspace.
- [ ] Revisar si el código heredado de Firebase y Google en el frontend (`src/services/googleAuth.ts`, `src/services/googleWorkspace.ts`, `firebase-applet-config.json`) sigue activo. Restringir la clave de cliente de Firebase por dominio y API.

## 2. Cookies de sesión

- [ ] `tt_session` usa `HttpOnly`, `SameSite=Lax`, `Path=/` y `Secure` cuando `ENVIRONMENT=production` (`worker/lib/session.ts:25-38`). Confirmar los atributos reales en staging y producción. Evaluar el prefijo `__Host-`.
- [ ] La sesión es un valor aleatorio de 32 bytes; D1 guarda solo su SHA-256 (`worker/lib/session.ts:9-23`).
- [ ] **Por verificar (to verify):** cada login crea una sesión nueva, pero no elimina la sesión anterior del mismo navegador (`worker/lib/session.ts:9-23`, `worker/routes/auth.ts:119`). Comprobar la rotación al volver a iniciar sesión y tras cambios de rol.
- [ ] La sesión dura 14 días fijos, sin vencimiento por inactividad (`worker/lib/session.ts:7`). Decidir si es adecuado y si hace falta cerrar todas las sesiones de un usuario.
- [ ] Logout elimina la sesión actual en D1 y limpia la cookie.
- [ ] **Roles:** el rol guardado se actualiza desde `ADMIN_EMAILS` en el siguiente login (`worker/routes/auth.ts:67`, `worker/lib/session.ts:53-62`). **Por verificar (to verify):** quitar un correo de `ADMIN_EMAILS` no retira el rol de inmediato a una sesión activa. Además, un rol asignado manualmente en Admin (`worker/routes/admin.ts:317-327`) se sobrescribe en el siguiente login. Si `ADMIN_EMAILS` está vacío se usa `digital@theideasfactory.com.co` (`worker/lib/session.ts:73-78`).
- [ ] `SESSION_SECRET`: aleatorio, largo, distinto entre local, staging y producción, almacenado solo como secreto de Worker. Documentar el proceso de rotación.

## 3. Dev-login y `ENVIRONMENT`

- [ ] `POST /api/auth/dev-login` devuelve 404 con `ENVIRONMENT=production` (`worker/routes/auth.ts:167-170`). Comprobarlo en cada URL publicada, incluida la de `workers.dev` y cualquier preview.
- [ ] **Por verificar (to verify):** el `wrangler.toml` versionado define `ENVIRONMENT = "development"` en el nivel superior (`wrangler.toml:17-20`, versión de Git); staging funciona con cambios locales sin versionar. Un despliegue desde un checkout limpio o desde CI podría publicar dev-login activo y cookies sin `Secure`.
- [ ] **Por verificar (to verify):** dev-login solo se bloquea cuando el valor es exactamente `production` (`worker/routes/auth.ts:168`). Si `ENVIRONMENT` falta o tiene otro valor, queda habilitado. Este endpoint permite entrar como cualquier correo, incluido Admin si el cuerpo está vacío, sin comprobar dominio ni estado activo (`worker/routes/auth.ts:171-227`). El modo demo del frontend lo usa como Admin (`src/data/store.ts:203-210`).
- [ ] **Por verificar (to verify):** `[env.production]` solo define `ENVIRONMENT` (`wrangler.toml:22-29`). Las variables no se heredan entre entornos de Wrangler; verificar `ALLOWED_DOMAIN`, `ADMIN_EMAILS`, bindings y secretos al desplegar con `--env production`.
- [ ] Revisar que ningún `.dev.vars` ni override altere el despliegue.

## 4. Autorización e IDOR en todas las rutas

Recorrer `worker/app.ts` y cada archivo de `worker/routes/`. Probar cada ruta sin sesión (401), como empleado A sobre datos de A, como A sobre datos de B y como Admin. Agregar a esta lista cualquier ruta nueva.

| Área | Rutas | Comprobaciones |
| --- | --- | --- |
| Salud y auth | `GET /api/health`, `/api/auth/google`, `/google/callback`, `/me`, `/logout`, `/dev-login` | Solo las rutas previstas son públicas; `/me` no devuelve datos sensibles. |
| Bootstrap | `GET /api/bootstrap`, `GET /api/catalog` | Entradas y temporizador propios para empleados. El catálogo completo se entrega para los selectores. |
| Entradas | `GET /api/entries`, `POST /api/entries`, `PATCH /api/entries/:id`, `DELETE /api/entries/:id` | `worker/routes/entries.ts` limita lecturas y escrituras al dueño o Admin. Probar `userId` de otro usuario. |
| Temporizador | `POST /api/timer/start`, `POST /api/timer/stop` | Solo afecta al usuario de la sesión; validar proyecto y tarea. |
| Tareas | `POST /api/tasks`, `PATCH /api/tasks/:id`, `DELETE /api/tasks/:id`, `/api/admin/tasks...` | Permisos de estado, asignación y borrado/archivado. |
| Calendar | `GET /api/calendar/suggestions`, `GET /api/calendar/state`, `POST /api/calendar/discarded`, `DELETE /api/calendar/discarded`, `POST /api/calendar/confirm`, `POST /api/calendar/events` | Solo el calendario del usuario; reglas aprendidas, descartes y copia de la última sincronización aislados por usuario. |
| Tokens | `GET /api/tokens`, `POST /api/tokens`, `DELETE /api/tokens/:id` | Cada usuario lista y revoca solo los suyos. |
| Admin | Todas las `/api/admin/*` de `worker/routes/admin.ts` | El middleware de `worker/routes/admin.ts:10` exige Admin en la ruta montada, incluidas variantes con barra final o codificación. |
| Reportes y Sheets | `GET /api/reports/summary`, `GET /api/reports/export.csv`, `POST /api/reports/export-sheets`, `POST /api/sheets/preview` | Exportar datos de otro usuario solo como Admin; Sheets usa el token del solicitante. |
| MCP | `POST /mcp`, `POST /mcp/` | Las seis herramientas actúan como el dueño del token. |

Puntos específicos:

- [ ] La separación de Home, Tareas y Proyectos se hace en el frontend (`src/App.tsx:1380-1416`). `/api/bootstrap` entrega a cualquier usuario activo todos los proyectos y tareas activos, y el nombre, correo, avatar y rol de todos los usuarios activos (`worker/routes/bootstrap.ts:19-52`, `worker/routes/bootstrap.ts:90-92`). **Por verificar (to verify):** confirmar que esa exposición del catálogo y del directorio es aceptable.
- [ ] **Por verificar (to verify):** `POST /api/tasks` permite que cualquier empleado se asigne una tarea existente sin asignar o reactivar una archivada (`worker/routes/calendar.ts:299-326`); MCP hace algo similar (`worker/mcp.ts:308-322`). Decidir si es el comportamiento deseado.
- [ ] **Por verificar (to verify):** confirmar un evento de Calendar confía en el `eventId`, título y horario enviados por el cliente, sin consultar el evento en Google (`worker/routes/calendar.ts:170-263`). El usuario se toma de la sesión.
- [ ] **Por verificar (to verify):** entrada manual, confirmación de Calendar y temporizador no comprueban que la tarea pertenezca al proyecto indicado (`worker/routes/entries.ts:138-157`, `worker/routes/entries.ts:225-240`, `worker/routes/calendar.ts:235-253`, `worker/routes/timer.ts:16-40`). MCP sí lo comprueba para `task_id` (`worker/mcp.ts:368-374`).
- [ ] **Por verificar (to verify):** borrar una tarea no considera referencias de `calendar_match_rules` (`worker/routes/calendar.ts:367-378`).
- [ ] El cierre de período (`lockDays`, 5 por defecto, Admin exento) se aplica en todas las escrituras: entradas, Calendar, temporizador y MCP.
- [ ] Registrar en una auditoría interna los cambios de Admin sobre usuarios, roles y configuración.

## 5. MCP y tokens personales

- [ ] **Entropía:** `tt_live_` + 16 bytes de `crypto.getRandomValues` (128 bits) (`worker/routes/tokens.ts:8-13`, `worker/routes/tokens.ts:49`). Se muestra solo al crearlo.
- [ ] **Hash:** D1 guarda SHA-256 y un prefijo corto de 4 caracteres hexadecimales aleatorios (`worker/routes/tokens.ts:50-57`). `GET /api/tokens` no devuelve token ni hash. SHA-256 sin sal es razonable para tokens aleatorios de alta entropía.
- [ ] **Autenticación:** solo `Authorization: Bearer`; rechaza tokens revocados y usuarios inactivos (`worker/mcp.ts:129-150`).
- [ ] **Revocación:** solo el dueño puede revocar; el efecto es inmediato (`worker/routes/tokens.ts:68-87`). Definir si Admin puede revocar tokens de un empleado que sale de la empresa.
- [ ] **Por verificar (to verify):** los tokens no tienen fecha de vencimiento ni scopes de solo lectura (`migrations/0002_match_rules_and_mcp_tokens.sql:18-29`), y no hay límite en la cantidad que crea un usuario. El logout no revoca tokens MCP.
- [ ] **Por verificar (to verify):** no se encontró rate limiting en `/mcp`, en la creación de tokens, en OAuth ni en dev-login. Agregar límites por token, usuario e IP en Cloudflare y probar la respuesta.
- [ ] **last_used:** cada autenticación válida escribe `last_used_at` (`worker/mcp.ts:146-148`). Revisar el volumen de escrituras en D1 y que la UI muestre el último uso correctamente.
- [ ] **Por verificar (to verify):** la respuesta que contiene el token recién creado no define `Cache-Control: no-store` (`worker/routes/tokens.ts:59-65`).
- [ ] **Por verificar (to verify):** los errores internos de herramientas se devuelven con el mensaje original (`worker/mcp.ts:578-581`); comprobar que no revelen detalles de D1.
- [ ] El contenido de títulos de Calendar llega al agente mediante MCP. Considerar instrucciones maliciosas dentro de invitaciones de terceros y confirmar que el agente pida aprobación antes de registrar horas.
- [ ] Límites de tamaño del cuerpo y validación de tipos en los argumentos JSON-RPC.

## 6. CORS

- [ ] **Por verificar (to verify):** `/mcp` responde `Access-Control-Allow-Origin: *` a cualquier origen (`worker/mcp.ts:19-29`, `worker/mcp.ts:523-528`). No permite credenciales con cookie y exige Bearer. Evaluar restringirlo a los orígenes necesarios y rechazar cabeceras `Origin` inesperadas, como recomienda la especificación de MCP.
- [ ] `/api` no configura CORS en `worker/app.ts`; el frontend usa el mismo origen. Confirmar en las respuestas reales que ningún otro origen recibe permisos, tampoco por reglas de Cloudflare.
- [ ] Vite permite todos los hosts y escucha en `0.0.0.0` en desarrollo (`vite.config.ts`, `package.json`); no exponer ese servidor.

## 7. CSRF

- [ ] La cookie `SameSite=Lax` reduce el envío entre sitios, pero no protege frente a otros subdominios del mismo sitio.
- [ ] **Por verificar (to verify):** no se encontró validación de `Origin`, `Sec-Fetch-Site`, token CSRF ni tipo de contenido obligatorio en las rutas de escritura (`worker/app.ts`, `worker/middleware/auth.ts`). Revisar todos los POST, PATCH y DELETE, incluidos logout, creación de tokens y las rutas que aceptan JSON o texto. `POST /api/admin/import-catalog` acepta `text/csv` y `text/plain` (`worker/routes/admin.ts:111-116`).
- [ ] Confirmar que ninguna ruta GET modifica datos, salvo el inicio y callback de OAuth.
- [ ] `/mcp` no acepta la cookie de sesión, lo que evita CSRF con cookies en ese endpoint; mantener esa separación.

## 8. Validación de entradas y SQL

- [ ] Las consultas revisadas usan `D1.prepare(...).bind(...)`. Las partes dinámicas de `worker/routes/tasks.ts:18-21` y `worker/routes/tasks.ts:37-103` provienen de una lista fija de campos; `worker/routes/bootstrap.ts:56-59` y `worker/routes/reports.ts:20-39` eligen entre consultas fijas. Mantener esta regla en código nuevo.
- [ ] **Por verificar (to verify):** muchas rutas hacen `c.req.json()` con un tipo de TypeScript, que no valida en runtime. Enviar tipos incorrectos, `null`, arreglos y textos muy largos y comprobar que respondan con 4xx controlados.
- [ ] **Por verificar (to verify):** las fechas y horas se validan poco. `entryTimesToIso` eleva cualquier duración menor a 60 segundos (`worker/lib/mappers.ts:107-118`); MCP solo comprueba formato (`worker/mcp.ts:348-399`). Probar fechas imposibles y horas fuera de rango, y si una fecha inválida afecta el cierre de período.
- [ ] **Por verificar (to verify):** `POST /api/tasks` guarda `status` y `estimatedHours` sin la validación que sí tiene el PATCH (`worker/routes/calendar.ts:334-341`). Lo mismo aplica a varias rutas de Admin (`worker/routes/admin.ts:163-176`, `worker/routes/admin.ts:234-285`).
- [ ] **Por verificar (to verify):** `POST /api/sheets/preview` inserta `spreadsheetId` en la URL de Google sin validar su formato ni codificarlo (`worker/routes/sheets.ts:15-33`). El host sigue siendo Google; validar que el id tenga solo caracteres permitidos.
- [ ] Limitar el tamaño de importaciones, notas y listas. Revisar límites de CSV y qué ocurre si una importación falla a mitad de camino (`worker/routes/admin.ts:128-153`).
- [ ] **Por verificar (to verify):** el CSV exportado no neutraliza celdas que una hoja de cálculo pueda interpretar como fórmulas y solo entrecomilla la nota (`worker/routes/reports.ts:126-137`). La exportación a Sheets usa `RAW` (`worker/lib/google.ts:209`).

## 9. XSS

- [ ] React escapa el texto por defecto. En esta lectura no se encontró `dangerouslySetInnerHTML` ni asignaciones a `innerHTML` en `src/`. Volver a comprobarlo en el commit final.
- [ ] Probar títulos de eventos de Calendar, nombres de tareas, proyectos, clientes, usuarios, notas y nombres de tokens con caracteres HTML en todas las vistas, incluida la tarjeta que se arrastra en Kanban.
- [ ] Revisar enlaces y URLs de imágenes (`avatar_url`, enlaces a Sheets) para aceptar solo HTTPS.
- [ ] El parámetro `auth_error` de la URL no debe insertarse como HTML.

## 10. Cabeceras de seguridad y CSP

- [ ] **Por verificar (to verify):** no se encontraron cabeceras de seguridad en `worker/index.ts` ni en `index.html`; tampoco existe `public/_headers`. Las cabeceras solo existirían si se agregan en Cloudflare.
- [ ] Configurar y comprobar en la SPA, `/api` y `/mcp`: `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` y protección contra iframes (`frame-ancestors`). Considerar el uso previo en iframes si todavía hace falta.
- [ ] CSP debe permitir únicamente lo necesario para Google y, si sigue en uso, Firebase. Probar primero en modo report-only.
- [ ] Respuestas autenticadas de `/api` con datos personales: `Cache-Control: no-store`.
- [ ] Forzar HTTPS en el dominio final.

## 11. Secretos en Wrangler y Git

- [ ] `SESSION_SECRET`, `GOOGLE_CLIENT_SECRET` y tokens de despliegue se configuran con `wrangler secret put` o el panel de Cloudflare, nunca en `[vars]`.
- [ ] `.gitignore` excluye `.env*` y `.dev.vars`, salvo `.env.example`. Revisar `.dev.vars.example` y `.env.example`: solo deben contener marcadores.
- [ ] Buscar secretos en el árbol actual y en todo el historial de Git con una herramienta de detección. No incluir resultados sensibles en issues o logs; si aparece uno, rotarlo.
- [ ] Antes de desplegar, versionar una configuración de producción reproducible sin secretos. No subir los ajustes locales de staging junto con otros cambios.
- [ ] El bundle `dist/` y sus mapas de código no deben contener secretos; no usar variables `VITE_*` para valores privados.
- [ ] Confirmar que `.git/config` no guarde tokens ni cabeceras de autorización y que CI no los imprima.
- [ ] **Token de API de Cloudflare:** revisar en Cloudflare los permisos reales del token usado para desplegar (`TIMETRACK_CF_API_TOKEN`). Debe limitarse a la cuenta correspondiente, al Worker y la base D1 de TimeTrack, con vencimiento. Usar tokens distintos para staging y producción si se puede, y separar el permiso de dominios. Revocar tokens que ya no se usen.

## 12. Dependencias

- [ ] Ejecutar `npm audit` y `npm audit --omit=dev`; revisar y registrar cada vulnerabilidad alta o crítica con su corrección o mitigación.
- [ ] Resolver el conflicto que obliga a usar `npm install --legacy-peer-deps`. Instalar desde `package-lock.json`.
- [ ] Revisar dependencias heredadas que ya no se usen, como Firebase, y actualizar Hono, React, Vite y Wrangler.
- [ ] Activar Dependabot o una revisión periódica equivalente.

## 13. Logs y datos personales

- [ ] No se encontraron llamadas a `console.*` en `worker/`. Revisar de nuevo y comprobar los logs de Workers, observabilidad y Cloudflare.
- [ ] Los logs, errores y artefactos de CI no deben incluir cookies, tokens, códigos OAuth, títulos de eventos completos ni correos innecesarios. El callback redirige con parámetros de error en `worker/routes/auth.ts:42-65`; comprobar que esas URLs no conserven el código más tiempo del necesario.
- [ ] Revisar la configuración de observabilidad de Workers y quién tiene acceso a los logs.
- [ ] Los archivos CSV y las hojas de Google exportadas contienen nombres y horas de trabajo; comprobar que no se compartan públicamente.

## 14. Copias de seguridad de D1 y retención

- [ ] Definir si producción usa una base D1 separada de staging. **Por verificar (to verify):** el `wrangler.toml` versionado apunta al mismo nombre de base en ambos entornos (`wrangler.toml:11-15`, `wrangler.toml:25-29`).
- [ ] Antes de migrar producción, crear una exportación o registrar un punto de restauración de D1 Time Travel. Probar una restauración en otra base.
- [ ] Cifrar y restringir el acceso a exportaciones descargadas; borrarlas cuando termine su plazo.
- [ ] **Por verificar (to verify):** no se encontró limpieza periódica de sesiones vencidas, tokens revocados, reglas de `calendar_match_rules` ni tokens de Google de usuarios inactivos.
- [ ] Definir plazos de retención para entradas de tiempo, usuarios desactivados, sesiones, tokens MCP, reglas aprendidas y copias de seguridad, y cómo atender una solicitud de eliminación.
- [ ] Eliminar de producción los datos de prueba creados durante staging.

## 15. Salida a producción: `timetrack.tifagency.com`

- [ ] Cerrar los hallazgos bloqueantes de esta auditoría y registrar las excepciones aceptadas.
- [ ] CI en verde en el commit que se va a publicar, y ese commit disponible en GitHub.
- [ ] Decidir qué datos pasan de staging a producción y tomar copia de seguridad.
- [ ] Dejar preparada la configuración de producción reproducible: `ENVIRONMENT=production`, D1 correcta, `ALLOWED_DOMAIN=theideasfactory.com.co` y `ADMIN_EMAILS` revisado.
- [ ] Configurar los secretos de producción con valores propios de ese entorno.
- [ ] Confirmar el consentimiento OAuth **Internal** y registrar en Google Cloud el origen `https://timetrack.tifagency.com` y la URI exacta `https://timetrack.tifagency.com/api/auth/google/callback` (o la ruta configurada), ajustando `GOOGLE_REDIRECT_URI`.
- [ ] Aplicar las migraciones pendientes a la D1 de producción y desplegar el Worker.
- [ ] Conectar el dominio personalizado en Cloudflare. Crear el registro DNS de `timetrack.tifagency.com` en Hostinger **solo con autorización explícita de Felipe**.
- [ ] Verificar HTTPS, certificado, redirección desde HTTP y cabeceras de seguridad.
- [ ] Con una cuenta Admin y una de empleado: login con Google, Calendar, registro de horas, exportación, creación y revocación de token MCP, y logout.
- [ ] Comprobar que una cuenta externa no puede entrar y que dev-login devuelve 404 en el dominio final y en cualquier otra URL del mismo Worker.
- [ ] Decidir si se desactiva `workers.dev` para producción o si queda protegido igual que el dominio principal.
- [ ] Emitir tokens MCP nuevos para producción y revocar los de prueba de staging. Actualizar la conexión de los agentes.
- [ ] Dejar documentado cómo volver a la versión anterior del Worker y cómo restaurar D1. Monitorear errores después del lanzamiento.

## Registro de resultados

| Fecha | Commit | Auditor | Hallazgo | Severidad | Estado |
| --- | --- | --- | --- | --- | --- |
| | | | | | |
