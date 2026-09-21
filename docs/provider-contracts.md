# Provider contracts checked 2026-09-19

These implementation research notes document provider contracts. Keep live validation records locally under ignored `.private/`; tracked fixtures contain no deployment credentials or participant identifiers.

## X

The [Activity payload documentation](https://docs.x.com/x-api/activity/event-payloads) defines `post.mention.create` and `post.reply.create`. Both require user-context authorization with `tweet.read`. Subscribe with `filter.user_id` equal to the bot ID and a registered webhook ID. Mentions must be explicit; replies must be directly to the bot. Protected posts are not delivered. Normalize the `data.event_uuid`, `data.filter`, `data.event_type`, `data.payload`, and `data.includes` envelope.

[Webhook verification](https://docs.x.com/x-api/webhooks/quickstart) uses the application consumer secret for HMAC-SHA256: CRC returns `sha256=` plus a base64 MAC of `crc_token`; POST signatures use the exact raw bytes and `x-twitter-webhooks-signature`. The receiver performs no model calls while acknowledging delivery. D1 is a durable outbox if queue delivery fails.

[Post lookup](https://docs.x.com/x-api/posts/lookup/introduction) uses `GET /2/tweets/:id`, requesting reply references, author ID, timestamp, mentions, note text, and attachments. Only `attachments.media_keys` is expanded. Author IDs are retained without a paid user expansion. [Reply creation](https://docs.x.com/x-api/posts/create-post) uses `POST /2/tweets` with `text` and `reply.in_reply_to_tweet_id`, authenticated as the bot. Configure `tweet.read`, `users.read`, and `tweet.write`; provision/refresh the user token outside this Worker. Reconciliation uses the [bot's own post timeline](https://docs.x.com/x-api/users/get-posts), with a bounded 100-resource reservation, and cannot prove that an unmatched write failed.

[Text validation](https://docs.x.com/fundamentals/counting-characters) uses the official `twitter-text` library's Unicode, emoji, and URL weighting for 280-character ordinary replies.

The [pricing page](https://docs.x.com/x-api/getting-started/pricing) lists $0.005/post read, $0.015/post creation, $0.200/creation containing a URL, and $0.010/summoned creation. Defaults reserve ordinary creation at $0.015 without assuming the summoned discount. Activity post events are billed as posts. No billing deduplication or owned-read discount is assumed. Check rates in the account console too.

[X automation rules](https://help.x.com/en/rules-and-policies/x-automation) require written approval for AI reply bots. `X_AI_APPROVAL_CONFIRMED=true` records the operator's confirmation; it does not obtain approval.

## Jev

The native [HTTP contract](https://docs.typesafe.ai/api) is `POST https://api.typesafe.ai/v1/systemone`, bearer authentication, and `{ model, state, questions }`. Choice criteria are an option-description map; Score criteria are an ordered array; Noul is a yes/no question. Results live under `answers` with the same question IDs. Choice returns `choice`, `probabilities`, and separate `confidence`. Score returns `score`, indexed `probabilities`, `legend`, and `confidence`. Noul returns `noul`, not a confidence field.

The [Cloudflare Jev catalog](https://developers.cloudflare.com/ai/models/typesafe/jev/) preserves native `state` and `questions` inputs and typed `answers`. The implementation calls `typesafe/jev` through the Worker AI binding or the account `/ai/run` endpoint. It does not send a provider key, use a custom provider, or turn evaluation into chat completion. Cloudflare maps this route to `jev-latest`; example responses identify `jev-1.13.0`, but that version is not pinned. The actual returned model is persisted. Live `/ai/run` responses wrap Jev in `{ "state": "Completed", "result": { ...nativeResult }, "gatewayMetadata": { "keySource": "Unified" } }`; only completed results are accepted.

The Cloudflare dashboard lists $0.042 per million input tokens and a 32,000-token context window. Both input bounds now conservatively default to 32,000; the previous direct-provider 64k total is not assumed for this route. UTF-8 bytes plus framing are used as an upper token bound. [Score levels](https://docs.typesafe.ai/primitives/score) are indexed from zero; normalize by `levels.length - 1`.

The current [official Score contract](https://docs.typesafe.ai/primitives/score) defines the score as the probability-weighted mean of zero-based criterion positions. Level descriptions are evaluated independently; numbers and references to adjacent levels should not be embedded in them. The application’s existing score/distribution validation and normalization remain in place; observed discrepancies are not documented as an alternative scoring convention. New preparation uses five concrete, unnumbered levels only for an explicitly requested rating, while legacy checkpointed rubrics retain their existing interpretation.

## Preparation models and AI Gateway

The opt-in GLM preparation adapter uses [GLM-4.7-Flash](https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/), `@cf/zai-org/glm-4.7-flash`. It uses chat messages, JSON-schema output, disabled thinking, and an 8192-token completion cap. Only a single completed `stop` choice is accepted; JSON and typed request structure are validated before Jev. Text plus schema, framing, and completion allowance must fit the conservative 131,072-token bound. Images remain disabled.

The model page lists $0.0605/M input and $0.40/M output. Reservations use these rates plus the configured fee, without assuming free allocation or cache discounts. Missing usage retains the reservation. Workers AI REST uses `/ai/run/@cf/zai-org/glm-4.7-flash` with the native request body; third-party models retain `/ai/run` with `{ model, input }`. Set the gateway's Workers AI billing option to Unified billing for prepaid credits; choosing the gateway alone does not select its billing mode.

[GLM-5.3-Flash](https://developers.cloudflare.com/workers-ai/models/glm-5.3-flash/) is also available as `@cf/zai-org/glm-5.3-flash`, using the same text-only adapter with a 1,310,720-token context bound. Its separate rate settings are `glm53InputPerMillion=150000` and `glm53OutputPerMillion=500000` (microdollars): $0.15/M input and $0.50/M output. Accounting conservatively uses the full input price rather than assuming the published $0.03/M cached-input discount. It requires paid Workers access or prepaid gateway credits. The adapter remains opt-in until live task quality has been assessed.

The default preparation model is [Cloudflare’s openai/gpt-5.6-luna](https://developers.cloudflare.com/ai/models/openai/gpt-5.6-luna/). It accepts native Responses inputs: `instructions`, text-only `input`, strict `text.format` JSON schema, `reasoning.effort=none`, `max_output_tokens=8192`, and `store=false`. No tools are supplied. The schema uses nested `anyOf` for typed question alternatives. Only completed responses containing output text are accepted; refusals, incomplete output, invalid JSON, and invented image descriptions fail before Jev. Application validation checks shape and media provenance; it cannot prove factual grounding or semantic fidelity.

The [published prices](https://developers.openai.com/api/docs/pricing) are $0.20/M ordinary input, $0.02/M cached input, $0.25/M cache writes, and $1.20/M output. Beyond 272,000 input tokens, input rates double and output rates increase by 50%. Usage reconciliation prices ordinary input, cached reads, and cache writes separately; output usage already includes any reasoning. Conservative reservations assume cache writes and apply the long-context tier when the upper bound crosses its threshold. Missing usage retains the reservation estimate. Gateway response caching is disabled, but provider prompt caching still appears in usage.

The previous Gemini adapter is retained as an explicit rollback without automatic fallback.

The rollback model is [Cloudflare's google/gemini-2.5-flash-lite](https://developers.cloudflare.com/ai/models/google/gemini-2.5-flash-lite/). The catalog accepts native `systemInstruction`, `contents` (including inline image data), and `generationConfig`; output retains Gemini's candidates and usage metadata. Structured output uses `responseMimeType`, `responseJsonSchema`, an 8192-token output ceiling, and disabled thinking. No research tools or grounding are enabled. Runtime validation checks structural and media invariants; question fidelity depends on model quality.

All model routes share the [Worker AI binding](https://developers.cloudflare.com/ai-gateway/usage/worker-binding-methods/), with the explicit gateway ID, caching skipped, payload logging disabled, and one gateway attempt. Local previews use the [account REST API](https://developers.cloudflare.com/ai-gateway/usage/rest-api/) with the model-specific envelopes described above and `cf-aig-gateway-id`. Authentication uses a Cloudflare token with Workers AI Read; the deployed binding authenticates automatically. Provider keys and the old `CF_AIG_TOKEN` are not used. Failed requests never fall back to a direct provider URL.

[Unified Billing](https://developers.cloudflare.com/ai-gateway/features/unified-billing/) passes provider token pricing through without markup and charges a 5% fee on credit purchases. Model reservations and observed-cost reconciliation include this fee (`MODEL_FEE_BPS=500`). A default-alias provider key stored in the gateway would take precedence, so the dedicated gateway must have none for OpenAI, Gemini, or TypeSafe. The separate Workers AI billing selector applies to `@cf/` models.

Rollback [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) is $0.10/M text/image input tokens and $0.40/M output tokens. No free-tier subsidy is assumed. When the Gemini adapter and image flag are both explicitly selected, images are fetched only from validated `https://pbs.twimg.com/media/` attachment URLs, with redirects disabled, small-image sizing, eight attempts maximum, a 1MB per-image byte cap, and bounded timeouts. Descriptions of images not supplied to Gemini are rejected.

## Cloudflare and application accounting

[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) includes a $5/month paid-plan minimum. The application allocates this entire minimum by default and an additional configurable infrastructure estimate per paid model/write/reconciliation stage. [Queues](https://developers.cloudflare.com/queues/platform/pricing/) and [D1](https://developers.cloudflare.com/d1/platform/pricing/) usage, storage, recovery sweeps, and Worker overages must be checked against actual billing. [AI Gateway](https://developers.cloudflare.com/ai-gateway/reference/pricing/) currently offers core features free; upstream model charges remain.

D1's [transactional batch API](https://developers.cloudflare.com/d1/worker-api/d1-database/) initializes schema, while a single guarded `INSERT ... SELECT` makes each budget reservation atomic. The sum includes actual usage when known and outstanding reservations otherwise. Month attribution is the UTC month when an attempt begins. An actual amount above its estimate remains recorded and blocks subsequent spending rather than being silently capped.

`RATES_JSON` overrides defaults using integer microdollars for X operations and infrastructure, and microdollars per million tokens for model rates:

```json
{
  "xRead": 5000,
  "xEvent": 5000,
  "xWrite": 15000,
  "xWriteUrl": 200000,
  "geminiInputPerMillion": 100000,
  "geminiOutputPerMillion": 400000,
  "glmInputPerMillion": 60500,
  "glmOutputPerMillion": 400000,
  "lunaInputPerMillion": 200000,
  "lunaCachedInputPerMillion": 20000,
  "lunaCacheWritePerMillion": 250000,
  "lunaOutputPerMillion": 1200000,
  "jevInputPerMillion": 42000,
  "infrastructurePerStage": 100
}
```

Provider invoices can differ through ingress, rate changes, delayed usage, overages, and account-wide traffic. Use provider limits, reserve billing headroom, and remove Activity subscriptions when stopping the experiment. `PROCESSING_ENABLED=false` stops application work but cannot stop X delivering or billing events. When changing models, reverify their route, schema support, token limits, and rates.

`JEV_STATE_QUESTION_TOKENS` and `JEV_TOTAL_TOKENS` configure the selected model's verified limits. Within an existing month, configuration changes can lower the stored ceiling but cannot automatically raise it; this prevents an older in-flight Worker from undoing a budget reduction. Hosting allocations can only increase within that month.
