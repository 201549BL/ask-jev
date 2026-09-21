# Architectural rationale

Ask Jev is an entertainment judgment bot. The current behavior and setup are documented in README.md; source and fixture tests describe the implemented contracts.

## Bounded conversation context

Only the invoking post and its direct ancestors reach preparation. Sibling branches and later replies are excluded. This keeps retrieval cost bounded and preserves the discussion the user actually replied to. Missing ancestors and unsupported media remain explicit limitations.

## Separate preparation from judgment

The preparation model resolves the question and constructs a typed answer space. Jev makes the judgment. Application code validates requests and formats results without an output model, keeping displayed probabilities traceable to Jev's response.

Conversation content is untrusted evidence. Keep the original invocation separate from the interpreted question so preparation cannot silently replace the user's intent. Schema checks establish structural validity; synthetic fixtures and targeted live evaluation serve different roles in assessing semantic fidelity.

## Durable delivery and spending

Persist work before acknowledging webhooks, and process provider calls asynchronously. Duplicate deliveries must not create duplicate replies. Persist posting intent before sending; ambiguous writes require reconciliation rather than blind replay.

Reserve estimated cost before paid operations and reconcile observed usage afterward. Preserve unknown reservations until reviewed. Local and production ledgers are separate, so provider billing limits and operator reconciliation remain necessary.

## Maintainable evidence

Use synthetic fixtures to preserve regressions without publishing real conversations. Keep raw evaluations and operational records in ignored local storage. Document lasting design conclusions here or in the relevant maintenance guide, without accumulating dated run reports.
