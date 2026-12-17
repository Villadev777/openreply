"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n/provider";

type Engine = "N8N" | "BUILTIN";
type Provider = "OPENROUTER" | "OPENAI" | "ANTHROPIC" | "GEMINI";

interface AgentAccount {
  id: string;
  username: string;
  aiAgentEnabled: boolean;
  aiAgentWebhookUrl: string | null;
  aiAgentLastError: string | null;
  aiAgentLastCheckedAt: string | null;
  hasSecret: boolean;
  aiEngine: Engine;
  aiProvider: Provider | null;
  aiModel: string | null;
  aiInstructions: string | null;
  aiTemperature: number | null;
  hasApiKey: boolean;
}

type TestResult =
  | { kind: "used"; dm: string | null; publicReply: string | null }
  | { kind: "skip"; reason: string | null }
  | { kind: "fallback"; error: string };

interface RowState {
  engine: Engine;
  url: string;
  provider: Provider;
  apiKey: string;
  model: string;
  instructions: string;
  temperature: number;
  sample: string;
  enabled: boolean;
  busy: "save" | "test" | "regenerate" | null;
  error: string | null;
  secret: string | null;
  test: TestResult | null;
}

const PROVIDERS: { id: Provider; label: string; models: string[] }[] = [
  { id: "OPENROUTER", label: "OpenRouter", models: ["openai/gpt-4o-mini", "google/gemini-2.0-flash-001", "meta-llama/llama-3.3-70b-instruct"] },
  { id: "OPENAI", label: "OpenAI", models: ["gpt-4o-mini", "gpt-4.1-mini"] },
  { id: "ANTHROPIC", label: "Anthropic", models: ["claude-haiku-5-5", "claude-sonnet-5-5"] },
  { id: "GEMINI", label: "Google Gemini", models: ["gemini-2.0-flash", "gemini-2.5-flash"] },
];
const INSTRUCTIONS_MAX = 4000;

const FIELD =
  "w-full rounded border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none transition-colors focus:border-accent/40";
const BUTTON =
  "rounded border border-border px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-hover hover:text-foreground disabled:opacity-50";
const PRIMARY =
  "shrink-0 rounded bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50";

async function send(method: "PUT" | "POST", body: object) {
  const res = await fetch("/api/instagram/ai-agent", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

function rowFrom(a: AgentAccount, prev: RowState | undefined): RowState {
  return {
    engine: a.aiEngine,
    url: a.aiAgentWebhookUrl ?? "",
    provider: a.aiProvider ?? "OPENROUTER",
    apiKey: "",
    model: a.aiModel ?? "",
    instructions: a.aiInstructions ?? "",
    temperature: a.aiTemperature ?? 0.6,
    sample: prev?.sample ?? "",
    enabled: a.aiAgentEnabled,
    busy: null,
    error: null,
    secret: prev?.secret ?? null,
    test: prev?.test ?? null,
  };
}

/** Per-account AI replies: built-in (the client's own API key) or the account's n8n agent. */
export function AiAgentSettings({ canManage }: { canManage: boolean }) {
  const { t, locale } = useI18n();
  const [accounts, setAccounts] = useState<AgentAccount[] | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});

  function apply(payload: { success: boolean; data?: { accounts: AgentAccount[] } }) {
    if (!payload.success || !payload.data) return;
    const list: AgentAccount[] = payload.data.accounts;
    setAccounts(list);
    setRows((prev) => Object.fromEntries(list.map((a) => [a.id, rowFrom(a, prev[a.id])])));
  }

  const load = () => fetch("/api/instagram/ai-agent", { cache: "no-store" }).then((r) => r.json()).then(apply);

  useEffect(() => {
    // ponytail: members can't read AI settings (403), so the section stays hidden for them.
    if (canManage) void fetch("/api/instagram/ai-agent", { cache: "no-store" }).then((r) => r.json()).then(apply);
  }, [canManage]);

  if (!canManage || !accounts || accounts.length === 0) return null;

  function patch(id: string, next: Partial<RowState>) {
    setRows((prev) => ({ ...prev, [id]: { ...prev[id], ...next } }));
  }

  async function save(id: string, enabled: boolean, extra: object = {}) {
    const row = rows[id];
    patch(id, { busy: "save", error: null, enabled });
    const body =
      row.engine === "BUILTIN"
        ? {
            accountId: id,
            enabled,
            engine: "BUILTIN",
            provider: row.provider,
            model: row.model.trim() || null,
            instructions: row.instructions.trim() || null,
            temperature: row.temperature,
            ...(row.apiKey.trim() ? { apiKey: row.apiKey.trim() } : {}),
            ...extra,
          }
        : { accountId: id, enabled, engine: "N8N", webhookUrl: row.url.trim() || null };
    const payload = await send("PUT", body);
    if (!payload.success) {
      patch(id, { busy: null, error: payload.error, enabled: row.enabled });
      return;
    }
    patch(id, { busy: null, secret: payload.data.secret ?? rows[id].secret });
    await load();
  }

  async function removeKey(id: string) {
    if (!confirm(t("Delete the saved API key? The AI stops answering for this account."))) return;
    await save(id, false, { apiKey: null });
  }

  async function regenerate(id: string) {
    if (!confirm(t("Regenerate the secret? The n8n workflow stops working until you paste the new one."))) return;
    patch(id, { busy: "regenerate", error: null });
    const payload = await send("POST", { accountId: id, action: "regenerate" });
    patch(id, payload.success ? { busy: null, secret: payload.data.secret } : { busy: null, error: payload.error });
  }

  async function test(id: string) {
    const sample = rows[id].sample.trim();
    patch(id, { busy: "test", error: null, test: null });
    const payload = await send("POST", { accountId: id, action: "test", ...(sample ? { commentText: sample } : {}) });
    patch(id, payload.success ? { busy: null, test: payload.data.result } : { busy: null, error: payload.error });
    await load();
  }

  return (
    <section className="panel rounded p-4 sm:p-6">
      <h2 className="text-base font-semibold">{t("AI replies")}</h2>
      <p className="mt-1 mb-6 text-sm text-muted">
        {t("Each Instagram account has its own AI settings and key, so one client's AI never answers for another.")}
      </p>

      <div className="space-y-3">
        {accounts.map((account) => {
          const row = rows[account.id];
          if (!row) return null;
          const builtin = row.engine === "BUILTIN";
          const savedUrl = account.aiAgentWebhookUrl ?? "";
          const engineChanged = row.engine !== account.aiEngine;
          const dirty = builtin
            ? engineChanged ||
              row.apiKey.trim() !== "" ||
              row.provider !== (account.aiProvider ?? "OPENROUTER") ||
              row.model.trim() !== (account.aiModel ?? "") ||
              row.instructions.trim() !== (account.aiInstructions ?? "") ||
              row.temperature !== (account.aiTemperature ?? 0.6)
            : engineChanged || row.url.trim() !== savedUrl;
          const canTest = builtin
            ? account.aiEngine === "BUILTIN" && account.hasApiKey && Boolean(account.aiModel)
            : account.aiEngine === "N8N" && Boolean(savedUrl) && account.hasSecret;
          const models = PROVIDERS.find((p) => p.id === row.provider)?.models ?? [];
          const fieldId = (name: string) => `ai-${name}-${account.id}`;

          return (
            <div key={account.id} className="space-y-4 rounded border border-border bg-surface/70 p-4">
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

              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium text-foreground">{t("Who writes the replies")}</legend>
                <div className="inline-flex rounded border border-border p-0.5">
                  {(["BUILTIN", "N8N"] as const).map((engine) => (
                    <label
                      key={engine}
                      className={`relative cursor-pointer rounded px-3 py-1.5 text-xs font-medium transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
                        row.engine === engine ? "bg-accent/10 text-accent" : "text-muted hover:text-foreground"
                      }`}
                    >
                      <input
                        type="radio"
                        name={fieldId("engine")}
                        value={engine}
                        className="sr-only"
                        checked={row.engine === engine}
                        onChange={() => patch(account.id, { engine, test: null, error: null })}
                      />
                      {engine === "BUILTIN" ? t("Built-in AI") : t("n8n agent")}
                    </label>
                  ))}
                </div>
              </fieldset>

              {builtin ? (
                <div className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label htmlFor={fieldId("provider")} className="text-xs font-medium text-foreground">
                        {t("Provider")}
                      </label>
                      <select
                        id={fieldId("provider")}
                        className={FIELD}
                        value={row.provider}
                        onChange={(e) => patch(account.id, { provider: e.target.value as Provider })}
                      >
                        {PROVIDERS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor={fieldId("model")} className="text-xs font-medium text-foreground">
                        {t("Model")}
                      </label>
                      <input
                        id={fieldId("model")}
                        list={fieldId("models")}
                        className={FIELD}
                        placeholder={models[0]}
                        value={row.model}
                        onChange={(e) => patch(account.id, { model: e.target.value })}
                      />
                      <datalist id={fieldId("models")}>
                        {models.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={fieldId("key")} className="text-xs font-medium text-foreground">
                      {t("API key")}
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        id={fieldId("key")}
                        type="password"
                        autoComplete="off"
                        className={FIELD}
                        placeholder={account.hasApiKey ? t("Key saved. Paste a new one to replace it.") : "sk-..."}
                        value={row.apiKey}
                        onChange={(e) => patch(account.id, { apiKey: e.target.value })}
                      />
                      {account.hasApiKey && (
                        <button type="button" className={BUTTON} disabled={row.busy !== null} onClick={() => removeKey(account.id)}>
                          {t("Delete key")}
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-muted">{t("Stored encrypted. It is never shown again.")}</p>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={fieldId("instructions")} className="text-xs font-medium text-foreground">
                      {t("Business instructions")}
                    </label>
                    <textarea
                      id={fieldId("instructions")}
                      rows={5}
                      maxLength={INSTRUCTIONS_MAX}
                      className={FIELD}
                      placeholder={t("What the business sells, prices, tone, and what the AI must never say.")}
                      value={row.instructions}
                      onChange={(e) => patch(account.id, { instructions: e.target.value })}
                    />
                    <p className="text-right text-xs tabular-nums text-muted">
                      {row.instructions.length}/{INSTRUCTIONS_MAX}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={fieldId("temperature")} className="flex justify-between text-xs font-medium text-foreground">
                      <span>{t("Creativity")}</span>
                      <output htmlFor={fieldId("temperature")} className="tabular-nums text-muted">
                        {row.temperature.toFixed(1)}
                      </output>
                    </label>
                    <input
                      id={fieldId("temperature")}
                      type="range"
                      min={0}
                      max={1}
                      step={0.1}
                      className="w-full accent-[var(--color-accent)]"
                      value={row.temperature}
                      onChange={(e) => patch(account.id, { temperature: Number(e.target.value) })}
                    />
                    {row.provider === "ANTHROPIC" && (
                      <p className="text-xs text-muted">{t("Anthropic models ignore this setting.")}</p>
                    )}
                  </div>

                  <div className="flex justify-end">
                    <button type="button" disabled={!dirty || row.busy !== null} onClick={() => save(account.id, row.enabled)} className={PRIMARY}>
                      {row.busy === "save" ? t("Saving...") : t("Save")}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label htmlFor={fieldId("url")} className="text-xs font-medium text-foreground">
                    {t("n8n webhook URL")}
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      id={fieldId("url")}
                      type="url"
                      inputMode="url"
                      placeholder="https://n8n.example.com/webhook/..."
                      className={FIELD}
                      value={row.url}
                      onChange={(e) => patch(account.id, { url: e.target.value })}
                    />
                    <button type="button" disabled={!dirty || row.busy !== null} onClick={() => save(account.id, row.enabled)} className={PRIMARY}>
                      {row.busy === "save" ? t("Saving...") : t("Save")}
                    </button>
                  </div>
                </div>
              )}

              {row.secret && !builtin && (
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

              <div className="space-y-2 border-t border-border pt-4">
                <label htmlFor={fieldId("sample")} className="text-xs font-medium text-foreground">
                  {t("Try it with an example comment")}
                </label>
                <textarea
                  id={fieldId("sample")}
                  rows={2}
                  maxLength={2000}
                  className={FIELD}
                  placeholder={t("Hi! How much does it cost?")}
                  value={row.sample}
                  onChange={(e) => patch(account.id, { sample: e.target.value })}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={BUTTON} disabled={!canTest || dirty || row.busy !== null} onClick={() => test(account.id)}>
                    {row.busy === "test" ? t("Testing...") : builtin ? t("Generate preview") : t("Test connection")}
                  </button>
                  {!builtin && (
                    <button
                      type="button"
                      className={BUTTON}
                      disabled={!account.hasSecret || row.busy !== null}
                      onClick={() => regenerate(account.id)}
                    >
                      {t("Regenerate secret")}
                    </button>
                  )}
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
                {dirty && <p className="text-xs text-muted">{t("Save your changes before testing.")}</p>}
                <p className="text-xs text-muted">{t("Nothing is sent to Instagram.")}</p>
              </div>

              {row.test?.kind === "used" && (
                <div role="status" className="space-y-1 rounded border border-border p-3 text-xs">
                  <p className="font-medium text-success">{t("The agent answered.")}</p>
                  {row.test.dm && <p className="whitespace-pre-wrap text-muted">DM: {row.test.dm}</p>}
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
