# Spec: Respuestas dinámicas con IA vía n8n — V1

Status: propuesta (pendiente de aprobación)
Base: OpenReply commit `553bd17`, desplegado en dvport (`openreply.brandora.space`).

## Objetivo

Hoy cada campaña envía siempre el mismo DM (`dmMessage`) y una respuesta pública
elegida al azar de una lista fija (`publicReplyMessages`). Queremos que una IA,
corriendo en n8n, lea el comentario, interprete qué pide la persona y escriba
el DM y la respuesta pública para ese comentario en concreto.

OpenReply sigue siendo quien decide cuándo responder (palabra clave o "cualquier
palabra"), quien envía, y quien aplica límites, reintentos, follow gate, enlaces
rastreados y logs. n8n solo escribe el texto.

Usuario: dueño o admin de un workspace que configura campañas.

### Aislamiento por cliente (requisito)

Cada cliente tiene su propio agente en n8n, con sus propios datos. Por eso el
agente se configura **por cuenta de Instagram**, no globalmente:

- Cada cuenta de Instagram conectada tiene su propio "Agente n8n": URL de
  webhook + secreto de firma propio. Dos cuentas nunca comparten secreto.
- Una campaña solo puede usar el agente de **su** cuenta (o una URL propia de
  esa campaña, ver abajo). No existe forma de apuntar una campaña al agente de
  otra cuenta.
- El payload enviado a n8n solo contiene datos de esa cuenta, esa campaña y ese
  comentario. Nunca datos de otras cuentas ni del workspace.
- Los workspaces ya separan clientes entre sí (cada cliente entra con su correo
  y ve solo lo suyo); esto añade la separación dentro de un mismo workspace
  cuando una agencia maneja varias cuentas.

### Interfaz (UI)

1. **Settings → cada cuenta de Instagram → "Agente IA (n8n)"** (solo owner/admin):
   - Interruptor "Activar agente IA para esta cuenta".
   - Campo "URL del webhook de n8n" (solo `https://`).
   - Secreto de firma: se genera al guardar, se muestra **una sola vez** con
     botón copiar, y hay botón "Regenerar secreto".
   - Botón **"Probar conexión"**: envía un comentario de ejemplo marcado
     `"test": true` y muestra lo que respondió n8n (texto del DM, de la
     respuesta pública o `skip`) o el error.
   - Estado visible: activo / inactivo / último error.
2. **Formulario de campaña → sección "Respuesta dinámica con IA"**:
   - Interruptor "Escribir el DM y la respuesta pública con IA". Deshabilitado,
     con explicación y enlace a Settings, si la cuenta de la campaña no tiene
     agente activo.
   - Opcional, plegado: "Usar otra URL solo para esta campaña" (por si un
     cliente tiene agentes distintos por producto). Usa el mismo secreto de la cuenta.
   - Aviso: los textos fijos de la campaña siguen siendo obligatorios porque son
     el respaldo.
3. **Lista de campañas**: etiqueta "IA" en las campañas que la usan.
4. **DM Logs**: columna/etiqueta con "IA", "Respaldo (error…)" u "Omitido por IA
   (motivo)", y el texto enviado.

### Historias

1. Como dueño, en Settings configuro el agente de n8n de la cuenta de mi
   cliente, lo pruebo con "Probar conexión", y luego activo "Respuesta dinámica"
   en sus campañas. Desde ese momento, cada comentario que dispare la campaña
   recibe un DM y una respuesta pública escritos por la IA de ese cliente.
1b. Si agrego otra cuenta (otro cliente), configuro su propio webhook y su
   propio secreto; sus campañas nunca llaman al agente del primer cliente.
2. Si n8n falla, tarda o devuelve algo inválido, la persona recibe igual el
   mensaje fijo de la campaña. Nunca se queda sin respuesta por culpa de la IA.
3. La IA puede decidir no responder (spam, insulto, comentario sin intención),
   y eso queda registrado en DM Logs como omitido, con motivo.
4. En DM Logs veo qué texto envió la IA y si se usó el texto fijo de respaldo.

## Contrato con n8n

OpenReply hace `POST` a la URL de la campaña si tiene una propia, si no a la
del agente de su cuenta, una vez por comentario y campaña:

```json
{
  "event": "comment",
  "campaign": { "id": "...", "name": "...", "goal": "...", "dmMessage": "texto fijo", "publicReplyMessages": ["..."] },
  "comment": { "id": "...", "text": "...", "matchedKeyword": "LINK" },
  "commenter": { "id": "...", "username": "..." },
  "post": { "id": "...", "url": "..." },
  "account": { "instagramId": "...", "username": "..." },
  "hasLinks": true
}
```

Cabeceras:
- `X-OpenReply-Signature: sha256=<HMAC-SHA256 del cuerpo>` con el secreto de la
  cuenta de Instagram, para que el n8n de cada cliente rechace llamadas que no
  vengan de OpenReply o que vengan firmadas para otra cuenta.
- `X-OpenReply-Account: <instagramId>` para que un mismo n8n con varios agentes
  pueda enrutar si algún día lo prefieres (no es obligatorio usarlo).

Con `"test": true` en el cuerpo (botón "Probar conexión") n8n debe responder
igual pero OpenReply no envía nada a Instagram.

Respuesta esperada (todos los campos opcionales):

```json
{ "dm": "texto del DM", "publicReply": "texto del comentario", "skip": false, "reason": "..." }
```

- `dm` ausente o vacío → se usa `dmMessage` fijo.
- `publicReply` ausente o vacío → se usa la lista fija (si la respuesta pública está activa).
- `skip: true` → no se envía nada; DmLog queda `SKIPPED_AI` con `reason`.
- Los textos de la IA pasan por el mismo render que los fijos: `{username}` y los
  enlaces rastreados / botones siguen funcionando igual.

## Comportamiento

- La llamada a n8n se hace **una sola vez** por (campaña, comentario). El resultado
  se guarda en `DmLog` (`aiDmText`, `aiPublicReplyText`, `aiStatus`). Los
  reintentos del worker reutilizan lo guardado: nunca se envían dos textos
  distintos a la misma persona.
- Tiempo máximo de espera: 10 s. Errores, timeout, HTTP ≠ 2xx o JSON inválido →
  respaldo con texto fijo y `aiStatus = FALLBACK` con el error.
- Límites: DM ≤ 1000 caracteres, respuesta pública ≤ 300. Lo que exceda → respaldo
  (no se recorta a ciegas).
- Solo URLs `https://`. Validado al guardar la campaña.
- El follow gate y el "opening DM" no cambian: la IA escribe solo el mensaje que
  acompaña al enlace (el que hoy es `dmMessage`).

## Cambios de datos

`InstagramAccount`: `aiAgentEnabled Boolean @default(false)`,
`aiAgentWebhookUrl String?`, `aiAgentSecret String?` (cifrado con
`ENCRYPTION_KEY`, como los tokens), `aiAgentLastError String?`,
`aiAgentLastCheckedAt DateTime?`.
`Automation`: `aiReplyEnabled Boolean @default(false)`,
`aiWebhookUrlOverride String?`.
`DmLog`: `aiStatus` (`USED | FALLBACK | SKIPPED`)?, `aiDmText String?`,
`aiPublicReplyText String?`, `aiError String?`. Estado nuevo `SKIPPED_AI` en el enum de DmLog.
Una migración aditiva; no toca datos existentes.

## Stack

Next.js 16, React 19, Prisma 7 / PostgreSQL, BullMQ, Vitest 4, TypeScript strict.
Ojo: `AGENTS.md` avisa que esta versión de Next.js difiere; leer
`node_modules/next/dist/docs/` antes de tocar rutas o formularios.

## Comandos

```
npm ci
npm run db:generate
npm run lint
npx tsc --noEmit
npm test
npm run build
```

## Estructura

- `lib/ai-reply/` (nuevo): cliente del webhook (firma, timeout, validación de respuesta).
- `lib/queue/dm-worker.ts`: `processComment` usa el texto de la IA o el fijo.
- `prisma/schema.prisma` + migración nueva.
- Formulario de campaña y su API: campos nuevos.
- Vista de DM Logs: mostrar texto IA / respaldo / omitido.
- `__tests__/ai-reply*.test.ts`: pruebas nuevas.

## Pruebas

- Unitarias del cliente: firma HMAC correcta; timeout → respaldo; HTTP 500 →
  respaldo; JSON inválido → respaldo; textos demasiado largos → respaldo;
  `skip` → omitido. Propiedades (fast-check si ya está, si no ejemplos) para la
  validación de la respuesta.
- Worker: con IA el DM enviado es el de la IA; sin IA no cambia nada (las pruebas
  existentes deben seguir verdes); reintento no vuelve a llamar a n8n.
- Verificación real: campaña de prueba en dvport con un webhook de n8n, comentario
  desde otra cuenta, DM y respuesta pública escritos por la IA, fila en DM Logs.

## Límites

- Siempre: TypeScript estricto, pruebas antes de dar algo por terminado, respaldo
  al texto fijo ante cualquier fallo de la IA, campañas sin IA idénticas a hoy.
- Preguntar antes: añadir dependencias, cambios en el despliegue de dvport,
  crear o publicar el fork en GitHub, push.
- Nunca: enviar secretos o tokens de Instagram a n8n, enviar un DM vacío,
  saltarse el límite por hora, desactivar pruebas existentes.

## Criterios de éxito

1. Con la IA activa, un comentario que dispara la campaña recibe DM y respuesta
   pública con el texto devuelto por n8n, con enlaces/botones intactos.
2. Con n8n caído, el comentario recibe el texto fijo en ≤ 15 s extra y DM Logs
   muestra `FALLBACK` con el error.
3. `skip: true` → nada enviado, DM Logs muestra omitido con motivo.
4. Un reintento del mismo comentario no hace una segunda llamada a n8n.
5. Campañas sin IA: todas las pruebas existentes pasan sin cambios.
6. n8n puede verificar la firma; una llamada con firma incorrecta se puede rechazar.
7. Dos cuentas con agentes distintos: los comentarios de cada una llegan solo a
   su webhook, firmados con su secreto. Prueba automática que lo verifica.
8. En la UI se puede activar/desactivar el agente por cuenta y la IA por
   campaña, probar la conexión y ver el resultado, sin tocar código ni `.env`.
9. Un member (no owner/admin) no puede ver ni cambiar URL ni secreto.

## Fuera de alcance (V2)

- IA para DMs entrantes / respuestas a Stories (`processMessage`) y conversación
  de varios turnos: es otro flujo y otra ventana de 24 h.
- IA para el follow-up programado y el mensaje del follow gate.
- Que la IA elija entre varios enlaces o cree enlaces nuevos.
- Proveedor de IA integrado sin n8n.

## Preguntas abiertas

1. ¿V1 cubre solo comentarios (DM + respuesta pública), dejando los DMs entrantes para V2?
2. ¿Dónde vive el fork? Propuesta: un fork en tu GitHub, desplegado en dvport
   reemplazando la imagen actual (requiere un acceso SSH temporal nuevo).
3. ¿Construyo yo el flujo de n8n de ejemplo (webhook → agente IA → respuesta) en
   tu n8n, y con qué modelo / credencial de IA?
