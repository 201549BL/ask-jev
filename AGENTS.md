# Working on Ask Jev

Before implementing or changing bot behavior, read [docs/spec.md](docs/spec.md), the standalone implementation specification. The original discussion is summarized in [docs/design.md](docs/design.md). Resolve routine implementation choices using the specification.

For X, Jev, Gemini, and Cloudflare integrations, verify current official API contracts and pricing before implementing them. The links in the brief are research starting points, not a substitute for checking the live contracts.

Use fixture-based tests for ancestor traversal, question preparation, result formatting, webhook verification, duplicate delivery, retries, and spending limits. Keep live posting limited to configured test accounts during the initial rollout.

The directory currently contains project documentation only. Add runnable commands and setup instructions to README.md as the implementation lands.
