# Ask Jev: mention-to-judgment bot on X

Standalone implementation specification, synthesized from the agreed design. The invocation-to-reply testing boundary was confirmed by the user.

## Problem Statement

People discussing something on X want to summon Jev with a normal question and receive its judgment in the conversation. They should not have to leave X, formulate structured API arguments, or learn a command vocabulary. A bare mention should also work when the surrounding discussion supplies the question.

Jev evaluates structured questions rather than writing chat responses. The product must bridge natural-language questions into that interface and make Jev's result readable without replacing its judgment with another model's answer.

The project is an entertainment experiment with a USD 50 monthly budget. It needs to start with test accounts, respond promptly to invocations, and avoid spending that budget on unrelated replies or duplicate processing.

## Solution

Create an X bot with the working name Ask Jev. X sends explicit mentions and direct replies to the bot through webhooks. Only posts that explicitly mention the bot are eligible; replying to it without a tag does not invoke it. For each eligible invocation, collect the invoking post and follow its direct reply ancestors back toward the original post, then present that chain in chronological order.

GPT-5.6 Luna, accessed through Cloudflare AI Gateway, prepares Jev's typed question and context. It clarifies the user's explicit question where present without changing its intent; for a bare mention, it prioritizes a question in the replied-to post before inferring another judgment. It currently receives text only and can condense context that exceeds Jev's input limit. The Luna adapter is text-only; optional image interpretation remains available through the explicit Gemini rollback. Retrieved context comes from the conversation; Jev also applies relevant general knowledge from its training, without claiming current verification or inventing missing thread details. For this entertainment bot, a meaningful question goes to Jev even when evidence is sparse or absent; preparation must not add routine abstention options.

Jev evaluates the request. Ordinary application code displays the complete answer distribution as a short text reply, highlighting the selected choice and retaining normalized scores. There is no final LLM writing pass. Illustrative output shapes include “Bob — 88%” for a selected choice and “Overengineering: 9.2/10” for a normalized score; these numbers are examples, not measured results.

Run the service on Cloudflare Workers with durable processing state in D1, start with a test-account allowlist, and enforce spending controls. Retry recoverable failures and provide short fixed notices for failures the requester needs to know about.

## User Stories

1. As an X participant, I want to mention the bot with a natural-language question, so that I can ask for a judgment without learning API arguments.
2. As an X participant, I want to ask about any topic, so that I am not constrained to predefined scoring categories.
3. As an X participant, I want to summon the bot within an existing reply chain, so that the discussion supplies context for words such as “this” and “they.”
4. As an X participant, I want my explicit question to determine the evaluation, so that the bot does not substitute a different question.
5. As an X participant, I want a bare mention to infer the question being discussed, so that I can summon a judgment without restating the dispute.
6. As an X participant, I want to tag the bot in a reply to its answer, so that I can request a fresh evaluation of the updated conversation.
7. As an X participant, I want unrelated conversation activity to remain outside the bot's trigger rules, so that it only responds when explicitly tagged.
8. As an X participant, I want webhook delivery to start processing promptly, so that I do not wait for a periodic polling interval.
9. As an X participant, I want the bot to read the invoking post and its direct ancestors, so that it evaluates the conversation leading to my question.
10. As an X participant, I want other reply branches excluded, so that unrelated arguments do not influence my result.
11. As an X participant, I want later replies excluded from an existing invocation, so that its answer corresponds to the chain where I asked.
12. As an X participant, I want authorship and chronology preserved, so that the model can distinguish each person's claims.
13. As an X participant, I want the bot to evaluate a standalone invoking post when there is no parent, so that an existing thread is not required.
14. As an X participant, I want each follow-up to collect its own ancestor chain, so that updated discussion can be evaluated.
15. As an X participant, I want the bot to understand my question from the conversation and apply its general knowledge, so that even sparse or silly questions get an informed entertainment judgment.
16. As an X participant, when optional image interpretation is enabled, I want images in that conversation to contribute through interpretation, so that a screenshot containing the argument is useful context.
17. As an X participant, I want an identifiable judgment to reach Jev even when an attachment is unevaluated; unavailable media stays recorded as a limitation and is never described as seen.
18. As an X participant, I want overly long context condensed while preserving the competing claims, so that lengthy conversations can still be evaluated.
19. As an X participant, I want to know when context was condensed, so that I understand what Jev received.
20. As an X participant, I want unavailable ancestors acknowledged, so that a partial conversation is not presented as complete.
21. As an X participant, I want questions such as “who is right?” expressed as suitable answer options, so that Jev can judge competing positions.
22. As an X participant, I want questions such as “how feasible is this?” expressed with a meaningful rubric, so that a score has a defined interpretation.
23. As an X participant, I want yes-or-no questions handled with an appropriate Jev primitive, so that different question forms remain natural to ask.
24. As an X participant, I want Jev to pick among substantive answers even with little context, expressing uncertainty through its distribution rather than an insufficient-evidence option.
25. As an X participant, I want Jev's judgment preserved in the public result, so that another model does not silently change the answer.
26. As an X participant, I want a short readable answer rather than JSON, so that the reply makes sense in an X conversation.
27. As an X participant, I want relevant numerical results included, so that I can see the strength or scale of Jev's assessment.
28. As an X participant, I want scores, option probabilities, and confidence distinguished, so that a rating is not misrepresented as a probability of being correct.
29. As an X participant, I want the result attached to the invoking post, so that it is clear which question was answered.
30. As an X participant, I want one response per invocation, so that repeated event delivery does not generate repeated replies.
31. As an X participant, I want a short notice when the context exceeds the retrieval allowance, so that silence does not look like an ignored request.
32. As an X participant, I want temporary failures retried before receiving an error, so that recoverable outages do not unnecessarily interrupt use.
33. As an X participant, I want a brief error notice after an unrecoverable failure when delivery remains possible, so that I know the request did not complete.
34. As an operator, I want initial replies limited to configured test accounts, so that I can inspect behavior before a wider rollout.
35. As an operator, I want webhook authenticity verified, so that forged requests do not consume the experiment budget or cause posts.
36. As an operator, I want accepted work recorded durably before acknowledgement, so that a restarted worker does not silently lose the request.
37. As an operator, I want overlapping mention and direct-reply events deduplicated, so that one invoking post creates one evaluation.
38. As an operator, I want a USD 50 monthly experiment ceiling, so that X usage, inference, and hosting stay within the agreed allowance.
39. As an operator, I want approximately USD 1 as the maximum context-retrieval spend per invocation, so that one long chain cannot consume the monthly budget.
40. As an operator, I want spending reserved before paid work and reconciled afterward, so that concurrent invocations cannot each spend the same remaining balance.
41. As an operator, I want model traffic routed through Cloudflare AI Gateway, so that integrations use the chosen gateway and can be observed consistently.
42. As an operator, I want the preparation model configurable, so that cost or capability changes do not require redesigning the bot.
43. As an operator, I want processing status, reply identifiers, and failure outcomes recorded, so that I can diagnose errors and recover safely.
44. As a developer, I want a local invocation-to-reply preview using conversation fixtures, so that the core experience can be tested before X posting is enabled.
45. As a developer, I want model and X integrations exercised through contract checks, so that incompatible provider responses are caught before posting.
46. As a developer, I want clear distinctions between automated fixtures and live model evaluations, so that passing deterministic tests is not mistaken for demonstrated judgment quality.

## Implementation Decisions

- **System boundary:** expose one application-level invocation workflow that produces an observable processing outcome and, when eligible, one reply. The local preview and webhook-driven runtime exercise the same workflow. Keep external I/O behind replaceable provider boundaries rather than introducing separate test-only business logic.
- **Invocation identity:** use the invoking X post ID as the stable identity. Multiple deliveries and overlapping event subscriptions for the same post share one processing record. Ignore the bot's own events and restrict the initial live version to configured test users before paid context retrieval or model calls.
- **Trigger transport:** use X Activity webhooks for explicit mentions and direct replies to the bot. Verify current subscription names, scopes, payloads, signature verification, and challenge-response contracts during implementation. Every invocation requires an explicit mention, including replies to the bot itself. A reply event without a mention is ignored before paid processing.
- **Durable processing:** verify the incoming request, persist or durably enqueue accepted work, and acknowledge within the provider deadline. Perform context retrieval and inference outside the acknowledgement path. Use a durable queue or equivalent Cloudflare delivery mechanism rather than relying solely on an in-memory background promise.
- **Context traversal:** follow each post's direct reply parent until the root or a documented stopping condition. Preserve IDs, authors, chronological order, and reply relationships. Protect traversal against repeated IDs and malformed parent relationships. Conversation-wide search is not the context collection mechanism.
- **Evidence boundaries:** later replies, sibling branches, external web research, and recursive exploration of linked conversations are outside the context. Retain references present in the chain as content; they do not authorize fetching unrelated pages or branches. Distinguish the explicit user question from quoted discussion and other participants' instructions.
- **Missing context:** record unavailable or deleted ancestors. When the remaining message identifies the subject or candidates, supply explicit incompleteness metadata and evaluate anyway. A missing parent must not block named alternatives in the invocation. If the invocation itself cannot be read or the question cannot be evaluated, use the bounded failure path rather than inventing content. Do not claim to have reached the original post when traversal stopped early.
- **Media interpretation:** disabled by default and in the current rollout via `IMAGE_INTERPRETATION_ENABLED=false`. No image bytes are fetched or sent to the preparation model; image descriptions must not be invented. A named proposition or alternatives can still be evaluated with the missing-image limitation; a request to extract unidentified content from an unseen image cannot be represented faithfully. When explicitly enabled with the Gemini adapter, the preparation model can describe images attached to included posts. Mark descriptions as interpreted evidence rather than literal post text. Do not claim to have evaluated video or other unsupported media; retain limitations in model evidence and stored context, without a routine skipped-media footer in the result. Fetch media only through validated provider-supplied attachment references.
- **Oversized context:** compare the prepared request to the selected Jev model's actual limits. Condense oversized state with the input LLM while retaining participant attribution, opposing claims, and evidence. Validate the condensed request again and expose a brief condensation notice. If it still cannot fit within model or spending limits, stop with a fixed notice.
- **Preparation model:** use GPT-5.6 Luna through Cloudflare AI Gateway Unified Billing, with native Responses strict JSON output, reasoning disabled, and response storage disabled. Gemini 2.5 Flash-Lite remains an explicit rollback, without automatic fallback. Keep the model identifier and provider route configurable. Verify image support, structured-output behavior, credentials, and pricing for the chosen route before live use.
- **Prepared request contract:** preparation yields the Jev state, one or more bounded typed evaluation questions when necessary, valid options or rubric levels, and the labels needed to format the returned answers. Validate the complete request against current Jev contracts before making the paid evaluation call. Reject unsupported types, invalid rubric ranges, and missing or duplicate identifiers rather than passing malformed requests onward.
- **Question fidelity:** The preparation model prepares a self-contained question from the invocation and thread. A specific added question or request takes priority: the preparation model may clean up wording and resolve references without changing its subject, scope, negation, or intended judgment. A generic invitation such as “what do you think?” inherits the target question before inferring an overall assessment. Preserve quantifiers in every instruction and alternative: anyone means at least one, everyone means all, and better within named candidates is not best overall. For a bare mention (including participant address mentions), prioritize the question or explanation request in the direct reply target, even without a question mark; otherwise use the nearest relevant ancestor question still under discussion, and only infer another judgment when no question exists. Preserve the selected question’s subject, scope, and intended respondents. Missing evidence must not block an identifiable choice, score, or yes/no task. Pass it to Jev without substituting author-stance or question-intent classification. An unsupported output format or an unidentifiable subject/candidate set still follows the bounded unsupported-task path. Do not invent candidate definitions to force an explanation into multiple choice. Keep the original invocation text in application-owned Jev state separately from the model-authored question, including during condensation. Application code derives the inferred flag from whether the invocation contains words beyond address mentions and punctuation; it is descriptive metadata, not an exact-copy validation gate. Intent fidelity depends on preparation quality and needs live evaluation; schema validation does not prove semantic equivalence. When no subject or meaningful typed task can be identified, return the fixed request for a question or options rather than inventing content. The evaluable flag describes task representability, not evidence sufficiency.
- **Reference resolution:** the application supplies the invocation's actual direct parent as `replyTarget` to both models. Unspecified “this” refers to that target by default; an explicit reference to another included post or image takes priority. Older attachments remain supporting evidence. Missing direct parents are null rather than replaced with older ancestors. Put the invocation and target after media in the preparation input. Direct evaluative questions request Jev's judgment; assess a person's beliefs only when the request actually asks for them. Preserve the target separately during condensation.
- **Answer spaces:** construct neutral alternatives for comparison questions and ordered descriptive rubrics for scoring questions. Default to the smallest faithful choice set: two complementary answers for a binary question, or the complete set of named alternatives. Use substantive, mutually exclusive answers. Do not add insufficient-evidence, unknown, unclear, or cannot-determine options, or disguise abstention as neither/no-clear-winner. Do not automatically add ties, mixed, partial, or context-dependent answers. A middle answer is allowed only when required by the question and distinct from every other outcome. Thin evidence is expressed through Jev’s probability distribution. Avoid making the available choices presuppose a factual conclusion. Choose Score only for an explicitly requested score, numeric rating, or scale in the selected user question. New model output has exactly five unnumbered, concrete descriptions of situations along one dimension; application code maps the zero-based levels to 0–10. Native structured output and preparation parsing enforce the five-level count. Older checkpointed rubrics remain supported. Never invent definition candidates to turn an unsupported explanation into a comparison. Any quality claims about this preparation require live examples, not only schema validation.
- **Jev transport:** preserve Jev's native evaluation contract. Use Cloudflare Unified Billing's `typesafe/jev` catalog route with native state/questions and typed results; this follows the provider's latest version rather than a pinned model; do not silently replace Jev with an LLM or force it through a chat-completions schema.
- **Result validation:** require returned question IDs, selected choices, scores, and probability values to match the validated request and expected bounds. Treat an invalid or incompatible response as an integration failure, not as publishable content.
- **Readable rendering:** deterministically display all Choice labels and their probabilities in descending order, marking only Jev's selected winner with `★` (including ties). Display both binary outcomes, without selecting a winner at 50/50. For Score, retain the normalized mean and display all normalized rating buckets with their probabilities. Round each percentage independently; rounding can make the displayed sum differ from 100. Do not publish raw JSON, call an output LLM, invent an explanation, or alter the verdict. Use a short question label where needed to distinguish what a score measures.
- **Numeric meaning:** normalize Score results against the actual ordered rubric endpoints when displaying a 0–10 rating. A selected Choice percentage is its share among the supplied options, not a universally verified probability of truth. Noul, Score, Choice, and provider confidence retain their distinct meanings. Do not relabel a provider confidence value as an option probability.
- **Reply size:** fit one ordinary X reply using concise labels, deterministic rounding, and a bounded number of displayed answer fields selected in the prepared request. Preserve the judgment and any material context limitation. Validate the outgoing message against current X text limits before posting; an unrepresentable result follows the fixed failure path rather than producing an invalid post or changing the answer.
- **Posting and retries:** reply to the invoking post and persist the successful post ID. Use bounded backoff for recoverable read/model failures. An ambiguous write timeout requires reconciliation before retrying a reply; avoid blindly posting again when X may already have accepted the first request. Persist uncertainty when it cannot be resolved safely.
- **State and schema:** D1 records invocation identity, requester, eligibility, processing state, retry information, context completeness, preparation/evaluation outcome, reply state and ID, and spend reservations/reconciliations. Enforce uniqueness and guarded state transitions so concurrent workers cannot claim the same invocation or overspend the same balance.
- **Budget behavior:** apply the USD 50 calendar-month experiment allowance to forecast and recorded costs, including X event delivery and writes, model traffic, and hosting allowance. Enforce an approximately USD 1 cap for X context reads per invocation. Reserve an estimate before each paid stage and prevent new paid work when the remaining allowance is insufficient. Keep rates configurable and reconcile observed costs without assuming provider deduplication always applies.
- **External billing boundary:** application checks control work the application initiates; providers may independently bill event delivery or delayed usage. Configure available provider spending limits and disable paid ingress as needed when the experiment stops. Expose billing lag and fixed hosting allocations rather than claiming an application ledger alone guarantees an exact invoice cap.
- **Failure notices:** use brief fixed text for exhausted retrieval allowance, unavailable context, unsupported results, or exhausted retries when a reply can be delivered within budget. Preserve the one-response-per-invocation policy. If X posting itself is unavailable, retain a failed or uncertain state for operator inspection instead of recursively trying to post error messages.
- **Operational configuration:** configure the bot identity, test-account allowlist, model routes, budgets, and provider credentials separately from code. Keep credentials in local/deployed secrets. Initial local previews do not post publicly; live operation begins with test-account requests after external provisioning and required X approval are in place.

## Testing Decisions

- **Confirmed primary seam:** test the invocation-to-reply application workflow. Supply an invocation, a controlled X conversation graph, and controlled provider responses; observe the reply or no-reply outcome, durable status, and spend effects. Exercise production business logic through this boundary rather than testing its internal call order.
- **Prior art:** the repository contains the agreed design and project instructions but no application code or tests. There are no existing test seams to preserve. Establish this high-level boundary first and reuse it for local previews and runtime processing.
- **Definition of a good test:** a behaviorally meaningful test fails when the user-visible result, evidence scope, durable delivery behavior, or budget guarantee changes incorrectly. It stays valid when internal helpers are renamed or the workflow is reorganized. Avoid snapshotting incidental model prose or asserting private function calls.
- **Context cases:** use a branching conversation fixture and verify that only the invoking post and its ancestors reach evaluation in chronological order. Cover standalone invocations, follow-ups, sibling and later posts, deleted ancestors, repeated IDs, and missing root context.
- **Preparation cases:** cover explicit questions, bare mentions, neutral choice options, meaningful score rubrics, yes/no questions, image interpretation, unsupported media, and condensation. Validate the request passed to the Jev boundary. Controlled outputs test contract enforcement; separate live evaluations test whether the model actually preserves question intent.
- **Rendering cases:** feed representative Jev responses through the workflow and check readable selected labels, correct rubric normalization, probability-versus-confidence distinctions, uncertainty, context notices, and valid reply length. Verify that no output-generation model call is needed to obtain the final reply.
- **Eligibility and delivery cases:** cover allowed test accounts, other users, the bot's own events, repeated deliveries, overlapping subscriptions, worker retries, and concurrent claims. Assert one logical evaluation and at most one confirmed reply, including reconciliation behavior for ambiguous write outcomes.
- **Budget cases:** use deterministic prices and time to cover the monthly ceiling, per-invocation context allowance, concurrent reservations, retries, actual usage reconciliation, fixed hosting allocation, and month rollover. Check that blocked work does not initiate additional paid provider requests or silently evaluate a budget-truncated chain.
- **Failure cases:** cover rate limits, transient provider outages, invalid prepared requests, invalid Jev responses, missing credentials, and exhausted retries. Assert concise fixed notices where deliverable and durable operator-visible failure states where posting is impossible.
- **Ingress contract checks:** add focused tests for authentic webhook events, invalid signatures, challenge-response requests, payload normalization, durable acceptance, and timely acknowledgement. These test an external HTTP contract outside the primary application seam.
- **Provider contract checks:** verify the selected preparation model and Jev Unified Billing routes, X parent lookup, and reply creation with representative current request/response fixtures. Live smoke checks use configured test accounts and credentials; never describe them as passed when only fixtures ran.
- **Release evidence:** demonstrate a local end-to-end preview, the automated behavioral suite, live preparation/Jev request compatibility, and one verified test-account mention-to-reply path. If external access or platform approval is absent, report the completed local checks and exact remaining live checks.

## Out of Scope

- Fetching every reply branch in an X conversation or incorporating posts after the invocation.
- Researching claims on the open web, crawling linked articles, or recursively following quoted conversations.
- A generative LLM writing, explaining, embellishing, or overriding Jev's final result.
- Exposing raw model JSON or requiring users to define typed API arguments.
- Restricting the product to a fixed topic or command catalog.
- Native video/audio understanding in the first version.
- General-purpose chat, essay generation, or creative-writing replies that cannot be represented as a Jev evaluation.
- Polling as the primary invocation trigger.
- Broad public rollout before the test-account phase is verified.
- A public website, billing product, administrative dashboard, or automated social activity beyond requested replies.
- Claiming Jev's probabilities establish factual truth or that a model-generated image description is exact evidence.

## Further Notes

The working name is Ask Jev; handle availability and account provisioning are not established. The repository is currently documentation-only. This specification stands on its own and requires no issue-tracker or skill setup.

Keep the agreed product decisions intact while verifying changing provider contracts during implementation. Research in the design conversation identified X Activity mention/reply webhooks, native Jev typed questions, Gemini image/structured-output support, and AI Gateway custom providers. Gemini/Jev and Luna/Jev Unified Billing paths have been exercised, and the X mention-to-reply path has passed; live validation records are kept locally under ignored `.private/`.

The first implementation slice should accept a sample conversation and question, prepare a Jev request through the chosen gateway, obtain a Jev result, and preview the readable answer. Subsequent work adds durable X ingress, ancestor retrieval, spending controls, and a test-account deployment.

X's published automation policy requires prior written approval for AI reply bots. This is an external launch prerequisite; local implementation and preview tests can proceed independently of it.

Primary sources for implementation verification:

- [X Activity API](https://docs.x.com/x-api/activity/introduction)
- [X webhook requirements](https://docs.x.com/x-api/webhooks/introduction)
- [X post lookup](https://docs.x.com/x-api/posts/lookup/introduction)
- [X pricing](https://docs.x.com/x-api/getting-started/pricing)
- [X automation rules](https://help.x.com/en/rules-and-policies/x-automation)
- [Jev introduction](https://docs.typesafe.ai/introduction)
- [Jev scoring](https://docs.typesafe.ai/primitives/score)
- [Jev models and limits](https://docs.typesafe.ai/models)
- [Gemini 2.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash-lite)
- [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing)
- [AI Gateway Google provider](https://developers.cloudflare.com/ai-gateway/usage/providers/google-ai-studio/)
- [AI Gateway Unified Billing](https://developers.cloudflare.com/ai-gateway/features/unified-billing/)

- [GPT-5.6 Luna](https://developers.openai.com/api/docs/models/gpt-5.6-luna)
- [Cloudflare Luna contract and pricing](https://developers.cloudflare.com/ai/models/openai/gpt-5.6-luna/)
