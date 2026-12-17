# Spec Delta: IA integrada en OpenReply — V2

Status: implemented (pending end-to-end test with OpenRouter)

Cambio sobre [SPEC-respuestas-dinamicas.md](SPEC-respuestas-dinamicas.md) (V1, desplegada
en openreply.brandora.space con la imagen `openreply-app:ia`). Implementa el punto
"proveedor de IA integrado" que la V1 dejó fuera de alcance.

## Objetivo

Que una cuenta de Instagram pueda responder con IA **sin n8n**: en Ajustes eliges un
proveedor, pegas una clave API, eliges el modelo y escribes las instrucciones del negocio.
OpenReply llama directamente a la IA.

Para quién: tú (agencia) dando de alta clientes rápido, y en el futuro el propio cliente
ajustando su prompt sin entrar a n8n.

n8n **sigue existiendo** como motor avanzado (consultar stock, CRM, base de conocimiento,
pasos múltiples). Cada cuenta elige uno de los dos.

## Comportamiento actual (V1)

- Por cuenta: URL de n8n + secreto. Por campaña: interruptor "Respuesta dinámica con IA".
- El worker llama al agente, valida `{dm, publicReply, skip, reason}`, guarda el resultado
  en DmLog, reutiliza en reintentos y usa el texto fijo ante cualquier fallo.

## Comportamiento nuevo

### Motor por cuenta

En **Ajustes → Agente IA**, cada cuenta tiene un selector de motor:

- **IA integrada** (nuevo).
- **n8n** (lo de V1, sin cambios).

El interruptor de activación y el de cada campaña funcionan igual para ambos motores.
Cambiar de motor no borra la configuración del otro.

### IA integrada: qué se configura (por cuenta)

| Campo | Detalle |
|---|---|
| Proveedor | OpenAI, Anthropic, Google Gemini, OpenRouter. Lista cerrada (no URL libre). |
| Clave API | Se guarda cifrada con `ENCRYPTION_KEY`. Nunca se vuelve a mostrar: la UI solo indica "clave guardada" y permite reemplazarla o borrarla. |
| Modelo | Texto con sugerencias por proveedor (p. ej. `gpt-4o-mini`, `claude-haiku-4-5`, `gemini-2.0-flash`). Texto libre para no quedar atados a una lista que caduca. |
| Instrucciones del negocio | Hasta 4000 caracteres: qué vende, tono, precios, qué no decir, cuándo no responder. |
| Creatividad | Temperatura 0–1, por defecto 0.6. |

OpenReply arma el prompt con: reglas fijas del sistema (formato JSON, límites, `{link}`,
`{username}`, no inventar datos, no poner enlaces en público, cuándo usar `skip`) +
instrucciones del negocio + datos del comentario y de la campaña (los mismos que hoy
recibe n8n). Las instrucciones del negocio no pueden desactivar las reglas fijas.

### Probar antes de activar

Caja de prueba en la misma sección: escribes un comentario de ejemplo, eliges una campaña
de la cuenta (opcional) y ves el DM y la respuesta pública que generaría, o el motivo del
fallo. No envía nada a Instagram. Guarda "última prueba OK/error" como hoy.

### Llamada a la IA

- Sin dependencias nuevas: `fetch` directo a las APIs.
  - OpenAI, OpenRouter y Gemini por su API compatible con OpenAI (`/chat/completions`)
    con salida JSON.
  - Anthropic por su API de mensajes.
- URLs base fijas por proveedor en el código (no configurables: evita SSRF).
- Timeout 10 s, máximo ~600 tokens de salida.
- La respuesta pasa por el mismo `parseAiReply` de V1: mismos límites, mismo respaldo.
- Se aplica el mismo arreglo de `{link}` que hace hoy la plantilla de n8n (si la campaña
  tiene enlace y el DM no trae `{link}`, se añade).

### Lo que no cambia

Fallback al texto fijo, guardado en DmLog antes de enviar, reutilización en reintentos,
límite por hora, deduplicación, follow gate, revelado por botón, estados en DM Logs.

## Cambios de datos

`InstagramAccount` (todo aditivo):

- `aiEngine` enum `N8N | BUILTIN`, por defecto `N8N` (las cuentas actuales no cambian).
- `aiProvider` enum `OPENAI | ANTHROPIC | GEMINI | OPENROUTER`, nullable.
- `aiApiKey` String? (cifrada).
- `aiModel` String?.
- `aiInstructions` String? (≤ 4000).
- `aiTemperature` Float?.

Sin cambios en `Automation` ni `DmLog`.

## Estructura (archivos previstos)

- `lib/ai-reply/providers.ts` — adaptadores OpenAI-compatible y Anthropic, URLs fijas.
- `lib/ai-reply/prompt.ts` — arma reglas fijas + instrucciones + datos.
- `lib/ai-reply/resolve.ts` — devuelve motor n8n o integrado para la cuenta.
- `lib/queue/dm-worker.ts` — usa el motor resuelto (un solo punto de cambio).
- `app/api/instagram/ai-agent/route.ts` — guardar motor/proveedor/clave/modelo/instrucciones, acción "preview".
- `components/ai-agent-settings.tsx` — selector de motor, formulario, caja de prueba.
- `lib/i18n/*.json`, `docs/ai-replies.md`.

## Pruebas

TDD, Vitest, `fetch` simulado (ninguna prueba llama a un proveedor real):

- Cada proveedor: URL, cabeceras y cuerpo correctos; la clave va solo en la cabecera de
  autenticación de ese proveedor.
- Respuestas válidas, JSON roto, HTTP 401/429/500, timeout → resultado `used` o `fallback`.
- El prompt incluye las instrucciones y los datos, y las reglas fijas siempre están.
- Worker: cuenta con motor integrado usa la IA integrada; cuenta con n8n sigue igual.
- API: owner/admin solamente; otra cuenta/workspace → 404; la clave nunca aparece en
  GET ni en respuestas; proveedor fuera de la lista → 400.
- Todas las pruebas existentes siguen pasando.

## Límites

- Siempre: clave cifrada; nunca en logs, errores devueltos, DmLog ni respuestas de la API.
  Los mensajes de error del proveedor se recortan y se limpian antes de guardarse.
- Siempre: respaldo al texto fijo; nunca un DM vacío; nunca saltarse el límite por hora.
- Preguntar antes: añadir dependencias (SDKs de proveedores), desplegar en dvport.
- Nunca: URL de proveedor configurable por el usuario; enviar tokens de Instagram a la IA;
  desactivar pruebas existentes.

## Criterios de éxito

1. Una cuenta con IA integrada responde comentarios reales con texto generado, sin n8n.
2. Cambiar de proveedor/modelo en la UI cambia quién responde, sin tocar código ni `.env`.
3. La caja de prueba muestra la respuesta generada sin enviar nada a Instagram.
4. Clave inválida, sin saldo o modelo inexistente → se envía el texto fijo y DM Logs
   muestra el motivo; la prueba lo muestra también.
5. Dos cuentas con claves distintas: cada una usa la suya (prueba automática).
6. Las cuentas que hoy usan n8n siguen funcionando igual después de desplegar.
7. Un member no ve ni cambia clave, proveedor, modelo ni instrucciones.
8. La clave no aparece en ninguna respuesta de la API ni en los logs del servidor.

## Decisiones

1. **Clave por cliente.** Cada cuenta lleva la clave de IA de su cliente, que paga su uso.
   Si la agencia quiere usar la suya en una cuenta, la pega ahí. No hay clave global.
2. **Quién edita.** Hoy la agencia (owner/admin) gestiona todo; los members no ven ni
   cambian clave, proveedor, modelo ni instrucciones. Dar acceso a clientes es futuro.
3. **Primer proveedor: OpenRouter.** La prueba de punta a punta se hace con OpenRouter.
   Los otros tres proveedores se implementan y prueban con `fetch` simulado.
- Los modelos se escriben como texto; la UI sugiere algunos pero no valida contra el
  proveedor (la caja de prueba es la validación).

## Límite conocido: acceso de clientes (no se resuelve en esta versión)

Una invitación agrega a la persona al workspace de quien invita, con **todas** sus
cuentas. Y quien pertenece a varios workspaces solo ve el más antiguo (no hay selector).
Por eso, para que un cliente entre sin ver a los demás clientes, hace falta un workspace
por cliente **y** un selector de workspace para la agencia. Hasta entonces: no invitar
clientes al workspace de la agencia.

## Fuera de alcance (V3)

- Selector de workspace y un workspace por cliente, para que los clientes entren a su
  propio OpenReply invitados por la agencia.
- Members que editan instrucciones pero no la clave.
- Clave global de la agencia con límite de gasto por cliente.
- Base de conocimiento / documentos (RAG) y herramientas (consultar stock, CRM).
- Instrucciones distintas por campaña (hoy la campaña aporta su DM fijo como referencia).
- IA en DMs entrantes, respuestas a historias, follow-up y follow gate (igual que en V1).
- Conteo de tokens y costo por cliente.
