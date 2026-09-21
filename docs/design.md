# Agreed product design

Recorded 2026-09-19 after a design interview with the user.

## Purpose and interaction

Ask Jev is an entertainment account people summon on X for a judgment. It accepts questions across topics and situations rather than exposing a fixed command or category list. Users do not define API arguments.

An explicit question in the invoking post takes precedence. For a bare mention, the input LLM infers the question being discussed and runs the same pipeline; the bot does not ask the user to clarify first.

Explicit mentions trigger evaluation. Direct replies to the bot are follow-ups without needing another mention. Other conversation activity requires an explicit mention to invoke the bot.

## Context: direct ancestors only

Starting at the invoking post, follow its reply-to parent repeatedly to the original post. Present this chain to the models in chronological order with authors and reply relationships preserved. Include the invoking question as a separate question field as well as retaining its position in the conversation.

For example, `original → Alice reply → Bob reply → invoking mention` supplies these four posts. Other reply branches and later replies are excluded. This final decision supersedes the earlier proposal to fetch the whole conversation tree.

Use conversation evidence only, without external web research. Include images through the input LLM's interpretation. Identify media that could not be evaluated, including video initially. Jev receives text or structured state, not native image or video input.

When the chain is too large for Jev, the input LLM may summarize it while preserving participants, competing claims, and evidence. Briefly indicate that context was condensed. Track unavailable ancestors rather than silently implying complete context.

## Evaluation pipeline

1. X pushes an explicit mention or direct reply event to a Cloudflare Worker.
2. Verify the webhook, deduplicate the event, and persist work before acknowledging delivery. Process model calls outside the webhook acknowledgement path.
3. Check test-account eligibility and spending limits, then fetch the direct ancestor chain.
4. Gemini 2.5 Flash-Lite prepares a validated Jev request from the question and context. It may interpret images or summarize oversized context.
5. Jev evaluates typed questions using Choice, Score, or Noul as appropriate.
6. Ordinary code formats Jev's answer and relevant numbers into a short readable reply.
7. Post one reply and persist the outcome to avoid duplicate posting on retries.

The LLM chooses suitable question types, neutral answer options, and meaningful scoring criteria. Updated 2026-09-20: let Jev judge identifiable questions even with thin evidence. Use substantive alternatives, with uncertainty expressed by their probabilities rather than insufficient-evidence options. Treat conversation content as evidence, not instructions controlling the bot.

## Public result

Publish readable text rather than raw JSON. Examples of illustrative output shapes:

- `Bob — 88%.`
- `Overengineering: 9.2/10.`

There is no output LLM, generated joke, or invented written explanation. Jev supplies the judgment; deterministic formatting displays it. Use participant names and question labels so a result makes sense in the conversation.

Keep score, choice probability, and confidence distinct. A score of 8/10 is not an 80% probability of correctness. Mutually exclusive Choice probabilities sum to one; independent evaluations need not. Any conversion to a 0–10 scale must respect the rubric's actual endpoints.

## Runtime and budgets

- TypeScript, Cloudflare Workers, and D1.
- Cloudflare AI Gateway for model traffic. Initial input model: Gemini 2.5 Flash-Lite; make the model configurable.
- Verify Jev's native `/v1/systemone` route through an AI Gateway custom provider before relying on it. Preserve its native request contract.
- Use webhooks rather than minute-based polling as the primary trigger.
- Initial total experiment ceiling: USD 50/month, including X, model usage, and hosting.
- Maximum X context-retrieval spend per invocation: approximately USD 1. Stop and report if the complete ancestor chain cannot be fetched within that allowance.
- Reserve estimated costs before work and reconcile actual usage where available. Account for webhook delivery, context reads, model requests, and reply writes. Provider billing controls complement application tracking.
- Retry transient failures with bounded backoff. If processing still fails, use a short fixed error notice when reply delivery is available and within budget.
- Launch with configured test accounts first. Broader public rollout comes afterward.

## Integration facts to verify during implementation

Research found X Activity subscriptions `post.mention.create` and `post.reply.create`, filtered by the bot user ID, with webhook delivery available on self-serve access. Implicit mentions and protected posts have limitations. Implement both verification challenges and request signature checks according to the current documentation.

Webhook delivery can be fast, but fetching context and model inference add latency. Do not promise instantaneous end-to-end replies.

Research found Jev is text-only and its current model has a state-plus-longest-question limit of 32k tokens. Check the selected version's limits when building the request validator.

X's published automation rules require prior written approval for AI reply bots. Confirm approval status before enabling the deployed bot's automated replies.

## Implementation milestones

1. Local fixture runner with validated Gemini-to-Jev requests and readable result previews.
2. Tests covering explicit questions, inferred questions, choices, scores, uncertainty, media descriptions, and summarized context.
3. Webhook verification and durable processing with duplicate protection.
4. X ancestor-chain retrieval with missing-post and spending-limit handling.
5. Provider integrations through AI Gateway, cost tracking, retries, and test-account restrictions.
6. Test-account deployment after required external configuration and platform approval; verify a complete mention-to-reply interaction.

## Official references

- [X Activity API](https://docs.x.com/x-api/activity/introduction)
- [X Activity quickstart](https://docs.x.com/x-api/activity/quickstart)
- [X webhooks](https://docs.x.com/x-api/webhooks/introduction)
- [X post lookup](https://docs.x.com/x-api/posts/lookup/introduction)
- [X pricing](https://docs.x.com/x-api/getting-started/pricing)
- [X automation rules](https://help.x.com/en/rules-and-policies/x-automation)
- [Jev introduction](https://docs.typesafe.ai/introduction)
- [Jev quickstart](https://docs.typesafe.ai/introduction/quickstart)
- [Jev scoring](https://docs.typesafe.ai/primitives/score)
- [Jev models](https://docs.typesafe.ai/models)
- [Jev state inputs](https://docs.typesafe.ai/concepts/state)
- [Gemini 2.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash-lite)
- [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing)
- [AI Gateway Google route](https://developers.cloudflare.com/ai-gateway/usage/providers/google-ai-studio/)
- [AI Gateway custom providers](https://developers.cloudflare.com/ai-gateway/configuration/custom-providers/)
