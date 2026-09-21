# Ask Jev

An experimental X bot: invoke it with an explicit mention, collect the direct ancestor chain, prepare a typed question with GPT-5.6 Luna, evaluate it with Jev, and display the result without an output LLM.

The TypeScript implementation includes a Cloudflare Worker, D1 persistence and spending ledger, a durable queue/outbox, signed X webhooks, provider adapters, and an invocation-to-reply fixture suite. Configure your own bot account in the ignored local configuration. The example disables processing and posting. Replies only invoke it when they include its tag; tagging a bot reply starts a fresh evaluation.

Deployment identifiers belong in ignored `wrangler.jsonc`; local credentials belong in ignored `.dev.vars`. Commit only placeholder examples. Generate tracked Worker types with `npm run types`, which uses the sanitized example configuration.

## Run locally

Use Node.js 24 or newer and the committed lockfile:

```sh
cp wrangler.example.jsonc wrangler.jsonc
cp .dev.vars.example .dev.vars
npm ci
npm run preview
npm run check
```

The deterministic preview uses the production workflow and local D1 with simulated providers. It makes no X or external model requests. Its illustrative output is:

```text
DETERMINISTIC FIXTURE PREVIEW — simulated model judgment, no network providers
Status: preview

Prototype (options):
★ Alice: 88%
Bob: 12%
```

The included conversation contains a sibling branch and a later reply; neither reaches evaluation. Most fixtures are authored examples; `tests/fixtures/cloudflare-jev.json` records the Cloudflare Jev response envelope observed during a live check. Tests demonstrate application behavior, not broad model judgment quality.

| Command | Purpose |
| --- | --- |
| `npm run dashboard` | Private read-only dashboard at `http://127.0.0.1:4317` |
| `npm run preview` | Offline invocation-to-reply fixture preview |
| `npm run preview:live` | Paid preparation and Jev calls using fixture conversation; never posts to X |
| `npm run x:authorize` | Local OAuth connection for the bot; saves limited-scope tokens without posting |
| `npm run x:deploy-secrets` | Prepare an owner-only deployment secrets file, including token-renewal credentials |
| `npm test` | Behavioral, provider contract, webhook, D1 concurrency, and Worker runtime tests |
| `npm run typecheck` | Strict TypeScript checking |
| `npm run types` | Regenerate Worker bindings/runtime types after config changes |
| `npm run build` | Bundle and validate deployment with `wrangler deploy --dry-run` |
| `npm run db:migrate` | Apply the schema to local Wrangler D1 |
| `npm run dev -- --port <unused-port>` | Run the Worker locally |

For Worker development, copy `.dev.vars.example` to `.dev.vars`, apply the local migration, and select an unused port after inspecting listeners. `/health` checks the HTTP process; it does not attest provider credentials. `/webhooks/x` handles X CRC and signed POST delivery. There is no public administration endpoint.

For fixture-response diagnostics, add `-- --diagnostic` to `npm run preview:live`; responses are saved under ignored `.wrangler/` without request headers or tokens.

For a small manual evaluation batch, run `npx tsx scripts/eval-threads.ts`. It uses the 13 synthetic threads and written expectations in `tests/fixtures/thread-evals.json`, calls the configured preparation model and Jev, and saves the exact inputs, outputs, and preview ledger entries under ignored `.private/evals/<timestamp>/`. It uses the existing live-preview budget ledger and makes no X requests or posts. To repeat selected cases, pass their IDs, for example `npx tsx scripts/eval-threads.ts negated-stance feasibility-score`. Use `npx tsx scripts/eval-threads.ts --generic` for the paired bare-mention, generic-opinion, and specific-question examples in `tests/fixtures/generic-invocation-evals.json`. Use `--thin` for the current thin-context behavior checks. These are paid live examples for human review, not an automated semantic benchmark.

## Operations dashboard

Run `npm run dashboard` and open [the local dashboard](http://127.0.0.1:4317). Use `npm run dashboard -- --port <unused-port>` if that port is occupied. Production reads the deployed D1 database using your existing Wrangler login. Private tests read the persistent local live-preview database. The dashboard shows request status, saved conversation context, model preparation, Jev results, formatted replies, errors, spending, and X authorization metadata. Search and status filters help locate individual requests.

It binds only to `127.0.0.1`; credentials stay server-side, and no posting or mutation API is exposed. It must remain running to view data. Refresh is manual by default, with an optional 30-second interval. Repository settings are labeled separately from live records. See [dashboard.md](docs/dashboard.md) for access, accounting, and visibility limits.

The local D1/Worker harness uses published Miniflare/workerd and its supported `2026-09-18` date. The deployment configuration uses `2026-09-19`. The lockfile pins the current Miniflare 5 prerelease; use `npm ci` for reproducible tooling.

## Live model preview

Both models use the authenticated Cloudflare AI Gateway. Configure the gateway’s Workers AI billing setting to Unified billing if GLM should use prepaid gateway credits. No OpenAI key, TypeSafe key, custom provider, or `CF_AIG_TOKEN` is required. Production uses the Worker `AI` binding. Luna is the default (`openai/gpt-5.6-luna`); GLM is available as `@cf/zai-org/glm-5.3-flash` and `@cf/zai-org/glm-4.7-flash`; Jev uses `typesafe/jev`, which Cloudflare currently maps to `jev-latest`. The actual Jev version returned is retained with the result.

GLM uses schema-constrained chat output with thinking disabled, an 8192-token output cap, and `store=false`. Luna remains the default. Gemini (`google/gemini-2.5-flash-lite`) is also available; there is no automatic fallback. Try GLM without changing deployment settings with `PREPARATION_MODEL=@cf/zai-org/glm-5.3-flash npm run preview:live`. This uses synthetic context and never posts to X.

The live CLI reads deployment variables from `wrangler.jsonc`, local overrides from `.dev.vars`, and then process-environment overrides. It uses `CLOUDFLARE_API_TOKEN` with Account > Workers AI > Read if supplied; otherwise it securely captures the existing Wrangler login token into memory. It never prints or saves that token.

```sh
# If Wrangler is not already authenticated:
npx wrangler login
npm run preview:live
```

`GATEWAY_ACCOUNT_ID`, `GATEWAY_ID`, `PREPARATION_MODEL`, `RATES_JSON`, `MODEL_FEE_BPS`, and the budget settings are optional overrides. Keep the gateway free of default-alias provider keys so requests use Cloudflare credits. Configure it as described in [deployment.md](docs/deployment.md).

This command reserves spending in a persistent local ledger at `.wrangler/live-preview`, retries bounded transient failures, and calls the preparation model and Jev through AI Gateway. X reads remain fixtures and posting is forcibly disabled. Do not delete the ledger to bypass the monthly limit. Local previews and deployed D1 have separate ledgers; divide the shared $50 experiment budget between them when using both.

## Architecture and behavior

- `src/workflow.ts` is the shared application seam for previews and queued work.
- `src/providers/` contains X lookup/write/reconciliation and gateway model adapters.
- `src/contracts.ts` validates question/result correspondence, preserves original messages alongside interpreted questions, enforces Jev input bounds, and formats X-length replies.
- `src/webhook.ts` verifies raw-body HMAC signatures and persists accepted work before acknowledgement.
- `src/store.ts` guards D1 claims with lease tokens and atomically reserves integer microdollar spending.
- `src/x-tokens.ts` renews X credentials, encrypts them in D1, and prevents concurrent or ambiguous refresh-token replay.
- `src/worker.ts` exposes HTTP, queue, and recovery-sweep handlers. The five-minute cron recovers durable work; X webhooks are the primary trigger.
- `migrations/0001_initial.sql` stores invocation progress, write intent, reply IDs, monthly allocations, and individual paid attempts.

`PUBLIC_ACCESS_ENABLED=true` accepts requests from everyone; setting it to `false` restores the `TEST_USER_IDS` allowlist. Missing or unrecognized values default to restricted access. The bot's own posts and unrelated activity are ignored. Direct ancestors are fetched individually, without searching conversation branches or expanding linked posts. Authors are preserved by stable X IDs; no extra paid user lookup is required. Missing ancestors remain visible in replies; unevaluated media remains recorded in internal context without a routine reply footer. The preparation model receives text only (`IMAGE_INTERPRETATION_ENABLED=false`, also the default). Photos are not downloaded or interpreted, and identifiable image-dependent propositions may still reach Jev with the missing-image limitation, but preparation must not invent image contents. Requests to extract unidentified content from unseen media cannot be represented faithfully. Attachment metadata is retained internally to track unevaluated media. Optional image interpretation remains available only with the Gemini adapter; text-only models reject an enabled image flag. Videos and other media are not evaluated.

The preparation model preserves the user's question and resolves references from the thread. Bare mentions inherit the replied-to question where possible. It defaults to a small set of substantive choices, uses scores only for explicit rating requests, and passes identifiable questions to Jev even with sparse evidence. Uncertainty appears in Jev's probability distribution.

Application code preserves the original invocation, validates the typed request and response, and formats all outcome probabilities within X's weighted character limit. Choice replies mark the selected winner; binary replies show yes and no; ratings show the normalized mean and every bucket. Oversized results use a fixed notice instead of truncation. Preparation rules live in `src/providers/models.ts`; validation and formatting live in `src/contracts.ts`.

Progress is checkpointed between stages. Read/model failures get bounded backoff with `Retry-After` support. A persisted write intent protects crashes during posting. Timeout, 5xx, or unreadable write success triggers a bounded scan of the bot's timeline for the exact parent and text; lack of a match becomes `uncertain` and is never blindly reposted. Review those records manually.

## Spending and rollout

Defaults are $50 per UTC calendar month, $1 of context reads per invocation, and a $5 monthly hosting allocation. Model reservations and reconciliations include the 5% Cloudflare credit-purchase fee (`MODEL_FEE_BPS=500`). Each paid attempt needs an atomic reservation. Observed token/resource costs reconcile successful calls; unobserved failed calls keep their reservations. Ingress is conservatively recorded per delivered event, including duplicate and ignored invocations, because it is already outside application control.

Rates, limitations, and checked official sources are in [provider-contracts.md](docs/provider-contracts.md). Provider-side limits and billing review are still required: paid ingress, delayed billing, hosting overages, and separate deployments are outside a single application ledger's control.

Follow [deployment.md](docs/deployment.md) to configure your own deployment. Keep deployment records, live conversation logs, and evaluation outputs in ignored `.private/` files.

Architectural rationale is in [design.md](docs/design.md). Tracked documentation is limited to reusable developer guidance; raw results and dated run reports stay in ignored `.private/` and are read only for a requested investigation.

Jev uses the conversation to understand the question and can apply relevant general knowledge from its training. Sparse, silly, and subjective questions still get a judgment when a subject or candidates are identifiable. It does not browse or claim to verify current facts, and must not invent missing thread or image details.
