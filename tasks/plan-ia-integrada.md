# Plan: IA integrada (V2)

Source spec: spec/SPEC-ia-integrada.md

## Decisiones de arquitectura

- Un solo punto de cambio en el worker: `resolveAgent` devuelve `{ engine: "n8n", ... }` o
  `{ engine: "builtin", ... }`, y una función `askAgent` devuelve el mismo `AiReplyResult`
  de V1. Todo lo demás (DmLog, reintentos, fallback, límites) no se toca.
- Dos adaptadores: OpenAI-compatible (OpenAI, OpenRouter, Gemini) y Anthropic. URLs fijas.
- La respuesta del modelo pasa por `parseAiReply` (V1). El arreglo de `{link}` se mueve a
  una función compartida.

## Tareas

### Fase 1: núcleo
- [ ] T1 Esquema + migración aditiva (`aiEngine`, `aiProvider`, `aiApiKey`, `aiModel`,
      `aiInstructions`, `aiTemperature`). Verifica: `prisma migrate diff`, tsc, suite.
- [ ] T2 `lib/ai-reply/prompt.ts` + `providers.ts` con pruebas (fetch simulado): cabeceras,
      URL fija, cuerpo, JSON roto, 401/429/500, timeout, la clave solo en su cabecera.
- [ ] T3 `resolveAgent` con motor + worker usando `askAgent`; pruebas de aislamiento (dos
      cuentas, dos claves) y de que n8n sigue igual.

### Checkpoint 1: suite, tsc, lint verdes

### Fase 2: API y UI
- [ ] T4 API `/api/instagram/ai-agent`: guardar motor/proveedor/clave/modelo/instrucciones,
      acción `preview`; la clave nunca sale; owner/admin; 404 entre workspaces.
- [ ] T5 UI: selector de motor, formulario IA integrada, caja de prueba; i18n x4.

### Checkpoint 2: suite, tsc, lint, build verdes

### Fase 3
- [ ] T6 Docs (`docs/ai-replies.md`), revisión de código y seguridad.
- [ ] T7 Despliegue en dvport (pedir OK + SSH temporal), backup, prueba real con OpenRouter.
