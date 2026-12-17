import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";
import { isValidAgentUrl, requestAiReply, type AiReplyRequest } from "@/lib/ai-reply/client";
import { ConnectionError, readBody, withZernioManagement } from "@/lib/zernio/route-handler";
import type { WorkspaceContext } from "@/lib/workspace-access";

export const runtime = "nodejs";

/**
 * Per-account n8n agent settings. Owners/admins only. The signing secret is
 * returned exactly once (on creation or regeneration) and is stored encrypted.
 */

const MESSAGES = {
  forbidden: "Only workspace owners and admins can manage AI agents.",
  failure: "Could not update the AI agent. Please retry.",
};

const accountId = z.string().min(1);
const putSchema = z.object({
  accountId,
  enabled: z.boolean(),
  webhookUrl: z.string().trim().max(2000).nullable(),
});
const postSchema = z.object({ accountId, action: z.enum(["regenerate", "test"]) });

function newSecret(): string {
  return randomBytes(32).toString("hex");
}

async function findAccount(context: WorkspaceContext, id: string) {
  const account = await prisma.instagramAccount.findFirst({
    where: { id, workspaceId: context.workspaceId },
  });
  if (!account) throw new ConnectionError("Instagram account not found.", 404);
  return account;
}

export const GET = withZernioManagement(async (context) => {
  const accounts = await prisma.instagramAccount.findMany({
    where: { workspaceId: context.workspaceId },
    orderBy: { connectedAt: "desc" },
    select: {
      id: true,
      username: true,
      aiAgentEnabled: true,
      aiAgentWebhookUrl: true,
      aiAgentSecret: true,
      aiAgentLastError: true,
      aiAgentLastCheckedAt: true,
    },
  });
  return NextResponse.json({
    success: true,
    data: {
      accounts: accounts.map(({ aiAgentSecret, ...rest }) => ({ ...rest, hasSecret: Boolean(aiAgentSecret) })),
    },
  });
}, MESSAGES);

export const PUT = withZernioManagement(async (context, request) => {
  const input = await readBody(request, putSchema);
  const webhookUrl = input.webhookUrl || null;
  if (webhookUrl && !isValidAgentUrl(webhookUrl)) {
    throw new ConnectionError("The n8n webhook URL must start with https://");
  }
  if (input.enabled && !webhookUrl) throw new ConnectionError("Add the n8n webhook URL before enabling the agent.");

  const account = await findAccount(context, input.accountId);
  const secret = account.aiAgentSecret ? undefined : newSecret();
  await prisma.instagramAccount.update({
    where: { id: account.id },
    data: {
      aiAgentEnabled: input.enabled,
      aiAgentWebhookUrl: webhookUrl,
      ...(secret ? { aiAgentSecret: encryptToken(secret) } : {}),
    },
  });
  return NextResponse.json({ success: true, data: { secret } });
}, MESSAGES);

export const POST = withZernioManagement(async (context, request) => {
  const input = await readBody(request, postSchema);
  const account = await findAccount(context, input.accountId);

  if (input.action === "regenerate") {
    const secret = newSecret();
    await prisma.instagramAccount.update({
      where: { id: account.id },
      data: { aiAgentSecret: encryptToken(secret) },
    });
    return NextResponse.json({ success: true, data: { secret } });
  }

  if (!account.aiAgentWebhookUrl || !account.aiAgentSecret) {
    throw new ConnectionError("Save the n8n webhook URL first.");
  }
  const payload: AiReplyRequest = {
    event: "comment",
    test: true,
    campaign: {
      id: "test",
      name: "Test connection",
      goal: null,
      dmMessage: "Here is the link you asked for",
      publicReplyMessages: ["Sent you a DM!"],
    },
    comment: { id: "test", text: "Hi! How much does it cost?", matchedKeyword: null },
    commenter: { id: "test", username: "openreply_test" },
    post: { id: null, url: null },
    account: { instagramId: account.instagramId, username: account.username },
    hasLinks: true,
  };
  const result = await requestAiReply({
    url: account.aiAgentWebhookUrl,
    secret: decryptToken(account.aiAgentSecret),
    payload,
  });
  await prisma.instagramAccount.update({
    where: { id: account.id },
    data: {
      aiAgentLastError: result.kind === "fallback" ? result.error : null,
      aiAgentLastCheckedAt: new Date(),
    },
  });
  return NextResponse.json({ success: true, data: { result } });
}, MESSAGES);
