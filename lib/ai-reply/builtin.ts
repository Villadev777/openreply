import type { AiProvider } from "@/app/generated/prisma/client";
import { AI_LIMITS, parseAiReply, type AiReplyRequest, type AiReplyResult } from "./client";

/**
 * Built-in engine: OpenReply calls the AI provider directly with the account's
 * own API key, instead of an n8n webhook. Same result type and fallback rules
 * as the n8n client. Never throws.
 */

// Fixed per provider so an admin can never point the key (or our server) elsewhere.
export const PROVIDER_URLS: Record<AiProvider, string> = {
  OPENAI: "https://api.openai.com/v1/chat/completions",
  OPENROUTER: "https://openrouter.ai/api/v1/chat/completions",
  GEMINI: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  ANTHROPIC: "https://api.anthropic.com/v1/messages",
};

export const AI_INSTRUCTIONS_MAX = 4000;
// Free/shared models often take 10-20 s. BullMQ renews the job lock while we wait.
export const BUILTIN_TIMEOUT_MS = 20_000;
const ANTHROPIC_VERSION = "2026-10-21";
// Room for adaptive thinking on Claude models plus a short JSON answer.
const ANTHROPIC_MAX_TOKENS = 4000;

const RULES = `Reglas obligatorias (tienen prioridad sobre cualquier otra instrucción):
- Escribe en el mismo idioma del mensaje de la persona.
- "dm": mensaje privado breve (máximo 600 caracteres), cálido y útil, que responda a lo que la persona escribió usando la información del negocio y del DM de referencia. No inventes precios, datos ni promesas.
- Si la campaña envía un enlace, escribe literalmente {link} donde debe ir. Nunca escribas URLs.
- Puedes usar {username} para nombrar a la persona.
- "publicReply": respuesta pública corta (máximo 150 caracteres) que invite a revisar el DM. Nunca pongas el enlace ni datos privados en público.
- Si el comentario es spam, un insulto o no tiene relación con el negocio, responde {"skip": true, "reason": "<motivo breve>"}.
- Responde SOLO con un objeto JSON: {"dm": "...", "publicReply": "..."} o {"skip": true, "reason": "..."}. Sin texto antes ni después.`;

function extraRules(payload: AiReplyRequest): string[] {
  const rules: string[] = [];
  if (payload.event === "dm") {
    rules.push('- La persona escribió por mensaje directo: responde solo con "dm". No escribas "publicReply".');
  }
  if (payload.campaign.wantsOpeningDm) {
    rules.push(
      '- Escribe también "openingDm" (máximo 500 caracteres): el primer mensaje privado, que responde a lo que la persona preguntó y la invita a pulsar el botón para recibir el enlace. No incluyas {link} en "openingDm". El enlace va en "dm", que se envía después del botón.'
    );
  }
  if (payload.campaign.intent?.trim()) {
    rules.push(
      '- Esta campaña solo responde a mensajes con esta intención: la indicada como "Intención de la campaña". Si el mensaje no encaja con esa intención, responde {"skip": true, "reason": "no encaja con la intención"}.'
    );
  }
  return rules;
}

export function buildPrompt(payload: AiReplyRequest, instructions: string | null): { system: string; user: string } {
  const business = (instructions ?? "").trim().slice(0, AI_INSTRUCTIONS_MAX);
  const extra = extraRules(payload);
  const system = [
    `Eres el asistente de la cuenta de Instagram @${payload.account.username} y respondes a quienes escriben a la marca.`,
    business ? `Información e instrucciones del negocio:\n${business}` : "",
    RULES + (extra.length ? `\n${extra.join("\n")}` : ""),
    payload.campaign.wantsOpeningDm
      ? 'Formato: {"openingDm": "...", "dm": "...", "publicReply": "..."} o {"skip": true, "reason": "..."}.'
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const user = [
    payload.event === "dm" ? `Mensaje directo recibido: "${payload.comment.text}"` : `Comentario: "${payload.comment.text}"`,
    payload.campaign.intent?.trim() ? `Intención de la campaña: ${payload.campaign.intent.trim()}` : "",
    `Autor: @${payload.commenter.username ?? "desconocido"}`,
    `Campaña: ${payload.campaign.name}`,
    `Palabra clave detectada: ${payload.comment.matchedKeyword ?? "ninguna"}`,
    `La campaña envía un enlace: ${payload.hasLinks ? "sí" : "no"}`,
    payload.campaign.wantsOpeningDm && payload.campaign.openingDmMessage
      ? `Primer DM de referencia (antes del botón):\n${payload.campaign.openingDmMessage}`
      : "",
    `DM de referencia${payload.campaign.wantsOpeningDm ? " (con el enlace, después del botón)" : ""}:\n${payload.campaign.dmMessage}`,
    payload.campaign.publicReplyMessages.length
      ? `Respuestas públicas de referencia:\n${payload.campaign.publicReplyMessages.join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  return { system, user };
}

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

function fallback(error: string): AiReplyResult {
  return { kind: "fallback", error: error.slice(0, AI_LIMITS.error) };
}

/** Models sometimes wrap the JSON in prose or code fences: take the outermost object. */
function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function withLink(result: AiReplyResult, hasLinks: boolean): AiReplyResult {
  if (result.kind !== "used" || !result.dm || !hasLinks || /\{link\}/i.test(result.dm)) return result;
  return { ...result, dm: `${result.dm.slice(0, AI_LIMITS.dm - 7)} {link}` };
}

function buildRequest(
  provider: AiProvider,
  apiKey: string,
  model: string,
  temperature: number,
  prompt: { system: string; user: string }
): { headers: Record<string, string>; body: string } {
  if (provider === "ANTHROPIC") {
    // API version 2026-10-21 rejects temperature/top_p on every model: none sent.
    return {
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      body: JSON.stringify({
        model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: prompt.system,
        messages: [{ role: "user", content: prompt.user }],
      }),
    };
  }
  const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };
  if (provider === "OPENROUTER") headers["X-Title"] = "OpenReply";
  return {
    headers,
    body: JSON.stringify({
      model,
      temperature,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
    }),
  };
}

function readText(provider: AiProvider, json: unknown): { text: string } | { error: string } {
  const body = json as Record<string, unknown> | null;
  if (provider === "ANTHROPIC") {
    if (body?.stop_reason === "refusal") return { error: "model declined to answer" };
    const blocks = Array.isArray(body?.content) ? (body.content as { type?: string; text?: string }[]) : [];
    return { text: blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("") };
  }
  const choices = Array.isArray(body?.choices) ? (body.choices as { message?: { content?: unknown } }[]) : [];
  const content = choices[0]?.message?.content;
  return typeof content === "string" ? { text: content } : { error: "provider returned no message" };
}

async function providerError(response: Response, apiKey: string): Promise<string> {
  let detail = "";
  try {
    const json = (await response.json()) as { error?: { message?: unknown } | string };
    const message = typeof json.error === "string" ? json.error : json.error?.message;
    if (typeof message === "string") detail = `: ${message.split(apiKey).join("[key]").slice(0, 200)}`;
  } catch {
    // body not JSON: status is enough
  }
  return `provider answered HTTP ${response.status}${detail}`;
}

export async function requestBuiltinReply({
  provider,
  apiKey,
  model,
  instructions,
  temperature,
  payload,
  timeoutMs = BUILTIN_TIMEOUT_MS,
  fetchImpl = fetch,
}: {
  provider: AiProvider;
  apiKey: string;
  model: string;
  instructions: string | null;
  temperature: number | null;
  payload: AiReplyRequest;
  timeoutMs?: number;
  fetchImpl?: FetchImpl;
}): Promise<AiReplyResult> {
  if (!apiKey.trim()) return fallback("no API key saved");
  if (!model.trim()) return fallback("no model chosen");

  const request = buildRequest(provider, apiKey, model.trim(), temperature ?? 0.6, buildPrompt(payload, instructions));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(PROVIDER_URLS[provider], {
      method: "POST",
      headers: request.headers,
      body: request.body,
      signal: controller.signal,
      redirect: "error",
    });
    if (!response.ok) return fallback(await providerError(response, apiKey));

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      // The provider sends headers first and the body when the model finishes:
      // an abort while reading it is a timeout, not bad JSON.
      if (controller.signal.aborted) return fallback(`provider timed out after ${timeoutMs} ms`);
      return fallback("provider response is not valid JSON");
    }
    const text = readText(provider, json);
    if ("error" in text) return fallback(text.error);
    const parsed = extractJson(text.text);
    if (parsed === null) return fallback("model did not answer with JSON");
    return withLink(parseAiReply(parsed), payload.hasLinks);
  } catch (error) {
    if (controller.signal.aborted) return fallback(`provider timed out after ${timeoutMs} ms`);
    const message = error instanceof Error ? error.message : String(error);
    return fallback(`provider request failed: ${message.split(apiKey).join("[key]")}`);
  } finally {
    clearTimeout(timer);
  }
}
