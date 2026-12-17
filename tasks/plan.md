# Plan de implementación: Respuestas dinámicas con IA vía n8n

Spec: `spec/SPEC-respuestas-dinamicas.md` (V1, aprobada)
Rama: `feat/respuestas-dinamicas-ia` sobre `553bd17`

## Resumen

Agente n8n por cuenta de Instagram (URL + secreto propio). Las campañas que lo
activan piden a n8n el texto del DM y de la respuesta pública de cada
comentario; ante cualquier fallo se usa el texto fijo. Configuración, prueba de
conexión y resultados visibles en la UI.

## Decisiones

- **Agente en `InstagramAccount`, interruptor en `Automation`.** Aísla clientes:
  una campaña solo puede resolver el agente de su propia cuenta.
- **Cliente HTTP con `fetch` nativo + `node:crypto` para HMAC.** Sin dependencias nuevas.
- **Llamada a n8n antes de los envíos y resultado guardado en `DmLog`.** Los
  reintentos de BullMQ reutilizan el texto; nunca dos textos distintos ni dos llamadas.
- **Respaldo siempre al texto fijo**; la IA nunca bloquea un envío salvo `skip`.
- **Secreto cifrado con `ENCRYPTION_KEY`** reutilizando el helper existente de tokens.
- **Textos de UI en los 5 idiomas** (`lib/i18n/*.json`), como exige el proyecto.

## Tareas

### Fase 1: Base (sin cambios visibles)

**T1. Esquema y migración** — S
- `InstagramAccount`: `aiAgentEnabled`, `aiAgentWebhookUrl`, `aiAgentSecret`,
  `aiAgentLastError`, `aiAgentLastCheckedAt`. `Automation`: `aiReplyEnabled`,
  `aiWebhookUrlOverride`. `DmLog`: `aiStatus`, `aiDmText`, `aiPublicReplyText`,
  `aiError`. `DmStatus`: `SKIPPED_AI`.
- Acepta: migración aditiva; `npm run db:generate` y `tsc` limpios; pruebas existentes verdes.
- Archivos: `prisma/schema.prisma`, `prisma/migrations/<nueva>/migration.sql`.

**T2. Cliente del agente (`lib/ai-reply/`)** — S (TDD)
- `buildPayload`, `signBody` (HMAC-SHA256), `requestAiReply` (timeout 10 s),
  `parseAiReply` (valida tipos y límites 1000/300, `skip`, `reason`).
- Acepta: pruebas para firma, timeout, HTTP ≠ 2xx, JSON inválido, textos largos,
  `skip`, respuesta vacía → todas devuelven resultado tipado (`used | fallback | skip`), nunca lanzan.
- Archivos: `lib/ai-reply/client.ts`, `lib/ai-reply/types.ts`, `__tests__/ai-reply.test.ts`.

**T3. Resolver el agente de una campaña** — XS (TDD)
- `resolveAgent(automation, account)`: URL de la campaña si existe, si no la de
  la cuenta; secreto siempre de la cuenta; `null` si la cuenta no tiene agente activo.
- Acepta: prueba de aislamiento entre dos cuentas (criterio de éxito 7).
- Archivos: `lib/ai-reply/resolve.ts`, `__tests__/ai-reply.test.ts`.

### Checkpoint 1
- [ ] `npm run lint`, `npm run typecheck`, `npm test` verdes. Sin cambios de comportamiento.

### Fase 2: Worker

**T4. `processComment` usa la IA** — M (TDD)
- Si la campaña tiene IA y el agente resuelve: una llamada por (campaña,
  comentario), guardada en `DmLog` antes de enviar; reintentos leen lo guardado.
  `skip` → `SKIPPED_AI` y nada enviado. DM de IA pasa por el mismo render
  (`{username}`, enlaces, botones). Respuesta pública de IA reemplaza la lista fija.
- Acepta: pruebas en `dm-worker.test.ts` para usado / respaldo / skip / reintento
  sin segunda llamada; las pruebas existentes no cambian.
- Archivos: `lib/queue/dm-worker.ts`, `__tests__/dm-worker.test.ts`.

### Checkpoint 2
- [ ] Suite completa verde. Revisión contigo antes de la UI.

### Fase 3: UI y API

**T5. API del agente por cuenta** — M
- Guardar/activar/desactivar URL, generar y regenerar secreto (devuelto una
  sola vez), "Probar conexión" (`test: true`, no toca Instagram, guarda último
  error). Solo owner/admin; la cuenta debe ser del workspace.
- Acepta: pruebas de permisos (member rechazado, cuenta de otro workspace
  rechazada) y de validación `https://`.
- Archivos: `app/api/instagram/accounts/[id]/ai-agent/route.ts` (+ `test/`), `__tests__/ai-agent-route.test.ts`.

**T6. Settings → "Agente IA (n8n)" por cuenta** — M
- Interruptor, URL, secreto mostrado una vez con copiar, regenerar, probar
  conexión con resultado, estado y último error. Textos en 5 idiomas.
- Acepta: funciona en el navegador contra la API de T5; `npm run build` limpio.
- Archivos: `components/ai-agent-settings.tsx`, `app/(dashboard)/settings/page.tsx`, `lib/i18n/*.json`.

**T7. Campañas: interruptor y URL propia** — M
- Sección "Respuesta dinámica con IA" en `campaign-builder`, deshabilitada con
  aviso si la cuenta no tiene agente; URL opcional plegada; etiqueta "IA" en la
  lista; API de automations valida y guarda los campos.
- Acepta: crear/editar/duplicar campaña conserva los campos; pruebas de la ruta.
- Archivos: `components/campaign-builder.tsx`, `app/api/automations/route.ts`,
  `app/(dashboard)/campaigns/page.tsx`, `lib/i18n/*.json`, prueba de la ruta.

**T8. DM Logs muestra el resultado de la IA** — S
- Etiqueta IA / Respaldo (error) / Omitido por IA (motivo) y el texto enviado.
- Archivos: `app/(dashboard)/logs/page.tsx`, `app/api/logs/route.ts`, `components/status-badge.tsx`, `lib/i18n/*.json`.

### Checkpoint 3
- [ ] Lint, tipos, pruebas y `npm run build` verdes.

### Fase 4: Entrega

**T9. Documentación** — XS
- `docs/ai-replies.md`: contrato, verificación de firma en n8n (nodo Code de
  ejemplo), pruebas. Enlace desde README.

**T10. Fork, despliegue en dvport y prueba real** — requiere tu OK
- Fork en tu GitHub, push de la rama, reconstruir imagen en dvport con la rama
  y redeploy del stack (acceso SSH temporal nuevo). Flujo n8n de ejemplo.
- Acepta: criterios de éxito 1–3 verificados con un comentario real.

## Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| `dm-worker.ts` (1800 líneas) tiene muchos caminos (follow gate, botones, opening DM) | Alto | Cambio acotado a obtener el texto; pruebas existentes como red de seguridad |
| n8n lento retrasa la cola | Medio | Timeout 10 s y respaldo; la llamada ocurre una sola vez |
| Next.js 16 con APIs distintas | Medio | Leer `node_modules/next/dist/docs/` antes de T5–T7 |
| Pruebas `*.db.test.ts` necesitan Postgres | Bajo | Docker local para correrlas |
| Divergencia con el repo original | Medio | Cambios aislados en `lib/ai-reply/` y migración aditiva para facilitar merges |

## Preguntas abiertas

1. Fork: ¿en tu cuenta de GitHub con el nombre `openreply`? (antes de T10)
2. Flujo n8n de ejemplo: ¿qué modelo/credencial de IA? (antes de T10)
