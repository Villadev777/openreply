# Spec Delta: IA en toda la campaña — V3

Status: implemented (pending deploy and browser check)

Cambio sobre [SPEC-ia-integrada.md](SPEC-ia-integrada.md) (V2, desplegada). Origen: análisis
del editor de campañas del 2026-12-17.

## Objetivo

Que la IA cubra toda la conversación de una campaña, no solo el DM con enlace, y que el
editor deje claro qué escribe la IA y qué es respaldo. Mismas reglas de siempre: cada
cuenta usa su motor y su clave, y ante cualquier fallo se usa el texto fijo.

## Comportamiento actual

La IA escribe el DM con enlace y la respuesta pública (si está activada). No toca: el DM
inicial con botón, los DMs que activan la campaña, el filtro de palabras clave.

## Comportamiento nuevo

### Bloque 1: claridad y DMs

1. **Editor más claro.** Con "Respuesta dinámica con IA" activada:
   - junto al DM y a las respuestas públicas: "La IA escribe este texto. Esto se usa si falla.";
   - aviso si la IA está activada pero "responder a sus comentarios" está apagado
     ("La IA no responderá en público hasta que lo actives");
   - el texto de ayuda deja de hablar solo de n8n y nombra el motor de la cuenta.
2. **Vista previa en la campaña.** En una campaña guardada: comentario de ejemplo →
   DM inicial (si aplica), DM con enlace y respuesta pública que generaría la IA con los
   textos de esa campaña. No envía nada. En una campaña nueva: "Guarda la campaña para
   probarla".
3. **IA en los DMs que activan la campaña.** Si la campaña tiene "también responder
   cuando alguien envía un DM" e IA activada, la IA escribe la respuesta a ese DM.
   `event: "dm"` en el contrato; `publicReply` se ignora. Mismo guardado en el registro,
   misma reutilización en reintentos, mismo respaldo.

### Bloque 2: conversación

4. **La IA escribe el DM inicial con botón.** Si la campaña tiene DM inicial, la IA
   devuelve además `openingDm` (≤ 600 caracteres, sin enlace: el enlace va después del
   botón). Se envía como primer mensaje; el texto del botón sigue siendo el fijo. Tras
   pulsar, se envía el `dm` de la IA como hoy. Si no devuelve `openingDm`, se usa el fijo.
5. **Filtro por intención.** Nuevo modo de disparo "la IA decide por intención": escribes
   la intención (≤ 500 caracteres, p. ej. "pregunta por precios, catálogo o envíos") y la
   IA responde solo a comentarios que encajen; al resto responde `skip`.
   - **Si la IA falla:** se usan las palabras clave como respaldo (si el comentario las
     tiene, se envía el texto fijo). Sin palabras clave, no se responde. Nunca se envía
     el texto fijo a cualquier comentario por un fallo de la IA.
   - **Coste:** se saltan sin llamar a la IA los comentarios de menos de 3 letras o solo
     emojis, y hay un tope de 200 consultas de intención por campaña por hora; pasado el
     tope se usan las palabras clave como respaldo.
   - Los comentarios descartados quedan en el registro como "Omitido por IA".

### Bloque 3: ayuda al escribir

6. **"Sugerir con IA" en el editor** (solo motor integrado; con n8n el botón explica que
   requiere IA integrada): 3 variantes de respuesta pública, palabras clave a partir del
   nombre y del DM, y una versión mejorada del DM fijo. Las sugerencias se insertan en el
   formulario; nada se guarda hasta pulsar Guardar. Solo owner/admin (los mismos que
   editan campañas).

## Contrato con el agente (n8n e integrado)

Petición, campos nuevos (todos opcionales para no romper flujos existentes):
- `event`: `"comment"` | `"dm"`.
- `campaign.openingDmMessage` (string | null) y `campaign.wantsOpeningDm` (boolean).
- `campaign.intent` (string | null): si viene, el agente debe responder `skip` cuando el
  comentario no encaja.

Respuesta, campo nuevo: `openingDm` (≤ 600). Se actualiza la plantilla de n8n y la doc.

## Cambios de datos (aditivos)

- `Automation`: `aiIntentEnabled Boolean @default(false)`, `aiIntent String?`.
- `DmLog`: `aiOpeningDmText String?`.

## Pruebas

TDD con Vitest, sin llamadas reales:
- Worker: DM que activa campaña con IA → texto de la IA; IA falla → texto fijo.
- Worker: DM inicial con `openingDm` de la IA; sin él → fijo; tras el botón → `dm` de la IA.
- Worker intención: encaja → responde; `skip` → no responde; IA falla con/sin palabras
  clave; comentario corto/emoji no llama a la IA; tope por hora.
- Prompt incluye intención y DM inicial cuando aplican; parser acepta `openingDm` y
  rechaza > 600.
- API de sugerencias: owner/admin, cuenta del workspace, solo motor integrado, la clave
  nunca sale.
- Todas las pruebas existentes siguen pasando.

## Límites

- Siempre: respaldo fijo, nunca DM vacío, límite por hora de DMs intacto, una sola
  respuesta privada por comentario (regla de Instagram).
- Nunca: enviar el texto fijo a todos los comentarios por un fallo en modo intención.
- Preguntar antes: desplegar (SSH temporal).

## Criterios de éxito

1. En el editor queda claro qué escribe la IA y qué es respaldo; la vista previa funciona.
2. Un DM con la palabra clave recibe respuesta de la IA.
3. El primer DM con botón ya responde a la pregunta del comentario.
4. En modo intención, un comentario fuera de tema no recibe nada y uno relevante sí.
5. "Sugerir con IA" rellena el formulario sin guardar.
6. Cuentas y campañas sin IA se comportan exactamente igual que hoy.

## Fuera de alcance

- IA en el mensaje de "sígueme" y en el de seguimiento.
- Conversación continua en la bandeja de entrada.
- Contar tokens y coste por cliente.
