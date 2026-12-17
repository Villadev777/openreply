import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, mockSyncCampaignLinks } = vi.hoisted(() => {
  const mockPrisma = {
    automation: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    instagramAccount: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  return { mockPrisma, mockSyncCampaignLinks: vi.fn() };
});

vi.mock("@/lib/db/client", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/auth", () => ({
  getCurrentWorkspaceId: vi.fn(),
}));

vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: () => true,
  getCurrentWorkspaceContext: vi.fn(async () => ({
    workspaceId: "workspace_123",
    role: "OWNER",
  })),
}));

vi.mock("@/lib/campaigns/links", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/campaigns/links")>()),
  syncCampaignLinks: mockSyncCampaignLinks,
}));

import { PATCH } from "../app/api/automations/route";

function patchRequest(body: unknown) {
  return new NextRequest("https://example.com/api/automations?id=automation_123", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.automation.findFirst.mockResolvedValue({
    id: "automation_123",
    workspaceId: "workspace_123",
    instagramAccountId: "account_old",
  });
  mockPrisma.automation.update.mockImplementation(async ({ data }) => ({
    id: "automation_123",
    ...data,
  }));
  mockPrisma.$transaction.mockImplementation(async (fn) => fn(mockPrisma));
});

describe("PATCH /api/automations", () => {
  it("moves the campaign to another account in the same workspace", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({ id: "account_new" });

    const response = await PATCH(patchRequest({ instagramAccountId: "account_new" }));

    expect(response.status).toBe(200);
    expect(mockPrisma.instagramAccount.findFirst).toHaveBeenCalledWith({
      where: { id: "account_new", workspaceId: "workspace_123" },
      select: { id: true },
    });
    expect(mockPrisma.automation.update).toHaveBeenCalledWith({
      where: { id: "automation_123" },
      data: expect.objectContaining({ instagramAccountId: "account_new" }),
    });
  });

  it("rejects an account that belongs to another workspace", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue(null);

    const response = await PATCH(patchRequest({ instagramAccountId: "account_foreign" }));

    expect(response.status).toBe(404);
    expect(mockPrisma.automation.update).not.toHaveBeenCalled();
  });

  it("skips the account lookup when the account is unchanged", async () => {
    const response = await PATCH(patchRequest({ instagramAccountId: "account_old" }));

    expect(response.status).toBe(200);
    expect(mockPrisma.instagramAccount.findFirst).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/automations AI reply fields", () => {
  it("saves the AI toggle and a per-campaign https override", async () => {
    const response = await PATCH(
      patchRequest({ aiReplyEnabled: true, aiWebhookUrlOverride: "https://n8n.example.com/webhook/x" })
    );
    expect(response.status).toBe(200);
    expect(mockPrisma.automation.update).toHaveBeenCalledWith({
      where: { id: "automation_123" },
      data: expect.objectContaining({
        aiReplyEnabled: true,
        aiWebhookUrlOverride: "https://n8n.example.com/webhook/x",
      }),
    });
  });

  it("rejects a non-https override", async () => {
    const response = await PATCH(patchRequest({ aiReplyEnabled: true, aiWebhookUrlOverride: "http://n8n.example.com/w" }));
    expect(response.status).toBe(400);
    expect(mockPrisma.automation.update).not.toHaveBeenCalled();
  });

  it("clears the override when AI replies are turned off", async () => {
    await PATCH(patchRequest({ aiReplyEnabled: false, aiWebhookUrlOverride: "https://n8n.example.com/w" }));
    expect(mockPrisma.automation.update.mock.calls[0][0].data).toMatchObject({
      aiReplyEnabled: false,
      aiWebhookUrlOverride: null,
    });
  });
});

it("rejects a campaign override that points at an internal service", async () => {
  const response = await PATCH(patchRequest({ aiReplyEnabled: true, aiWebhookUrlOverride: "https://openreply-db:5432/" }));
  expect(response.status).toBe(400);
  expect(mockPrisma.automation.update).not.toHaveBeenCalled();
});
