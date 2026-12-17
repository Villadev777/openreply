import { beforeEach, describe, expect, it, vi } from "vitest";

const { ctx, mockPrisma, mockRequestAiReply } = vi.hoisted(() => ({
  ctx: { value: { workspaceId: "ws_ours", role: "OWNER" } as { workspaceId: string; role: string } | null },
  mockPrisma: {
    instagramAccount: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  },
  mockRequestAiReply: vi.fn(),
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
