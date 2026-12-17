"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n/provider";

interface AgentAccount {
  id: string;
  username: string;
  aiAgentEnabled: boolean;
  aiAgentWebhookUrl: string | null;
  aiAgentLastError: string | null;
  aiAgentLastCheckedAt: string | null;
  hasSecret: boolean;
}

type TestResult =
  | { kind: "used"; dm: string | null; publicReply: string | null }
  | { kind: "skip"; reason: string | null }
  | { kind: "fallback"; error: string };

interface RowState {
  url: string;
  enabled: boolean;
  busy: "save" | "test" | "regenerate" | null;
  error: string | null;
  secret: string | null;
  test: TestResult | null;
}

const FIELD =
  "w-full rounded border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none transition-colors focus:border-accent/40";
const BUTTON =
  "rounded border border-border px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-hover hover:text-foreground disabled:opacity-50";

async function send(method: "PUT" | "POST", body: object) {
  const res = await fetch("/api/instagram/ai-agent", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

/** Per-account n8n agent. Each Instagram account gets its own URL and secret. */
export function AiAgentSettings({ canManage }: { canManage: boolean }) {
  const { t, locale } = useI18n();
  const [accounts, setAccounts] = useState<AgentAccount[] | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});

  function apply(payload: { success: boolean; data?: { accounts: AgentAccount[] } }) {
    if (!payload.success || !payload.data) return;
    const list: AgentAccount[] = payload.data.accounts;
    setAccounts(list);
    setRows((prev) =>
      Object.fromEntries(
        list.map((a) => [
          a.id,
          {
            url: a.aiAgentWebhookUrl ?? "",
            enabled: a.aiAgentEnabled,
            busy: null,
            error: null,
            secret: prev[a.id]?.secret ?? null,
            test: prev[a.id]?.test ?? null,
          },
        ])
      )
    );
  }

  const load = () => fetch("/api/instagram/ai-agent", { cache: "no-store" }).then((r) => r.json()).then(apply);

  useEffect(() => {
    // ponytail: members can't read agent settings (403), so the section stays hidden for them.
    if (canManage) void fetch("/api/instagram/ai-agent", { cache: "no-store" }).then((r) => r.json()).then(apply);
  }, [canManage]);

  if (!canManage || !accounts || accounts.length === 0) return null;

  function patch(id: string, next: Partial<RowState>) {
    setRows((prev) => ({ ...prev, [id]: { ...prev[id], ...next } }));
  }

  async function save(id: string, enabled: boolean) {
    const row = rows[id];
    patch(id, { busy: "save", error: null, enabled });
    const payload = await send("PUT", { accountId: id, enabled, webhookUrl: row.url.trim() || null });
    if (!payload.success) {
      patch(id, { busy: null, error: payload.error, enabled: row.enabled });
      return;
    }
    patch(id, { busy: null, secret: payload.data.secret ?? rows[id].secret });
    await load();
  }

  async function regenerate(id: string) {
    if (!confirm(t("Regenerate the secret? The n8n workflow stops working until you paste the new one."))) return;
    patch(id, { busy: "regenerate", error: null });
    const payload = await send("POST", { accountId: id, action: "regenerate" });
    patch(id, payload.success ? { busy: null, secret: payload.data.secret } : { busy: null, error: payload.error });
  }

  async function test(id: string) {
    patch(id, { busy: "test", error: null, test: null });
    const payload = await send("POST", { accountId: id, action: "test" });
    patch(id, payload.success ? { busy: null, test: payload.data.result } : { busy: null, error: payload.error });
    await load();
  }

  return (
    <section className="panel rounded p-4 sm:p-6">
      <h2 className="text-base font-semibold">{t("AI agent (n8n)")}</h2>
      <p className="mt-1 mb-6 text-sm text-muted">
        {t("Each Instagram account uses its own n8n webhook, so one client's agent never answers for another.")}
      </p>

      <div className="space-y-3">
        {accounts.map((account) => {
          const row = rows[account.id];
          if (!row) return null;
          const savedUrl = account.aiAgentWebhookUrl ?? "";
          const dirty = row.url.trim() !== savedUrl;
          return (
            <div key={account.id} className="space-y-3 rounded border border-border bg-surface/70 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-semibold text-foreground">@{account.username}</p>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-muted">
                  <input
                    type="checkbox"
                    role="switch"
                    className="h-4 w-4 accent-[var(--color-accent)]"
                    checked={row.enabled}
                    disabled={row.busy !== null}
                    onChange={(e) => save(account.id, e.target.checked)}
                  />
                  {row.enabled ? t("Enabled") : t("Disabled")}
                </label>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={`agent-url-${account.id}`} className="text-xs font-medium text-foreground">
                  {t("n8n webhook URL")}
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    id={`agent-url-${account.id}`}
                    type="url"
                    inputMode="url"
                    placeholder="https://n8n.example.com/webhook/..."
                    className={FIELD}
                    value={row.url}
                    onChange={(e) => patch(account.id, { url: e.target.value })}
                  />
                  <button
                    type="button"
                    disabled={!dirty || row.busy !== null}
                    onClick={() => save(account.id, row.enabled)}
                    className="shrink-0 rounded bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
                  >
                    {row.busy === "save" ? t("Saving...") : t("Save")}
                  </button>
                </div>
              </div>

              {row.secret && (
                <div role="status" className="space-y-1.5 rounded border border-warning/30 bg-warning/10 p-3">
                  <p className="text-xs font-medium text-foreground">
                    {t("Signing secret. Copy it into n8n now: it will not be shown again.")}
                  </p>
                  <div className="flex gap-2">
                    <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1.5 font-mono text-xs text-foreground">
                      {row.secret}
                    </code>
                    <button type="button" className={BUTTON} onClick={() => navigator.clipboard.writeText(row.secret ?? "")}>
                      {t("Copy")}
                    </button>
                  </div>
                  <button type="button" className="text-xs text-muted underline" onClick={() => patch(account.id, { secret: null })}>
                    {t("I saved it")}
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={BUTTON}
                  disabled={!savedUrl || !account.hasSecret || row.busy !== null}
                  onClick={() => test(account.id)}
                >
                  {row.busy === "test" ? t("Testing...") : t("Test connection")}
                </button>
                <button
                  type="button"
                  className={BUTTON}
                  disabled={!account.hasSecret || row.busy !== null}
                  onClick={() => regenerate(account.id)}
                >
                  {t("Regenerate secret")}
                </button>
                {account.aiAgentLastCheckedAt && (
                  <span className="text-xs text-muted">
                    {t("Last check")}: {new Date(account.aiAgentLastCheckedAt).toLocaleString(locale)}
                    {" · "}
                    {account.aiAgentLastError ? (
                      <span className="text-error">{account.aiAgentLastError}</span>
                    ) : (
                      <span className="text-success">{t("OK")}</span>
                    )}
                  </span>
                )}
              </div>

              {row.test?.kind === "used" && (
                <div role="status" className="space-y-1 rounded border border-border p-3 text-xs">
                  <p className="font-medium text-success">{t("The agent answered.")}</p>
                  {row.test.dm && <p className="text-muted">DM: {row.test.dm}</p>}
                  {row.test.publicReply && <p className="text-muted">{t("Public reply")}: {row.test.publicReply}</p>}
                </div>
              )}
              {row.test?.kind === "skip" && (
                <p role="status" className="text-xs text-muted">
                  {t("The agent chose not to reply.")} {row.test.reason}
                </p>
              )}
              {row.test?.kind === "fallback" && (
                <p role="alert" className="text-xs text-error">
                  {t("The agent did not answer. Campaigns will use the fixed text.")} {row.test.error}
                </p>
              )}
              {row.error && (
                <p role="alert" className="text-xs text-error">
                  {row.error}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
