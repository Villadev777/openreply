/**
 * Which agent a campaign talks to. Always its own account's: the URL may be
 * overridden per campaign, but the signing secret is the account's, so a
 * campaign can never sign as (or reach the agent of) another client's account.
 */
export function resolveAgent(
  campaign: { aiReplyEnabled: boolean; aiWebhookUrlOverride: string | null },
  account: {
    aiAgentEnabled: boolean;
    aiAgentWebhookUrl: string | null;
    aiAgentSecret: string | null;
  }
): { url: string; encryptedSecret: string } | null {
  if (!campaign.aiReplyEnabled || !account.aiAgentEnabled || !account.aiAgentSecret) return null;
  const url = campaign.aiWebhookUrlOverride || account.aiAgentWebhookUrl;
  if (!url) return null;
  return { url, encryptedSecret: account.aiAgentSecret };
}
