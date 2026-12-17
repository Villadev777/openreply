# AI replies

Each Instagram account chooses who writes its replies, in **Settings → AI replies**:

- **Built-in AI**: OpenReply calls the AI provider directly with the client's own API key. No n8n needed.
- **n8n agent**: OpenReply calls an n8n workflow (described below), for flows that need extra steps such as looking up stock or a CRM.

Both use the same campaign switch (**Dynamic reply with AI**), the same fallback to the fixed texts and the same DM Logs.

## Built-in AI

1. In **Settings → AI replies**, pick **Built-in AI** on the account.
2. Choose the provider (OpenRouter, OpenAI, Anthropic or Google Gemini), paste the client's API key and write the model id (for example `openai/gpt-4o-mini` on OpenRouter). The key is stored encrypted and never shown again; paste a new one to replace it.
3. Write the **business instructions**: what it sells, prices, tone, what it must never say. OpenReply always adds its own rules after them (JSON format, length limits, `{link}`, no links in public, skip spam), so the instructions can't switch those off.
4. Save, write an example comment and use **Generate preview**. Nothing is sent to Instagram.
5. Turn the account on and enable **Dynamic reply with AI** in the campaign.

Each account uses only its own key, so each client pays for their own AI. Provider addresses are fixed in the code. Errors from the provider are stored without the key. Anthropic models ignore the creativity setting (their API no longer accepts it).

# AI replies with n8n

A campaign can ask an n8n workflow to write the DM and the public comment reply for each comment, instead of sending the same fixed text to everyone. The fixed texts you write in the campaign stay as the fallback: if the agent is down, slow or answers something invalid, OpenReply sends them as before.

## How it is isolated per client

The agent is configured **per Instagram account**, in **Settings → AI replies**:

- each account has its own webhook URL and its own signing secret;
- a campaign only calls the agent of the account it belongs to;
- a campaign can point to a different webhook (for example another workflow of the same client), but the request is still signed with **its own account's** secret, so a webhook of one client can't receive valid requests on behalf of another.

OpenReply never sends Instagram tokens, API keys or any other secret to n8n.

## Set it up

1. In n8n, create a workflow that starts with a **Webhook** node (method `POST`, respond with **Respond to Webhook**). Copy its production URL. It must be `https://`.
2. In OpenReply, **Settings → AI replies**, paste the URL on the account, save and copy the signing secret it shows. It is shown only once; use **Regenerate secret** if you lose it.
3. Store the secret in n8n (a credential or an environment variable) and verify the signature (below).
4. Turn the account's agent on and use **Test connection**. It sends a test request with `"test": true`.
5. In the campaign, turn on **Dynamic reply with AI**.

## Request

`POST` to your webhook, JSON body, timeout 10 s, redirects not followed.

Headers:

| Header | Value |
|---|---|
| `X-OpenReply-Signature` | `sha256=` + HMAC-SHA256 of the raw body, hex, with the account's secret |
| `X-OpenReply-Account` | Instagram ID of the account |

Body:

```json
{
  "event": "comment",
  "test": true,
  "campaign": {
    "id": "clx...",
    "name": "Price list",
    "goal": null,
    "dmMessage": "Here is the price list: {link}",
    "publicReplyMessages": ["Sent you a DM!"]
  },
  "comment": { "id": "1789...", "text": "How much is it?", "matchedKeyword": "price" },
  "commenter": { "id": "1784...", "username": "maria.r" },
  "post": { "id": "1790...", "url": "https://www.instagram.com/p/..." },
  "account": { "instagramId": "1784...", "username": "yourshop" },
  "hasLinks": true
}
```

`test` is only present on **Test connection**. `campaign.dmMessage` and `publicReplyMessages` are the fixed texts: give them to your model as tone and content reference.

## Response

```json
{ "dm": "Hi María! The price is ... {link}", "publicReply": "Check your DMs 🙌" }
```

| Field | Rules |
|---|---|
| `dm` | Optional string, up to 1000 characters. Replaces the campaign DM. Keep `{link}` if the campaign has a tracked link. |
| `publicReply` | Optional string, up to 300 characters. Replaces the public comment reply. Only posted when the campaign has public replies turned on. |
| `skip` | `true` to not answer this comment at all (spam, insults, off-topic). |
| `reason` | Optional, shown in DM logs when `skip` is `true`. |

Omitted, empty or `null` fields fall back to the fixed text. Anything else (HTTP error, invalid JSON, a text over the limit, both texts empty, timeout) uses the fixed texts and is shown as **Fallback text** in DM logs with the reason.

The hourly rate limit, deduplication and the follow gate work exactly as without AI. On retries OpenReply reuses the first answer, so the agent is called once per comment.

## Ready-made workflow

[`docs/n8n/openreply-ai-agent.workflow.json`](n8n/openreply-ai-agent.workflow.json) is a template you can import into n8n (**Import from file**). It verifies the signature with the built-in **Crypto** node (no environment variables needed), asks the model for a JSON answer, enforces OpenReply's limits and answers `401` on a bad signature. Duplicate it once per client, then set that client's secret, webhook path, prompt and model.

## Verify the signature in n8n

Add a **Code** node right after the Webhook node:

```js
const crypto = require('crypto');
const secret = $env.OPENREPLY_SECRET; // or read it from a credential
const body = JSON.stringify($json.body);
const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
const received = $json.headers['x-openreply-signature'] ?? '';

if (
  received.length !== expected.length ||
  !crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected))
) {
  throw new Error('Invalid OpenReply signature');
}
return $input.all();
```

`require('crypto')` needs `NODE_FUNCTION_ALLOW_BUILTIN=crypto` on the n8n instance. Re-serializing `$json.body` gives the same bytes OpenReply signed, because OpenReply sends plain `JSON.stringify` output.

If the check fails, answer with an error status: OpenReply then uses the fixed texts.

## Not covered yet

AI replies apply to comment campaigns. Incoming DMs, story replies, follow-up and follow-gate messages still use their fixed texts, and the agent can't choose which links to send.
