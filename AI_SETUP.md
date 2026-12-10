# AI setup

Codex helped implement and verify this take-home in a blank repository. The main product prompt was the original ViralLens brief, plus the direction to use the OpenAI APIs directly for embeddings, generation, and detection, with no Docker.

Implementation instructions used during the build:

> Build a TypeScript Next.js and Tailwind UI and an Express API in one process. Use Node SQLite for accounts, sessions, documents, and their vectors. Scope reads and writes by the signed-in user before ranking. Process PDF pages locally and preserve evidence provenance.
>
> Send a bounded set of retrieved excerpts to OpenAI. Treat document excerpts as untrusted data. Constrain generation to structured claims with exact quotes, and validate all citations server-side. Refuse to fabricate an answer when evidence is missing.
>
> Make replacement atomic, ensure deletion removes indexed evidence, and check the workspace revision before returning chat results. Keep the API key and local database out of Git. Verify the workflow using a second account, an unknown answer, a replaced PDF, and a deleted document. Label any test provider explicitly.

The runtime generation prompt and schema live in [server/ai.ts](server/ai.ts). Prompt text alone is insufficient for provenance. The retrieval and quote checks live in [server/retrieval.ts](server/retrieval.ts).

## What the AI got wrong

The first AI-written output-moderation regression used the question “moderated output.” The test assumed that prompt would reach the fixture generator. It had no overlap with the fixture passages and received an orthogonal embedding, so retrieval correctly abstained before generation. The test returned HTTP 200 instead of the expected moderation error. The fixture now asks “moderated output standard hotel.” That reliably retrieves the hotel row and yields a verifiably cited claim whose text the moderation fixture flags. The test now exercises the output check, separately from input moderation and retrieval abstention.

## Grok and PostgreSQL iteration

> Show the actual stages of retrieval, generation, and citation verification. Run PostgreSQL and pgvector directly in the workspace without Docker. Use a local model for embeddings and send only retrieved context to Grok for answers. Preserve user scoping, version checks, and the delete-and-reupload guarantee.

The Grok adapter uses the structured answer schema from the original implementation. In Grok mode, pgvector computes cosine similarity for normalized MiniLM embeddings. The progress diagram shows stages recorded by the backend, without exposing model reasoning or internal prompts.

## Sarvam integration

> Keep MiniLM and pgvector, add Sarvam as a configurable answer provider, and verify the real API with a synthetic PDF. Preserve source and exact quote checks.

The initial `sarvam-105b` configuration authenticated but repeatedly abstained on an answerable PDF table question in the end-to-end workflow. I compared the extracted text with the actual model response and then tried `sarvam-105b-conversations`. It returned the correct table quote, abstained for an unrelated question, and passed the deletion check. That smoke test drove the Sarvam model default.
