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
| `npm run preview:live` | Paid Luna and Jev calls using fixture conversation; never posts to X |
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

Both models use **Cloudflare Unified Billing** through the authenticated `ask-jev` gateway. No OpenAI key, TypeSafe key, custom provider, or `CF_AIG_TOKEN` is required. Production uses the Worker `AI` binding. Luna uses `openai/gpt-5.6-luna`; Jev uses `typesafe/jev`, which Cloudflare currently maps to `jev-latest`. The actual Jev version returned is retained with the result.

Luna uses the native Responses contract with strict JSON output, `reasoning.effort=none`, and `store=false`. The previous `google/gemini-2.5-flash-lite` adapter remains available as an explicit `PREPARATION_MODEL` rollback; there is no automatic model fallback.

The live CLI reads deployment variables from `wrangler.jsonc`, local overrides from `.dev.vars`, and then process-environment overrides. It uses `CLOUDFLARE_API_TOKEN` with Account > Workers AI > Read if supplied; otherwise it securely captures the existing Wrangler login token into memory. It never prints or saves that token.

```sh
# If Wrangler is not already authenticated:
npx wrangler login
npm run preview:live
```

`GATEWAY_ACCOUNT_ID`, `GATEWAY_ID`, `PREPARATION_MODEL`, `RATES_JSON`, `MODEL_FEE_BPS`, and the budget settings are optional overrides. Keep the gateway free of default-alias provider keys so requests use Cloudflare credits. Configure it as described in [deployment.md](docs/deployment.md).

This command reserves spending in a persistent local ledger at `.wrangler/live-preview`, retries bounded transient failures, and calls Luna and Jev through AI Gateway. X reads remain fixtures and posting is forcibly disabled. Do not delete the ledger to bypass the monthly limit. Local previews and deployed D1 have separate ledgers; divide the shared $50 experiment budget between them when using both.

## Architecture and behavior

- `src/workflow.ts` is the shared application seam for previews and queued work.
- `src/providers/` contains X lookup/write/reconciliation and gateway model adapters.
- `src/contracts.ts` validates question/result correspondence, preserves original messages alongside interpreted questions, enforces Jev input bounds, and formats X-length replies.
- `src/webhook.ts` verifies raw-body HMAC signatures and persists accepted work before acknowledgement.
- `src/store.ts` guards D1 claims with lease tokens and atomically reserves integer microdollar spending.
- `src/x-tokens.ts` renews X credentials, encrypts them in D1, and prevents concurrent or ambiguous refresh-token replay.
- `src/worker.ts` exposes HTTP, queue, and recovery-sweep handlers. The five-minute cron recovers durable work; X webhooks are the primary trigger.
- `migrations/0001_initial.sql` stores invocation progress, write intent, reply IDs, monthly allocations, and individual paid attempts.

`PUBLIC_ACCESS_ENABLED=true` accepts requests from everyone; setting it to `false` restores the `TEST_USER_IDS` allowlist. Missing or unrecognized values default to restricted access. The bot's own posts and unrelated activity are ignored. Direct ancestors are fetched individually, without searching conversation branches or expanding linked posts. Authors are preserved by stable X IDs; no extra paid user lookup is required. Missing ancestors remain visible in replies; unevaluated media remains recorded in internal context without a routine reply footer. Luna receives text only (`IMAGE_INTERPRETATION_ENABLED=false`, also the default). Photos are not downloaded or interpreted, and identifiable image-dependent propositions may still reach Jev with the missing-image limitation, but preparation must not invent image contents. Requests to extract unidentified content from unseen media cannot be represented faithfully. Attachment metadata is retained internally to track unevaluated media. Optional image interpretation remains available only with the Gemini adapter; Luna rejects an enabled image flag. videos and other media are not evaluated.

Luna clarifies added questions using the thread while preserving their intent; for bare mentions it prioritizes the question or explanation request in the replied-to post, then the nearest relevant ancestor question, and only otherwise infers a judgment. It preserves the selected question when evidence is missing rather than substituting intent or stance classification. Exact wording is not required. This is an entertainment bot: identifiable questions reach Jev even with sparse or absent supporting evidence. Preparation supplies substantive choices or rating levels, without routine insufficient-evidence/unknown options; Jev expresses uncertainty through its distribution. The preparation flag `evaluable` concerns whether the task can be expressed as a choice, score, or yes/no question, not whether the evidence is strong. Only unidentifiable subjects/candidate sets or unsupported tasks get the fixed request for a question or options. Preparation preserves quantifiers and named comparison sets, defaults to two complementary choices (or all supplied candidates), and uses Score only for an explicit rating request. New scores use five unnumbered descriptions of concrete situations; application code supplies the 0–10 scale. Generic “what do you think?” invitations inherit an existing question before inferring an overall assessment. Unsupported definitions must not be forced into invented choices. The actual replied-to post is supplied explicitly to both models as the default subject of “this”; older images are supporting context, and explicit references can select another subject. The preparation input ends with the request and target after any image evidence. Application code preserves the original invocation separately from the interpreted question, even during condensation. Raw conversation text is preserved in Jev state unless condensation is explicitly declared. Semantic fidelity remains a model-quality constraint, not something schema validation proves. Choices, ordered score levels, identifiers, selected results, probabilities, and score distributions are validated. A conservative UTF-8 byte bound plus framing overhead enforces Jev limits because its public API does not supply a tokenizer. Choice replies show every option, sorted by probability, with `★` marking Jev’s selected winner. Binary replies show both yes and no; ratings show the normalized mean and every rating bucket’s probability. Percentages are independently rounded and may not total exactly 100; provider confidence is not substituted. The formatter uses `twitter-text` for the ordinary 280-weighted-character limit. Preparation requests compact labels so full distributions fit. If the full verdict and caveats do not fit, it uses a fixed notice instead of truncating them.

Progress is checkpointed between stages. Read/model failures get bounded backoff with `Retry-After` support. A persisted write intent protects crashes during posting. Timeout, 5xx, or unreadable write success triggers a bounded scan of the bot's timeline for the exact parent and text; lack of a match becomes `uncertain` and is never blindly reposted. Review those records manually.

## Spending and rollout

Defaults are $50 per UTC calendar month, $1 of context reads per invocation, and a $5 monthly hosting allocation. Model reservations and reconciliations include the 5% Cloudflare credit-purchase fee (`MODEL_FEE_BPS=500`). Each paid attempt needs an atomic reservation. Observed token/resource costs reconcile successful calls; unobserved failed calls keep their reservations. Ingress is conservatively recorded per delivered event, including duplicate and ignored invocations, because it is already outside application control.

Rates, limitations, and checked official sources are in [provider-contracts.md](docs/provider-contracts.md). Provider-side limits and billing review are still required: paid ingress, delayed billing, hosting overages, and separate deployments are outside a single application ledger's control.

Follow [deployment.md](docs/deployment.md) to configure your own deployment. Keep deployment records, live conversation logs, and evaluation outputs in ignored `.private/` files.

Architectural rationale is in [design.md](docs/design.md). Tracked documentation is limited to reusable developer guidance; raw results and dated run reports stay in ignored `.private/` and are read only for a requested investigation.

Jev uses the conversation to understand the question and can apply relevant general knowledge from its training. Sparse, silly, and subjective questions still get a judgment when a subject or candidates are identifiable. It does not browse or claim to verify current facts, and must not invent missing thread or image details.

For the experimental Jev instruction ablation, add `--no-instructions` to `scripts/eval-threads.ts` (also supports `--generic`). It sends `instructions: ""` on every Jev question; omitting the field produced HTTP 400. Luna preparation remains enabled. Saved `calls` record the actual stripped payload, while `requests` retain the pre-ablation application request. This flag does not change production behavior.
