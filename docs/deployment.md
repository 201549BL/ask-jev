# Deployment setup

Copy `wrangler.example.jsonc` to the ignored `wrangler.jsonc`, and `.dev.vars.example` to the ignored `.dev.vars`. Do not overwrite an existing local configuration.

## Configuration

Set your Cloudflare account ID, D1 database ID, queue names, bot identity, test-user allowlist, and AI Gateway identifiers in `wrangler.jsonc`. The example contains a dummy D1 ID and disabled processing/posting flags. Provision your own resources and replace those placeholders before deploying.

Keep local credentials in `.dev.vars`; deploy production credentials as Cloudflare Worker secrets. `.dev.vars` does not automatically populate Wrangler account or database fields. See [Cloudflare configuration](https://developers.cloudflare.com/workers/wrangler/configuration/) and [secrets](https://developers.cloudflare.com/workers/configuration/secrets/).

Run `npm run x:authorize` to bootstrap X OAuth locally. Run `npm run x:deploy-secrets` to prepare the ignored `.wrangler/deploy-secrets.json`. Preserve the token encryption key across deployments; the runtime rotates access/refresh tokens and stores them encrypted in D1. Never replace rotated runtime credentials with stale local bootstrap credentials.

## Validation and rollout

Run `npm run check`. Apply both D1 migrations to your configured database before deployment. Deploy with `npx wrangler deploy --secrets-file .wrangler/deploy-secrets.json`, then remove that temporary secrets file. No deployment is performed by the repository cleanup or tests.

Configure the X webhook to your own Worker `/webhooks/x` URL, verify signatures, and register only the required activity subscriptions. Confirm current X automation requirements, account labeling, billing, and permissions before setting `X_AI_APPROVAL_CONFIRMED`. Start with test-account access and posting disabled; enable posting only after inspecting a successful preview. Enable public access separately after initial validation.

The five-minute cron renews OAuth credentials and recovers pending work. Inspect only credential status metadata; never export token values. Ambiguous token refresh or posting results require operator review rather than blind replay. Preserve the spending ledger and unknown reservations until reconciled against provider records.

## Private records

Keep operational notes, resource IDs, webhook/subscription IDs, real conversation captures, and evaluation logs under ignored `.private/`. Evaluation scripts write there automatically. Do not add live records to test fixtures; use synthetic examples. The source tree retains only generic setup documentation.

The ignored local configuration remains the configuration used by CLI previews, the dashboard, and deployments. Regenerate committed types with `npm run types`, which deliberately reads `wrangler.example.jsonc` to avoid embedding private identifiers.
