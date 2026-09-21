# Working on Ask Jev

Read `README.md` for setup and current behavior. Consult `docs/deployment.md` for deployment work, `docs/dashboard.md` for dashboard work, `docs/provider-contracts.md` for provider integration details, and `docs/design.md` when architectural rationale matters. Load only documentation relevant to the task.

Keep tracked documentation focused on durable developer guidance: setup, architecture, contracts, and maintenance. Save evaluation outputs, transcripts, run reports, and operational notes under ignored `.private/`; evaluation scripts already write to `.private/evals/`. Read private archives only when the user requests investigation of those records. Keep normal searches scoped to source, tests, and tracked docs, respecting ignore rules. Exclude generated `worker-configuration.d.ts`, `package-lock.json`, and binary assets from routine context reads; inspect them only for tasks involving generated types, dependency resolution, or branding. Promote a lasting finding into a concise update to the relevant developer doc, rather than committing the report.

Keep deployment identifiers in ignored `wrangler.jsonc` and local credentials in ignored `.dev.vars`. Commit only placeholder examples and synthetic test fixtures. Generate tracked types with `npm run types`, which reads the sanitized example configuration.

For X, Jev, preparation-model, and Cloudflare integrations, verify current official API contracts and pricing before implementing changes.

Use fixture-based tests for ancestor traversal, question preparation, result formatting, webhook verification, duplicate delivery, retries, and spending limits. Keep live posting limited to configured test accounts during initial rollout. Update README.md when runnable commands or setup requirements change.
