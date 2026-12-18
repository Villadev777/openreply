import { beforeEach, describe, expect, it, vi } from "vitest";

const { ctx, mockPrisma, mockRequestAiReply, mockRequestBuiltinReply, mockRequestSuggestions } = vi.hoisted(() => ({
  ctx: { value: { workspaceId: "ws_ours", role: "OWNER" } as { workspaceId: string; role: string } | null },
  mockPrisma: {
    instagramAccount: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    automation: { findFirst: vi.fn() },
  },
  mockRequestAiReply: vi.fn(),
  mockRequestBuiltinReply: vi.fn(),
  mockRequestSuggestions: vi.fn(),
}));

vi.mock("@/app/generated/prisma/client", () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }));
vi.mock("@/lib/meta/client", () => ({ MetaApiError: class extends Error {} }));
vi.mock("@/lib/workspace-access", () => ({
  getCurrentWorkspaceContext: async () => ctx.value,
  canManageWorkspace: (role: string) => role === "OWNER" || role === "ADMIN",
}));
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/meta/oauth", () => ({
  encryptToken: (plain: string) => `enc(${plain})`,
  decryptToken: (cipher: string) => cipher.replace(/^enc\((.*)\)$/, "$1"),
}));
vi.mock("@/lib/ai-reply/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai-reply/client")>()),
  requestAiReply: mockRequestAiReply,
}));

vi.mock("@/lib/ai-reply/builtin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai-reply/builtin")>()),
  requestBuiltinReply: mockRequestBuiltinReply,
  requestSuggestions: mockRequestSuggestions,
}));

import { GET, POST, PUT } from "@/app/api/instagram/ai-agent/route";

const URL_BASE = "http://localhost:3000/api/instagram/ai-agent";
function call(method: "PUT" | "POST", body: unknown) {
  const handler = method === "PUT" ? PUT : POST;
  return handler(
    new Request(URL_BASE, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  );
}

const account = {
  id: "acc_1",
  workspaceId: "ws_ours",
  instagramId: "ig_1",
  username: "shop",
  aiAgentEnabled: false,
  aiAgentWebhookUrl: null as string | null,
  aiAgentSecret: null as string | null,
  aiAgentLastError: null,
  aiAgentLastCheckedAt: null,
  aiEngine: "N8N" as "N8N" | "BUILTIN",
  aiProvider: null as string | null,
  aiApiKey: null as string | null,
  aiModel: null as string | null,
  aiInstructions: null as string | null,
  aiTemperature: null as number | null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXTAUTH_URL", "");
  ctx.value = { workspaceId: "ws_ours", role: "OWNER" };
  mockPrisma.instagramAccount.findFirst.mockImplementation(async ({ where }: { where: { id: string; workspaceId: string } }) =>
    where.id === account.id && where.workspaceId === account.workspaceId ? { ...account } : null
  );
  mockPrisma.instagramAccount.update.mockImplementation(async ({ data }: { data: object }) => ({ ...account, ...data }));
  mockPrisma.instagramAccount.findMany.mockResolvedValue([{ ...account, aiAgentSecret: "enc(x)" }]);
});

describe("permissions", () => {
  it("rejects members", async () => {
    ctx.value = { workspaceId: "ws_ours", role: "MEMBER" };
    expect((await GET(new Request(URL_BASE))).status).toBe(403);
    expect((await call("PUT", { accountId: "acc_1", enabled: true, webhookUrl: "https://n8n.example.com/w" })).status).toBe(403);
    expect(mockPrisma.instagramAccount.update).not.toHaveBeenCalled();
  });

  it("rejects signed-out requests", async () => {
    ctx.value = null;
    expect((await GET(new Request(URL_BASE))).status).toBe(401);
  });

  it("cannot touch an account from another workspace", async () => {
    ctx.value = { workspaceId: "ws_other", role: "OWNER" };
    const response = await call("PUT", { accountId: "acc_1", enabled: true, webhookUrl: "https://n8n.example.com/w" });
    expect(response.status).toBe(404);
    expect(mockPrisma.instagramAccount.update).not.toHaveBeenCalled();
  });
});

describe("GET", () => {
  it("lists agent status without ever returning the secret", async () => {
    const body = await (await GET(new Request(URL_BASE))).json();
    expect(body.data.accounts[0]).toMatchObject({ id: "acc_1", hasSecret: true });
    expect(JSON.stringify(body)).not.toContain("enc(x)");
    expect(mockPrisma.instagramAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "ws_ours" } })
    );
  });
});

describe("PUT", () => {
  it("saves the URL and returns a new secret once, encrypted at rest", async () => {
    const response = await call("PUT", { accountId: "acc_1", enabled: true, webhookUrl: "https://n8n.example.com/w" });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data.secret).toMatch(/^[a-f0-9]{64}$/);
    expect(mockPrisma.instagramAccount.update).toHaveBeenCalledWith({
      where: { id: "acc_1" },
      data: expect.objectContaining({
        aiAgentEnabled: true,
        aiAgentWebhookUrl: "https://n8n.example.com/w",
        aiAgentSecret: `enc(${body.data.secret})`,
      }),
    });
  });

  it("keeps the existing secret and does not return it", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({ ...account, aiAgentSecret: "enc(old)" });
    const body = await (await call("PUT", { accountId: "acc_1", enabled: true, webhookUrl: "https://n8n.example.com/w" })).json();
    expect(body.data.secret).toBeUndefined();
    const { data } = mockPrisma.instagramAccount.update.mock.calls[0][0];
    expect(data.aiAgentSecret).toBeUndefined();
  });

  it.each(["http://n8n.example.com/w", "not a url"])("rejects %s", async (webhookUrl) => {
    const response = await call("PUT", { accountId: "acc_1", enabled: true, webhookUrl });
    expect(response.status).toBe(400);
    expect(mockPrisma.instagramAccount.update).not.toHaveBeenCalled();
  });

  it("cannot enable the agent without a URL", async () => {
    const response = await call("PUT", { accountId: "acc_1", enabled: true, webhookUrl: null });
    expect(response.status).toBe(400);
  });

  it("can disable the agent", async () => {
    const response = await call("PUT", { accountId: "acc_1", enabled: false, webhookUrl: null });
    expect(response.status).toBe(200);
  });
});

describe("POST", () => {
  it("regenerates the secret and returns it once", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({ ...account, aiAgentSecret: "enc(old)" });
    const body = await (await call("POST", { accountId: "acc_1", action: "regenerate" })).json();
    expect(body.data.secret).toMatch(/^[a-f0-9]{64}$/);
    expect(body.data.secret).not.toBe("old");
  });

  it("tests the connection with a test payload signed with the account secret", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({
      ...account,
      aiAgentWebhookUrl: "https://n8n.example.com/w",
      aiAgentSecret: "enc(s3cret)",
    });
    mockRequestAiReply.mockResolvedValue({ kind: "used", dm: "hola", publicReply: null });

    const body = await (await call("POST", { accountId: "acc_1", action: "test" })).json();

    expect(body.data.result).toEqual({ kind: "used", dm: "hola", publicReply: null });
    const args = mockRequestAiReply.mock.calls[0][0];
    expect(args).toMatchObject({ url: "https://n8n.example.com/w", secret: "s3cret" });
    expect(args.payload).toMatchObject({ test: true, account: { instagramId: "ig_1", username: "shop" } });
    expect(mockPrisma.instagramAccount.update).toHaveBeenCalledWith({
      where: { id: "acc_1" },
      data: { aiAgentLastError: null, aiAgentLastCheckedAt: expect.any(Date) },
    });
  });

  it("records the error when the test falls back", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({
      ...account,
      aiAgentWebhookUrl: "https://n8n.example.com/w",
      aiAgentSecret: "enc(s3cret)",
    });
    mockRequestAiReply.mockResolvedValue({ kind: "fallback", error: "agent answered HTTP 404" });

    await call("POST", { accountId: "acc_1", action: "test" });

    expect(mockPrisma.instagramAccount.update).toHaveBeenCalledWith({
      where: { id: "acc_1" },
      data: { aiAgentLastError: "agent answered HTTP 404", aiAgentLastCheckedAt: expect.any(Date) },
    });
  });

  it("refuses to test without a URL and secret", async () => {
    const response = await call("POST", { accountId: "acc_1", action: "test" });
    expect(response.status).toBe(400);
    expect(mockRequestAiReply).not.toHaveBeenCalled();
  });
});

describe("built-in engine", () => {
  const builtinAccount = {
    ...account,
    aiAgentEnabled: true,
    aiEngine: "BUILTIN" as const,
    aiProvider: "OPENROUTER",
    aiApiKey: "enc(sk-or-old)",
    aiModel: "openai/gpt-4o-mini",
    aiInstructions: "Vendemos cerámica",
    aiTemperature: 0.5,
  };
  function useAccount(row: object) {
    mockPrisma.instagramAccount.findFirst.mockImplementation(async ({ where }: { where: { id: string; workspaceId: string } }) =>
      where.id === account.id && where.workspaceId === account.workspaceId ? { ...row } : null
    );
  }

  it("GET says whether a key is saved but never returns it", async () => {
    mockPrisma.instagramAccount.findMany.mockResolvedValue([builtinAccount]);
    const text = await (await GET(new Request(URL_BASE))).text();
    expect(text).not.toContain("sk-or-old");
    const row = JSON.parse(text).data.accounts[0];
    expect(row).toMatchObject({ aiEngine: "BUILTIN", aiProvider: "OPENROUTER", aiModel: "openai/gpt-4o-mini", hasApiKey: true });
    expect(row.aiApiKey).toBeUndefined();
  });

  it("PUT saves provider, encrypted key, model and instructions, and never echoes the key", async () => {
    const response = await call("PUT", {
      accountId: "acc_1",
      enabled: true,
      engine: "BUILTIN",
      provider: "OPENROUTER",
      apiKey: "sk-or-new",
      model: "openai/gpt-4o-mini",
      instructions: "Vendemos cerámica",
      temperature: 0.3,
    });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("sk-or-new");
    expect(mockPrisma.instagramAccount.update.mock.calls[0][0].data).toMatchObject({
      aiAgentEnabled: true,
      aiEngine: "BUILTIN",
      aiProvider: "OPENROUTER",
      aiApiKey: "enc(sk-or-new)",
      aiModel: "openai/gpt-4o-mini",
      aiInstructions: "Vendemos cerámica",
      aiTemperature: 0.3,
    });
  });

  it("PUT keeps the saved key when none is sent, and clears it on null", async () => {
    useAccount(builtinAccount);
    await call("PUT", { accountId: "acc_1", enabled: true, engine: "BUILTIN", provider: "OPENROUTER", model: "x/y" });
    expect(mockPrisma.instagramAccount.update.mock.calls[0][0].data.aiApiKey).toBeUndefined();
    await call("PUT", { accountId: "acc_1", enabled: false, engine: "BUILTIN", apiKey: null });
    expect(mockPrisma.instagramAccount.update.mock.calls[1][0].data.aiApiKey).toBeNull();
  });

  it("PUT cannot enable the built-in engine without provider, key and model", async () => {
    expect((await call("PUT", { accountId: "acc_1", enabled: true, engine: "BUILTIN", provider: "OPENROUTER", model: "x/y" })).status).toBe(400);
    expect((await call("PUT", { accountId: "acc_1", enabled: true, engine: "BUILTIN", apiKey: "k", model: "x/y" })).status).toBe(400);
    expect(mockPrisma.instagramAccount.update).not.toHaveBeenCalled();
  });

  it("PUT rejects an unknown provider and over-long instructions", async () => {
    expect((await call("PUT", { accountId: "acc_1", enabled: false, engine: "BUILTIN", provider: "EVIL" })).status).toBe(400);
    expect((await call("PUT", { accountId: "acc_1", enabled: false, engine: "BUILTIN", instructions: "x".repeat(4001) })).status).toBe(400);
  });

  it("POST test previews a reply with the account's key and the typed comment", async () => {
    useAccount(builtinAccount);
    mockRequestBuiltinReply.mockResolvedValue({ kind: "used", dm: "Hola", publicReply: "DM" });
    const response = await call("POST", { accountId: "acc_1", action: "test", commentText: "¿precio?" });
    expect(response.status).toBe(200);
    const args = mockRequestBuiltinReply.mock.calls[0][0];
    expect(args).toMatchObject({ provider: "OPENROUTER", apiKey: "sk-or-old", model: "openai/gpt-4o-mini" });
    expect(args.payload.comment.text).toBe("¿precio?");
    expect(args.payload.test).toBe(true);
    expect(mockRequestAiReply).not.toHaveBeenCalled();
    expect((await response.json()).data.result).toEqual({ kind: "used", dm: "Hola", publicReply: "DM" });
  });

  it("POST test can use a campaign of the same account, never another account's", async () => {
    useAccount(builtinAccount);
    mockRequestBuiltinReply.mockResolvedValue({ kind: "used", dm: "Hola", publicReply: null });
    mockPrisma.automation.findFirst.mockResolvedValue({
      id: "auto_1",
      name: "Guía",
      goal: null,
      dmMessage: "Aquí está: {link}",
      publicReplyMessages: [],
      postUrl: null,
      _count: { trackedLinks: 1 },
    });
    await call("POST", { accountId: "acc_1", action: "test", automationId: "auto_1" });
    expect(mockPrisma.automation.findFirst.mock.calls[0][0].where).toMatchObject({ id: "auto_1", instagramAccountId: "acc_1" });
    expect(mockRequestBuiltinReply.mock.calls[0][0].payload).toMatchObject({ campaign: { name: "Guía" }, hasLinks: true });

    mockPrisma.automation.findFirst.mockResolvedValue(null);
    expect((await call("POST", { accountId: "acc_1", action: "test", automationId: "other" })).status).toBe(404);
  });

  it("POST test refuses without a saved key", async () => {
    useAccount({ ...builtinAccount, aiApiKey: null });
    expect((await call("POST", { accountId: "acc_1", action: "test" })).status).toBe(400);
    expect(mockRequestBuiltinReply).not.toHaveBeenCalled();
  });

  it("POST test previews the campaign's opening DM and intent", async () => {
    useAccount(builtinAccount);
    mockRequestBuiltinReply.mockResolvedValue({ kind: "used", dm: "Hola", publicReply: null, openingDm: "¡Sí!" });
    mockPrisma.automation.findFirst.mockResolvedValue({
      id: "auto_1",
      name: "Guía",
      goal: null,
      dmMessage: "Aquí está: {link}",
      publicReplyMessages: [],
      postUrl: null,
      openingDmEnabled: true,
      openingDmMessage: "¿Te lo paso?",
      openingDmButtonLabel: "Sí",
      aiIntentEnabled: true,
      aiIntent: "pregunta por envíos",
      _count: { trackedLinks: 1 },
    });
    await call("POST", { accountId: "acc_1", action: "test", automationId: "auto_1" });
    expect(mockRequestBuiltinReply.mock.calls[0][0].payload.campaign).toMatchObject({
      wantsOpeningDm: true,
      openingDmMessage: "¿Te lo paso?",
      intent: "pregunta por envíos",
    });
  });

  it("POST suggest drafts texts with the account's key and never returns the key", async () => {
    useAccount(builtinAccount);
    mockRequestSuggestions.mockResolvedValue({
      kind: "ok",
      suggestions: { publicReplies: ["a", "b", "c"], keywords: ["catalogo"], dmMessage: "Hola {link}" },
    });
    const draft = { name: "Catálogo", dmMessage: "Aquí va {link}", publicReplyMessages: [], keywords: [] };
    const response = await call("POST", { accountId: "acc_1", action: "suggest", draft });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("sk-or-old");
    expect(JSON.parse(text).data.suggestions.publicReplies).toEqual(["a", "b", "c"]);
    expect(mockRequestSuggestions.mock.calls[0][0]).toMatchObject({ apiKey: "sk-or-old", draft });
  });

  it("POST suggest needs the built-in engine and a saved key", async () => {
    useAccount({ ...builtinAccount, aiEngine: "N8N" });
    const draft = { name: "x", dmMessage: "y", publicReplyMessages: [], keywords: [] };
    expect((await call("POST", { accountId: "acc_1", action: "suggest", draft })).status).toBe(400);
    useAccount({ ...builtinAccount, aiApiKey: null });
    expect((await call("POST", { accountId: "acc_1", action: "suggest", draft })).status).toBe(400);
    expect((await call("POST", { accountId: "acc_other", action: "suggest", draft })).status).toBe(404);
    expect(mockRequestSuggestions).not.toHaveBeenCalled();
  });
});
