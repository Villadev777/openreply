"use client";

/**
 * AI tools inside the campaign editor: status of the account's AI, a preview
 * of what the AI would send for this campaign, and drafting suggestions.
 * Nothing here sends anything to Instagram or saves the campaign.
 */

import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n/provider";

type AccountAi = { id: string; aiAgentEnabled: boolean; aiEngine: "N8N" | "BUILTIN" };
type Preview =
  | { kind: "used"; dm: string | null; publicReply: string | null; openingDm?: string | null }
  | { kind: "skip"; reason: string | null }
  | { kind: "fallback"; error: string };
type Suggestions = { publicReplies: string[]; keywords: string[]; dmMessage: string | null };

export type CampaignDraft = {
  name: string;
  dmMessage: string;
  publicReplyMessages: string[];
  keywords: string[];
};

const inputClass =
  "w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-zinc-500 focus:border-accent/40 focus:outline-none";
const linkButtonClass = "text-xs font-medium text-accent hover:underline disabled:opacity-50 disabled:no-underline";

export default function CampaignAiPanel({
  accountId,
  campaignId,
  draft,
  publicReplyEnabled,
  webhookOverride,
  onWebhookOverride,
  onUseReply,
  onUseKeywords,
  onUseDm,
}: {
  accountId: string;
  /** Only a saved campaign can be previewed: the server reads its texts. */
  campaignId?: string;
  draft: CampaignDraft;
  publicReplyEnabled: boolean;
  webhookOverride: string;
  onWebhookOverride: (value: string) => void;
  onUseReply: (text: string) => void;
  onUseKeywords: (keywords: string[]) => void;
  onUseDm: (text: string) => void;
}) {
  const { t } = useI18n();
  // null: unknown (still loading, or a member who cannot read AI settings).
  const [accountAi, setAccountAi] = useState<AccountAi | null>(null);
  const [comment, setComment] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  const [busy, setBusy] = useState<"preview" | "suggest" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    fetch("/api/instagram/ai-agent", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (cancelled || !d.success) return;
        setAccountAi((d.data.accounts as AccountAi[]).find((a) => a.id === accountId) ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  async function post(body: object) {
    const res = await fetch("/api/instagram/ai-agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, ...body }),
    });
    const data = await res.json().catch(() => null);
    if (!data?.success) throw new Error(data?.error ?? t("Could not reach the AI."));
    return data.data;
  }

  async function runPreview() {
    setBusy("preview");
    setError(null);
    setPreview(null);
    try {
      const data = await post({
        action: "test",
        automationId: campaignId,
        commentText: comment.trim() || t("Hi! How much does it cost?"),
      });
      setPreview(data.result as Preview);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function runSuggest() {
    setBusy("suggest");
    setError(null);
    setSuggestions(null);
    try {
      const data = await post({ action: "suggest", draft });
      setSuggestions(data.suggestions as Suggestions);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const builtin = accountAi?.aiEngine === "BUILTIN";

  return (
    <div className="space-y-3 border-t border-border pt-2">
      {accountAi && !accountAi.aiAgentEnabled && (
        <p className="rounded-md bg-amber-500/10 px-2.5 py-2 text-xs text-amber-700 dark:text-amber-400">
          {t("AI is off for this account in Settings → AI replies, so the fixed texts are sent.")}
        </p>
      )}
      {!publicReplyEnabled && (
        <p className="text-xs text-muted">
          {t("The AI won't reply in public until you turn on replying to their comments.")}
        </p>
      )}

      {/* The per-campaign webhook only applies to the n8n engine. */}
      {!builtin && (
        <div className="space-y-1.5">
          <label htmlFor="ai-webhook-override" className="text-xs font-medium text-foreground">
            {t("Webhook for this campaign (optional)")}
          </label>
          <input
            id="ai-webhook-override"
            type="url"
            value={webhookOverride}
            onChange={(e) => onWebhookOverride(e.target.value)}
            placeholder="https://n8n.example.com/webhook/..."
            className={inputClass}
          />
          <p className="text-xs text-muted">
            {t("Leave empty to use the agent set for this account in Settings. It is signed with that account's secret.")}
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        <label htmlFor="ai-preview-comment" className="text-xs font-medium text-foreground">
          {t("Try it with an example comment")}
        </label>
        {campaignId ? (
          <>
            <textarea
              id="ai-preview-comment"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t("Hi! How much does it cost?")}
              rows={2}
              maxLength={2000}
              className={`${inputClass} resize-none`}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">{t("Uses the saved campaign. Nothing is sent to Instagram.")}</span>
              <button
                type="button"
                onClick={runPreview}
                disabled={busy !== null}
                className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:border-border-hover disabled:opacity-50"
              >
                {busy === "preview" ? t("Thinking…") : t("Generate preview")}
              </button>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted">{t("Save the campaign to test it.")}</p>
        )}
      </div>

      <div aria-live="polite" className="space-y-2">
        {error && <p className="text-xs text-error">{error}</p>}
        {preview?.kind === "used" && (
          <dl className="space-y-2 rounded-md bg-accent/5 p-2.5 text-xs">
            {preview.openingDm && <PreviewRow label={t("Opening DM")} text={preview.openingDm} />}
            {preview.dm && <PreviewRow label={t("DM with the link")} text={preview.dm} />}
            {preview.publicReply && <PreviewRow label={t("Public reply")} text={preview.publicReply} />}
          </dl>
        )}
        {preview?.kind === "skip" && (
          <p className="text-xs text-muted">{t("The AI would not answer: {reason}", { reason: preview.reason ?? "—" })}</p>
        )}
        {preview?.kind === "fallback" && (
          <p className="text-xs text-error">{t("The AI failed, so the fixed texts would be sent: {error}", { error: preview.error })}</p>
        )}
      </div>

      <div className="space-y-2">
        <button
          type="button"
          onClick={runSuggest}
          disabled={busy !== null || !builtin}
          className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:border-border-hover disabled:opacity-50"
        >
          {busy === "suggest" ? t("Thinking…") : t("Suggest with AI")}
        </button>
        {accountAi && !builtin && (
          <p className="text-xs text-muted">{t("Suggestions need the built-in AI (Settings → AI replies).")}</p>
        )}
        {suggestions && (
          <div className="space-y-3 rounded-md border border-border p-2.5 text-xs">
            {suggestions.publicReplies.length > 0 && (
              <ul className="space-y-1.5">
                {suggestions.publicReplies.map((reply) => (
                  <li key={reply} className="flex items-start justify-between gap-2">
                    <span className="text-foreground">{reply}</span>
                    <button type="button" className={linkButtonClass} onClick={() => onUseReply(reply)}>
                      {t("Add")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {suggestions.keywords.length > 0 && (
              <div className="flex items-start justify-between gap-2">
                <span className="text-foreground">{suggestions.keywords.join(", ")}</span>
                <button type="button" className={linkButtonClass} onClick={() => onUseKeywords(suggestions.keywords)}>
                  {t("Use these keywords")}
                </button>
              </div>
            )}
            {suggestions.dmMessage && (
              <div className="space-y-1">
                <p className="whitespace-pre-wrap text-foreground">{suggestions.dmMessage}</p>
                <button
                  type="button"
                  className={linkButtonClass}
                  onClick={() => suggestions.dmMessage && onUseDm(suggestions.dmMessage)}
                >
                  {t("Use this DM")}
                </button>
              </div>
            )}
            <p className="text-muted">{t("Suggestions are added to the form. Nothing is saved until you save.")}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function PreviewRow({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <dt className="font-medium text-muted">{label}</dt>
      <dd className="whitespace-pre-wrap text-foreground">{text}</dd>
    </div>
  );
}
