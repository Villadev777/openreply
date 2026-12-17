import type { AiEngine, AiProvider } from "@/app/generated/prisma/client";

type Campaign = { aiReplyEnabled: boolean; aiWebhookUrlOverride: string | null };
type Account = {
  aiAgentEnabled: boolean;
  aiAgentWebhookUrl: string | null;
  aiAgentSecret: string | null;
  /** Missing on rows read before the built-in engine existed: treated as N8N. */
  aiEngine?: AiEngine;
};

/**
 * Which n8n agent a campaign talks to. Always its own account's: the URL may be
 * overridden per campaign, but the signing secret is the account's, so a
 * campaign can never sign as (or reach the agent of) another client's account.
 */
export function resolveAgent(campaign: Campaign, account: Account): { url: string; encryptedSecret: string } | null {
  if (account.aiEngine === "BUILTIN") return null;
  if (!campaign.aiReplyEnabled || !account.aiAgentEnabled || !account.aiAgentSecret) return null;
  const url = campaign.aiWebhookUrlOverride || account.aiAgentWebhookUrl;
  if (!url) return null;
  return { url, encryptedSecret: account.aiAgentSecret };
}

/** The built-in engine's settings, always the account's own key. */
export function resolveBuiltin(
  campaign: Campaign,
  account: Account & {
    aiProvider: AiProvider | null;
    aiApiKey: string | null;
    aiModel: string | null;
    aiInstructions: string | null;
    aiTemperature: number | null;
  }
): {
  provider: AiProvider;
  encryptedKey: string;
  model: string;
  instructions: string | null;
  temperature: number | null;
} | null {
  if (account.aiEngine !== "BUILTIN" || !campaign.aiReplyEnabled || !account.aiAgentEnabled) return null;
  if (!account.aiProvider || !account.aiApiKey || !account.aiModel?.trim()) return null;
  return {
    provider: account.aiProvider,
    encryptedKey: account.aiApiKey,
    model: account.aiModel.trim(),
    instructions: account.aiInstructions,
    temperature: account.aiTemperature,
  };
}
