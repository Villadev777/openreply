import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    automation: { findFirst: vi.fn(), update: vi.fn() },
    instagramAccount: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/auth", () => ({ getCurrentWorkspaceId: vi.fn() }));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: () => true,
  getCurrentWorkspaceContext: vi.fn(async () => ({ workspaceId: "workspace_123", role: "OWNER" })),
}));
vi.mock("@/lib/campaigns/links", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/campaigns/links")>()),
  syncCampaignLinks: vi.fn(),
}));

import { PATCH } from "../app/api/automations/route";

const patch = (body: unknown) =>
  PATCH(
    new NextRequest("https://example.com/api/automations?id=automation_123", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );

const existing = {
  id: "automation_123",
  workspaceId: "workspace_123",
  instagramAccountId: "acc",
  aiReplyEnabled: true,
  aiIntentEnabled: false,
  aiIntent: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.automation.findFirst.mockResolvedValue(existing);
  mockPrisma.automation.update.mockImplementation(async ({ data }) => ({ id: "automation_123", ...data }));
  mockPrisma.$transaction.mockImplementation(async (fn) => fn(mockPrisma));
});

describe("campaign intent mode", () => {
  it("saves the intent", async () => {
    const response = await patch({ aiIntentEnabled: true, aiIntent: "pregunta por envíos" });
    expect(response.status).toBe(200);
    expect(mockPrisma.automation.update.mock.calls[0][0].data).toMatchObject({
      aiIntentEnabled: true,
      aiIntent: "pregunta por envíos",
    });
  });

  it("needs a description of the intent", async () => {
    expect((await patch({ aiIntentEnabled: true, aiIntent: "  " })).status).toBe(400);
    expect(mockPrisma.automation.update).not.toHaveBeenCalled();
  });

  it("needs the campaign AI to be on", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue({ ...existing, aiReplyEnabled: false });
    expect((await patch({ aiIntentEnabled: true, aiIntent: "envíos" })).status).toBe(400);
  });

  it("rejects an intent over 500 characters", async () => {
    expect((await patch({ aiIntentEnabled: true, aiIntent: "x".repeat(501) })).status).toBe(400);
  });

  it("turning the AI off also turns intent mode off", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue({ ...existing, aiIntentEnabled: true, aiIntent: "envíos" });
    await patch({ aiReplyEnabled: false });
    expect(mockPrisma.automation.update.mock.calls[0][0].data).toMatchObject({ aiIntentEnabled: false });
  });
});
