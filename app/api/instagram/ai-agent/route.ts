import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";
import { isValidAgentUrl, requestAiReply, type AiReplyRequest } from "@/lib/ai-reply/client";
import { AI_INSTRUCTIONS_MAX, requestBuiltinReply, requestSuggestions } from "@/lib/ai-reply/builtin";
import { ConnectionError, readBody, withZernioManagement } from "@/lib/zernio/route-handler";
import type { WorkspaceContext } from "@/lib/workspace-access";

export const runtime = "nodejs";

/**
 * Per-account AI settings. Owners/admins only. Two engines: n8n (webhook +
 * signing secret, the secret returned exactly once) or built-in (provider + the
 * client's own API key, stored encrypted and never returned).
 */

const MESSAGES = {
  forbidden: "Only workspace owners and admins can manage AI agents.",
  failure: "Could not update the AI agent. Please retry.",
};

const accountId = z.string().min(1);
const putSchema = z.object({
  accountId,
  enabled: z.boolean(),
  engine: z.enum(["N8N", "BUILTIN"]).optional(),
  webhookUrl: z.string().trim().max(2000).nullable().optional(),
  provider: z.enum(["OPENAI", "ANTHROPIC", "GEMINI", "OPENROUTER"]).nullable().optional(),
  // undefined keeps the saved key, null deletes it
  apiKey: z.string().trim().min(1).max(500).nullable().optional(),
  model: z.string().trim().max(200).nullable().optional(),
  instructions: z.string().trim().max(AI_INSTRUCTIONS_MAX).nullable().optional(),
  temperature: z.number().min(0).max(1).nullable().optional(),
});
const postSchema = z.object({
  accountId,
  action: z.enum(["regenerate", "test", "suggest"]),
  commentText: z.string().trim().min(1).max(2000).optional(),
  automationId: z.string().min(1).optional(),
  draft: z
    .object({
      name: z.string().trim().max(200),
      dmMessage: z.string().trim().max(1000),
      publicReplyMessages: z.array(z.string().max(300)).max(20),
      keywords: z.array(z.string().max(100)).max(50),
    })
    .optional(),
});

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
      aiEngine: true,
      aiProvider: true,
      aiApiKey: true,
      aiModel: true,
      aiInstructions: true,
      aiTemperature: true,
    },
  });
  return NextResponse.json({
    success: true,
    data: {
      accounts: accounts.map(({ aiAgentSecret, aiApiKey, ...rest }) => ({
        ...rest,
        hasSecret: Boolean(aiAgentSecret),
        hasApiKey: Boolean(aiApiKey),
      })),
    },
  });
}, MESSAGES);

export const PUT = withZernioManagement(async (context, request) => {
  const input = await readBody(request, putSchema);
  const account = await findAccount(context, input.accountId);
  const engine = input.engine ?? account.aiEngine;

  if (engine === "BUILTIN") {
    const provider = input.provider === undefined ? account.aiProvider : input.provider;
    const hasKey = input.apiKey === undefined ? Boolean(account.aiApiKey) : input.apiKey !== null;
    const model = input.model === undefined ? account.aiModel : input.model || null;
    if (input.enabled && (!provider || !hasKey || !model)) {
      throw new ConnectionError("Choose a provider, paste the API key and choose a model before enabling the AI.");
    }
    await prisma.instagramAccount.update({
      where: { id: account.id },
      data: {
        aiAgentEnabled: input.enabled,
        aiEngine: engine,
        ...(input.provider !== undefined ? { aiProvider: input.provider } : {}),
        ...(input.apiKey !== undefined ? { aiApiKey: input.apiKey === null ? null : encryptToken(input.apiKey) } : {}),
        ...(input.model !== undefined ? { aiModel: model } : {}),
        ...(input.instructions !== undefined ? { aiInstructions: input.instructions || null } : {}),
        ...(input.temperature !== undefined ? { aiTemperature: input.temperature } : {}),
      },
    });
    return NextResponse.json({ success: true, data: {} });
  }

  const webhookUrl = input.webhookUrl === undefined ? account.aiAgentWebhookUrl : input.webhookUrl || null;
  if (webhookUrl && !isValidAgentUrl(webhookUrl)) {
    throw new ConnectionError("The n8n webhook URL must start with https://");
  }
  if (input.enabled && !webhookUrl) throw new ConnectionError("Add the n8n webhook URL before enabling the agent.");

  const secret = account.aiAgentSecret ? undefined : newSecret();
  await prisma.instagramAccount.update({
    where: { id: account.id },
    data: {
      aiAgentEnabled: input.enabled,
      aiEngine: engine,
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

  if (input.action === "suggest") {
    if (!input.draft) throw new ConnectionError("Nothing to improve yet.");
    if (account.aiEngine !== "BUILTIN") {
      throw new ConnectionError("Suggestions need the built-in AI. Set it up in Settings → AI replies.");
    }
    if (!account.aiProvider || !account.aiApiKey || !account.aiModel) {
      throw new ConnectionError("Choose a provider, paste the API key and choose a model first.");
    }
    const answer = await requestSuggestions({
      provider: account.aiProvider,
      apiKey: decryptToken(account.aiApiKey),
      model: account.aiModel,
      instructions: account.aiInstructions,
      username: account.username,
      draft: input.draft,
    });
    if (answer.kind === "error") throw new ConnectionError(`The AI could not suggest anything: ${answer.error}`, 502);
    return NextResponse.json({ success: true, data: { suggestions: answer.suggestions } });
  }

  let campaign: AiReplyRequest["campaign"] = {
    id: "test",
    name: "Test connection",
    goal: null,
    dmMessage: "Here is the link you asked for",
    publicReplyMessages: ["Sent you a DM!"],
  };
  let hasLinks = true;
  let postUrl: string | null = null;
  if (input.automationId) {
    const automation = await prisma.automation.findFirst({
      where: { id: input.automationId, instagramAccountId: account.id, workspaceId: context.workspaceId },
      select: {
        id: true,
        name: true,
        goal: true,
        dmMessage: true,
        publicReplyMessages: true,
        postUrl: true,
        openingDmEnabled: true,
        openingDmMessage: true,
        openingDmButtonLabel: true,
        aiIntentEnabled: true,
        aiIntent: true,
        _count: { select: { trackedLinks: true } },
      },
    });
    if (!automation) throw new ConnectionError("Campaign not found.", 404);
    const wantsOpeningDm =
      automation.openingDmEnabled && Boolean(automation.openingDmMessage) && Boolean(automation.openingDmButtonLabel);
    campaign = {
      id: automation.id,
      name: automation.name,
      goal: automation.goal,
      dmMessage: automation.dmMessage,
      publicReplyMessages: automation.publicReplyMessages,
      wantsOpeningDm,
      openingDmMessage: wantsOpeningDm ? automation.openingDmMessage : null,
      intent: automation.aiIntentEnabled && automation.aiIntent?.trim() ? automation.aiIntent : null,
    };
    hasLinks = automation._count.trackedLinks > 0;
    postUrl = automation.postUrl;
  }

  const payload: AiReplyRequest = {
    event: "comment",
    test: true,
    campaign,
    comment: { id: "test", text: input.commentText ?? "Hi! How much does it cost?", matchedKeyword: null },
    commenter: { id: "test", username: "openreply_test" },
    post: { id: null, url: postUrl },
    account: { instagramId: account.instagramId, username: account.username },
    hasLinks,
  };

  let result;
  if (account.aiEngine === "BUILTIN") {
    if (!account.aiProvider || !account.aiApiKey || !account.aiModel) {
      throw new ConnectionError("Choose a provider, paste the API key and choose a model first.");
    }
    result = await requestBuiltinReply({
      provider: account.aiProvider,
      apiKey: decryptToken(account.aiApiKey),
      model: account.aiModel,
      instructions: account.aiInstructions,
      temperature: account.aiTemperature,
      payload,
    });
  } else {
    if (!account.aiAgentWebhookUrl || !account.aiAgentSecret) {
      throw new ConnectionError("Save the n8n webhook URL first.");
    }
    result = await requestAiReply({
      url: account.aiAgentWebhookUrl,
      secret: decryptToken(account.aiAgentSecret),
      payload,
    });
  }
  await prisma.instagramAccount.update({
    where: { id: account.id },
    data: {
      aiAgentLastError: result.kind === "fallback" ? result.error : null,
      aiAgentLastCheckedAt: new Date(),
    },
  });
  return NextResponse.json({ success: true, data: { result } });
}, MESSAGES);
