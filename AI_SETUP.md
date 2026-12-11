# AI setup

Codex helped implement and verify this take-home in a blank repository. The main product prompt was the original ViralLens brief, plus the direction to use the OpenAI APIs directly for embeddings, generation, and detection, with no Docker.

Implementation instructions used during the build:

> Build a TypeScript Next.js and Tailwind UI and an Express API in one process. Use Node SQLite for accounts, sessions, documents, and their vectors. Scope reads and writes by the signed-in user before ranking. Process PDF pages locally and preserve evidence provenance.
>
> Send a bounded set of retrieved excerpts to OpenAI. Treat document excerpts as untrusted data. Constrain generation to structured claims with exact quotes, and validate all citations server-side. Refuse to fabricate an answer when evidence is missing.
>
> Make replacement atomic, ensure deletion removes indexed evidence, and check the workspace revision before returning chat results. Keep the API key and local database out of Git. Verify the workflow using a second account, an unknown answer, a replaced PDF, and a deleted document. Label any test provider explicitly.

The runtime generation prompt and schema live in [server/ai.ts](server/ai.ts). Prompt text alone is insufficient for provenance. The retrieval and quote checks live in [server/retrieval.ts](server/retrieval.ts).

## What runs in code vs what the model does

Most of the workflow is deterministic application code I own rather than model output:

- **Code:** authentication and per-account scoping, PDF/text extraction with page provenance, chunking, on-device MiniLM embeddings, pgvector plus keyword ranking, workspace revision checks, atomic replacement and cascading deletion, verbatim quote verification, and the withholding rules.
- **Model:** two narrow tasks — safety classification of the question and of the drafted answer, and drafting structured claims with source IDs and quotes from the supplied passages. The model has no tools and sees only retrieved excerpts for the signed-in account.

The result is that a wrong, truncated, or absent model answer degrades to a withheld answer instead of a fabricated one: every citation is re-verified in code before anything is shown.

## What the AI got wrong

The first AI-written output-moderation regression used the question “moderated output.” The test assumed that prompt would reach the fixture generator. It had no overlap with the fixture passages and received an orthogonal embedding, so retrieval correctly abstained before generation. The test returned HTTP 200 instead of the expected moderation error. The fixture now asks “moderated output standard hotel.” That reliably retrieves the hotel row and yields a verifiably cited claim whose text the moderation fixture flags. The test now exercises the output check, separately from input moderation and retrieval abstention.

## Grok and PostgreSQL iteration

> Show the actual stages of retrieval, generation, and citation verification. Run PostgreSQL and pgvector directly in the workspace without Docker. Use a local model for embeddings and send only retrieved context to Grok for answers. Preserve user scoping, version checks, and the delete-and-reupload guarantee.

The Grok adapter uses the structured answer schema from the original implementation. In Grok mode, pgvector computes cosine similarity for normalized MiniLM embeddings. The progress diagram shows stages recorded by the backend, without exposing model reasoning or internal prompts.

## Sarvam integration

> Keep MiniLM and pgvector, add Sarvam as a configurable answer provider, and verify the real API with a synthetic PDF. Preserve source and exact quote checks.

The initial `sarvam-105b` configuration authenticated but repeatedly abstained on an answerable PDF table question in the end-to-end workflow. I compared the extracted text with the actual model response and then tried `sarvam-105b-conversations`. It returned the correct table quote, abstained for an unrelated question, and passed the deletion check. That smoke test drove the Sarvam model default.

Later live use showed `sarvam-105b-conversations` intermittently returns `status: "insufficient"` on identical input, can exceed the original 2,800-token cap when it does answer, and occasionally emits more claims than the verifier accepts. The adapter now retries the draft up to four times with a corrective nudge, allows 6,000 output tokens, and truncates overlong claim lists before the per-claim quote checks. Targeted questions answer reliably; broad summaries of documents dense with personal details remain the least reliable case and still degrade to a withheld answer rather than an unverified one.
