import { createHmac } from "node:crypto";

/**
 * Client for the per-account n8n agent that writes campaign replies.
 *
 * Contract: OpenReply POSTs an AiReplyRequest signed with the account's secret.
 * The agent answers { dm?, publicReply?, skip?, reason? }. Anything unexpected
 * (timeout, non-2xx, bad JSON, over-long text) becomes a "fallback" result, so
 * the caller sends the campaign's fixed text. This module never throws.
 */

export const AI_LIMITS = {
  dm: 1000,
  publicReply: 300,
  /** Instagram button template text is capped at 640; keep room for safety. */
  openingDm: 600,
  reason: 500,
  error: 500,
  timeoutMs: 10_000,
} as const;

export type AiReplyRequest = {
  /** "dm": a direct message that matched the campaign; publicReply is ignored. */
  event: "comment" | "dm";
  /** Set by "Test connection": the agent should answer normally; nothing is sent to Instagram. */
  test?: true;
  campaign: {
    id: string;
    name: string;
    goal: string | null;
    dmMessage: string;
    publicReplyMessages: string[];
    /** The campaign sends a first DM with a button before the link: write `openingDm`. */
    wantsOpeningDm?: boolean;
    openingDmMessage?: string | null;
    /** Reply only to messages matching this intent; answer skip otherwise. */
    intent?: string | null;
  };
  comment: { id: string; text: string; matchedKeyword: string | null };
  commenter: { id: string; username: string | null };
  post: { id: string | null; url: string | null };
  account: { instagramId: string; username: string };
  hasLinks: boolean;
};

export type AiReplyResult =
  | { kind: "used"; dm: string | null; publicReply: string | null; openingDm?: string | null }
  | { kind: "skip"; reason: string | null }
  | { kind: "fallback"; error: string };

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

export function signBody(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/**
 * The agent URL is typed by a workspace admin and called from our server, so
 * keep it off obviously internal targets: IP literals, single-label Docker
 * service names (openreply-db, n8n), localhost and private suffixes.
 * ponytail: hostname check only; DNS that resolves a public name to a private
 * IP still gets through. Resolve-and-pin before fetch if that matters.
 */
export function isValidAgentUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith("[")) return false;
  if (/^[\d.]+$/.test(host)) return false;
  return !/(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host);
}

function fallback(error: string): AiReplyResult {
  return { kind: "fallback", error: error.slice(0, AI_LIMITS.error) };
}

/** Optional text: absent → null; present must be a string within the limit. */
function readText(
  value: unknown,
  field: string,
  limit: number
): { ok: true; text: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, text: null };
  if (typeof value !== "string") return { ok: false, error: `${field} is not a string` };
  const text = value.trim();
  if (text.length > limit) return { ok: false, error: `${field} is longer than ${limit} characters` };
  return { ok: true, text: text || null };
}

export function parseAiReply(raw: unknown): AiReplyResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fallback("agent response is not a JSON object");
  }
  const body = raw as Record<string, unknown>;

  if (body.skip === true) {
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, AI_LIMITS.reason) : "";
    return { kind: "skip", reason: reason || null };
  }

  const dm = readText(body.dm, "dm", AI_LIMITS.dm);
  if (!dm.ok) return fallback(dm.error);
  const publicReply = readText(body.publicReply, "publicReply", AI_LIMITS.publicReply);
  if (!publicReply.ok) return fallback(publicReply.error);

  const openingDm = readText(body.openingDm, "openingDm", AI_LIMITS.openingDm);
  if (!openingDm.ok) return fallback(openingDm.error);

  if (dm.text === null && publicReply.text === null && openingDm.text === null) {
    return fallback("agent returned no dm or publicReply");
  }
  return {
    kind: "used",
    dm: dm.text,
    publicReply: publicReply.text,
    ...(openingDm.text !== null ? { openingDm: openingDm.text } : {}),
  };
}

export async function requestAiReply({
  url,
  secret,
  payload,
  timeoutMs = AI_LIMITS.timeoutMs,
  fetchImpl = fetch,
}: {
  url: string;
  secret: string;
  payload: AiReplyRequest;
  timeoutMs?: number;
  fetchImpl?: FetchImpl;
}): Promise<AiReplyResult> {
  if (!isValidAgentUrl(url)) return fallback("agent URL must be https");

  const body = JSON.stringify(payload);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-OpenReply-Signature": signBody(body, secret),
        "X-OpenReply-Account": payload.account.instagramId,
      },
      body,
      signal: controller.signal,
      redirect: "error",
    });
    if (!response.ok) return fallback(`agent answered HTTP ${response.status}`);

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      if (controller.signal.aborted) return fallback(`agent timed out after ${timeoutMs} ms`);
      return fallback("agent response is not valid JSON");
    }
    return parseAiReply(json);
  } catch (error) {
    if (controller.signal.aborted) return fallback(`agent timed out after ${timeoutMs} ms`);
    return fallback(`agent request failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
}
