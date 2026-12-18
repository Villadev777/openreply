import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  AI_LIMITS,
  isValidAgentUrl,
  parseAiReply,
  requestAiReply,
  signBody,
  type AiReplyRequest,
} from "../lib/ai-reply/client";
import { resolveAgent, resolveBuiltin } from "../lib/ai-reply/resolve";

const payload: AiReplyRequest = {
  event: "comment",
  campaign: {
    id: "c1",
    name: "Guide",
    goal: null,
    dmMessage: "Here is the guide",
    publicReplyMessages: ["Sent!"],
  },
  comment: { id: "cm1", text: "how much is it?", matchedKeyword: null },
  commenter: { id: "u1", username: "ana" },
  post: { id: "p1", url: null },
  account: { instagramId: "ig1", username: "shop" },
  hasLinks: true,
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("signBody", () => {
  it("is the hex HMAC-SHA256 of the exact body with the account secret", () => {
    const body = JSON.stringify(payload);
    const expected = createHmac("sha256", "s3cret").update(body).digest("hex");
    expect(signBody(body, "s3cret")).toBe(`sha256=${expected}`);
  });

  it("differs per secret, so one account cannot sign for another", () => {
    const body = JSON.stringify(payload);
    expect(signBody(body, "a")).not.toBe(signBody(body, "b"));
  });
});

describe("parseAiReply", () => {
  it("uses trimmed dm and public reply", () => {
    expect(parseAiReply({ dm: "  hi {username} ", publicReply: "check DMs" })).toEqual({
      kind: "used",
      dm: "hi {username}",
      publicReply: "check DMs",
    });
  });

  it("keeps the other text fixed when only one is returned", () => {
    expect(parseAiReply({ dm: "only dm" })).toEqual({ kind: "used", dm: "only dm", publicReply: null });
    expect(parseAiReply({ publicReply: "only public" })).toEqual({
      kind: "used",
      dm: null,
      publicReply: "only public",
    });
  });

  it("skips with a reason", () => {
    expect(parseAiReply({ skip: true, reason: "spam" })).toEqual({ kind: "skip", reason: "spam" });
    expect(parseAiReply({ skip: true })).toEqual({ kind: "skip", reason: null });
  });

  it.each([
    ["not an object", "nope"],
    ["null", null],
    ["array", [1]],
    ["wrong types", { dm: 5 }],
    ["empty texts", { dm: "  ", publicReply: "" }],
    ["nothing at all", {}],
  ])("falls back on %s", (_label, raw) => {
    expect(parseAiReply(raw).kind).toBe("fallback");
  });

  it("falls back instead of truncating texts over the limits", () => {
    expect(parseAiReply({ dm: "x".repeat(AI_LIMITS.dm + 1) }).kind).toBe("fallback");
    expect(parseAiReply({ publicReply: "x".repeat(AI_LIMITS.publicReply + 1) }).kind).toBe("fallback");
    expect(parseAiReply({ dm: "x".repeat(AI_LIMITS.dm) }).kind).toBe("used");
  });

  it("never throws, whatever the input", () => {
    const inputs: unknown[] = [undefined, 0, true, "", { dm: null }, { skip: "yes" }, { reason: 1, skip: true }];
    for (const input of inputs) expect(() => parseAiReply(input)).not.toThrow();
  });
});

describe("requestAiReply", () => {
  it("posts the signed payload and returns the agent's texts", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ dm: "hola ana" }));
    const result = await requestAiReply({
      url: "https://n8n.example.com/webhook/a",
      secret: "s3cret",
      payload,
      fetchImpl,
    });

    expect(result).toEqual({ kind: "used", dm: "hola ana", publicReply: null });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://n8n.example.com/webhook/a");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["X-OpenReply-Signature"]).toBe(signBody(init.body as string, "s3cret"));
    expect(headers["X-OpenReply-Account"]).toBe("ig1");
    expect(JSON.parse(init.body as string)).toEqual(payload);
  });

  it("falls back on a non-2xx answer", async () => {
    const result = await requestAiReply({
      url: "https://n8n.example.com/x",
      secret: "s",
      payload,
      fetchImpl: async () => jsonResponse({ dm: "ignored" }, 500),
    });
    expect(result).toMatchObject({ kind: "fallback" });
    if (result.kind === "fallback") expect(result.error).toContain("500");
  });

  it("falls back on invalid JSON", async () => {
    const result = await requestAiReply({
      url: "https://n8n.example.com/x",
      secret: "s",
      payload,
      fetchImpl: async () => new Response("<html>", { status: 200 }),
    });
    expect(result.kind).toBe("fallback");
  });

  it("falls back on network errors", async () => {
    const result = await requestAiReply({
      url: "https://n8n.example.com/x",
      secret: "s",
      payload,
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(result).toEqual({ kind: "fallback", error: expect.stringContaining("ECONNREFUSED") });
  });

  it("falls back after the timeout", async () => {
    const result = await requestAiReply({
      url: "https://n8n.example.com/x",
      secret: "s",
      payload,
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    expect(result).toEqual({ kind: "fallback", error: expect.stringMatching(/timed out/i) });
  });

  it("refuses non-https URLs without calling out", async () => {
    const fetchImpl = vi.fn();
    const result = await requestAiReply({
      url: "http://n8n.example.com/x",
      secret: "s",
      payload,
      fetchImpl,
    });
    expect(result.kind).toBe("fallback");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("isValidAgentUrl", () => {
  it.each([
    "https://localhost/webhook",
    "https://app.localhost/webhook",
    "https://127.0.0.1/webhook",
    "https://10.0.0.5/webhook",
    "https://[::1]/webhook",
    "https://169.254.169.254/latest",
    "https://openreply-db:5432/",
    "https://n8n/webhook/x",
    "https://printer.local/x",
    "https://metadata.google.internal/x",
    "https://user:pass@n8n.example.com/x",
  ])("rejects internal or credentialed target %s", (url) => {
    expect(isValidAgentUrl(url)).toBe(false);
  });

  it("accepts only absolute https URLs", () => {
    expect(isValidAgentUrl("https://n8n.brandora.space/webhook/abc")).toBe(true);
    expect(isValidAgentUrl("http://n8n.brandora.space/webhook/abc")).toBe(false);
    expect(isValidAgentUrl("ftp://x")).toBe(false);
    expect(isValidAgentUrl("not a url")).toBe(false);
    expect(isValidAgentUrl("")).toBe(false);
  });
});

describe("resolveAgent", () => {
  const accountA = {
    id: "A",
    aiAgentEnabled: true,
    aiAgentWebhookUrl: "https://n8n.example.com/webhook/client-a",
    aiAgentSecret: "secret-a",
  };
  const accountB = {
    id: "B",
    aiAgentEnabled: true,
    aiAgentWebhookUrl: "https://n8n.example.com/webhook/client-b",
    aiAgentSecret: "secret-b",
  };

  it("uses the campaign's own account agent and secret", () => {
    const campaign = { aiReplyEnabled: true, aiWebhookUrlOverride: null };
    expect(resolveAgent(campaign, accountA)).toEqual({
      url: accountA.aiAgentWebhookUrl,
      encryptedSecret: "secret-a",
    });
    expect(resolveAgent(campaign, accountB)).toEqual({
      url: accountB.aiAgentWebhookUrl,
      encryptedSecret: "secret-b",
    });
  });

  it("lets a campaign override the URL but always signs with its own account secret", () => {
    const campaign = { aiReplyEnabled: true, aiWebhookUrlOverride: "https://n8n.example.com/webhook/a-promo" };
    expect(resolveAgent(campaign, accountA)).toEqual({
      url: "https://n8n.example.com/webhook/a-promo",
      encryptedSecret: "secret-a",
    });
  });

  it("returns null when the campaign or the account has AI off or incomplete", () => {
    expect(resolveAgent({ aiReplyEnabled: false, aiWebhookUrlOverride: null }, accountA)).toBeNull();
    expect(resolveAgent({ aiReplyEnabled: true, aiWebhookUrlOverride: null }, { ...accountA, aiAgentEnabled: false })).toBeNull();
    expect(resolveAgent({ aiReplyEnabled: true, aiWebhookUrlOverride: null }, { ...accountA, aiAgentSecret: null })).toBeNull();
    expect(resolveAgent({ aiReplyEnabled: true, aiWebhookUrlOverride: null }, { ...accountA, aiAgentWebhookUrl: null })).toBeNull();
  });
});

describe("resolveBuiltin", () => {
  const on = { aiReplyEnabled: true, aiWebhookUrlOverride: null };
  const account = {
    aiAgentEnabled: true,
    aiAgentWebhookUrl: "https://n8n.example.com/webhook/a",
    aiAgentSecret: "secret-a",
    aiEngine: "BUILTIN" as const,
    aiProvider: "OPENROUTER" as const,
    aiApiKey: "enc-key-a",
    aiModel: "openai/gpt-4o-mini",
    aiInstructions: "Vendemos cerámica",
    aiTemperature: 0.4,
  };

  it("uses the account's own key, model and instructions", () => {
    expect(resolveBuiltin(on, account)).toEqual({
      provider: "OPENROUTER",
      encryptedKey: "enc-key-a",
      model: "openai/gpt-4o-mini",
      instructions: "Vendemos cerámica",
      temperature: 0.4,
    });
    expect(resolveBuiltin(on, { ...account, aiApiKey: "enc-key-b" })?.encryptedKey).toBe("enc-key-b");
  });

  it("a built-in account never goes to n8n, and an n8n account never goes built-in", () => {
    expect(resolveAgent(on, account)).toBeNull();
    expect(resolveBuiltin(on, { ...account, aiEngine: "N8N" })).toBeNull();
    expect(resolveAgent(on, { ...account, aiEngine: "N8N" })).not.toBeNull();
  });

  it("needs the campaign toggle, the account toggle, a provider, a key and a model", () => {
    expect(resolveBuiltin({ ...on, aiReplyEnabled: false }, account)).toBeNull();
    expect(resolveBuiltin(on, { ...account, aiAgentEnabled: false })).toBeNull();
    expect(resolveBuiltin(on, { ...account, aiProvider: null })).toBeNull();
    expect(resolveBuiltin(on, { ...account, aiApiKey: null })).toBeNull();
    expect(resolveBuiltin(on, { ...account, aiModel: "  " })).toBeNull();
  });
});

describe("parseAiReply openingDm", () => {
  it("accepts an opening DM up to 600 characters", () => {
    expect(parseAiReply({ dm: "x", openingDm: "hola" })).toEqual({ kind: "used", dm: "x", publicReply: null, openingDm: "hola" });
  });
  it("rejects an opening DM over 600 characters", () => {
    expect(parseAiReply({ dm: "x", openingDm: "a".repeat(601) }).kind).toBe("fallback");
  });
});
