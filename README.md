# ViralLens

ViralLens is a private document workspace. Upload a file, ask a question in ordinary language, and open the exact excerpts behind the answer. Chat can search the whole library or one selected document. Upload progress shows extraction and indexing. Each answer includes an expandable explanation of the search, drafting, and citation checks.

## Run it

Install Node.js 24 or newer with npm. Create an OpenAI API key in a project with billing and access to the models below. From the repository root, run:

```sh
cp .env.example .env
```

Set `OPENAI_API_KEY` in `.env` using a local editor. Then start everything with one command:

```sh
./scripts/run.sh
```

Open [http://localhost:3000](http://localhost:3000) and create an account. The script installs pinned dependencies, builds the Next.js app, and starts one Express server for the UI and API. SQLite is embedded in Node, and PDF parsing runs locally. No Docker, database server, vector service, or Python runtime is required. The app can start without a key, but upload and chat require one. A ChatGPT subscription does not supply an API key or API credits.

For development, use `npm ci` and `npm run dev`. The default models are `text-embedding-3-small` for retrieval, `gpt-4.1-mini` for structured answers, and `omni-moderation-latest` for checking questions and generated claims. Change the embedding model only if you can reindex existing documents by replacing them, since the app only searches vectors made with the current model. `DATA_DIR` defaults to `./data`.

For an HTTPS deployment, mount a persistent private data directory, set `SECURE_COOKIES=1` and `APP_ORIGIN` to the exact public origin, and use a reverse proxy with upload and request limits. Run one app instance and set `TRUST_PROXY_HOPS` only to match a trusted proxy topology. The preview is for the workspace owner. Reviewers can run their own copy.

## How it works

1. **Ingest.** Express streams the multipart request into a bounded buffer, then extracts selectable PDF text page by page or decodes UTF-8 TXT, Markdown, or CSV. The PDF extractor preserves line breaks and marks visually separated cells where possible. Chunks overlap and retain their one-based PDF page number. OpenAI embeds them in batches. SQLite stores extracted passages and vectors, without retaining the original binary.
2. **Retrieve.** Every query scopes data to the authenticated owner and optional selected document before ranking. The app blends cosine similarity with weighted keyword matches to catch both paraphrases and exact names or codes. It sends at most eight passages to OpenAI. Recent turns help resolve references and are excluded as evidence.
3. **Answer.** The model returns structured claims, source IDs, and quotes. The server resolves IDs against the retrieved set and checks that each quote is a contiguous substring, allowing outer whitespace trimming. An unknown source, invalid quote, or missing evidence for any claim causes the entire answer to be withheld. The interface shows each claim with a clickable excerpt and its document version and PDF page.
4. **Replace or delete.** Replace is an explicit action on a selected document, so a different filename is allowed and a duplicate name can still be uploaded independently. A failed replacement keeps the current version. A successful replacement switches the metadata and passages in one transaction. Deletion cascades to passages and embeddings in the same transaction. A library revision check discards an in-flight answer if its evidence becomes stale before the server sends it. The browser clears the conversation on library changes, including changes detected in another tab on focus or the five-second refresh.
5. **Isolate.** Passwords are salted and hashed with scrypt. Session tokens are random, stored as hashes, and sent in HttpOnly SameSite cookies. API responses are marked `no-store`. The application sends document chunks to OpenAI for embeddings, the selected context and recent turns for generation, and questions and generated claims for moderation. Chat completion storage is disabled with `store: false`. Provider retention depends on the OpenAI project’s data controls. SQLite uses secure deletion, but deletion cannot revoke prior API transmissions, user copies, or infrastructure backups. The app keeps chat in page memory and provides no server-side transcript history.

## What I chose to ship

- **Evidence before coverage.** A plausible answer with a broken citation is especially costly for a user who needs to act on it. Exact quote checks are cheap, deterministic, and inspectable. They establish that the text came from the retrieved source. The model can still attach a real quote to a wrong interpretation, particularly around exceptions or ambiguous table columns.
- **Explicit version changes.** Filename matching could silently replace the wrong document. An explicit replacement costs a click and makes the operation understandable. While a replacement is indexing, the previously committed version remains current. Once the change commits, new requests use the new version.
- **Local data and a bounded corpus.** SQLite makes the one-command setup and atomic replacement straightforward. Exact vector scanning and synchronous SQLite calls limit the service to a small, single-instance deployment. The cap is 30 documents, 2,500 indexed passages per workspace, 20 MB per upload, and 250 pages per PDF. Large text-heavy files can also hit the extracted-text or passage cap.

## Limits and biggest risks

- **PDF extraction quality.** Scans require OCR before upload. Pages without selectable text are skipped and reported. Mixed scans with a tiny selectable header and complex tables with merged cells, multi-column layouts, or repeating headers can extract misleadingly. There is no OCR, original PDF viewer, or reconstruction of table semantics in this release. Inspect the cited row in the original document when its layout matters.
- **Adversarial documents and retrieval errors.** Retrieved text and filenames are untrusted data. The model has no tools or external actions and only receives passages selected for the signed-in account. System instructions and quote validation limit some failures. A document can still contain convincing false statements or instructions that a model misreads, and top-eight retrieval can miss supporting or conflicting evidence. OpenAI moderation checks content categories and offers no guarantee against document prompt injection.
- **Privacy and retention.** Account isolation is enforced in application queries, but administrators with filesystem access can read the database, and OpenAI receives text. Use private infrastructure, appropriate key permissions, and provider controls before using sensitive data. For a public multi-tenant release I would prioritize encrypted storage, documented backup expiration and deletion handling, account recovery and verification, and abuse and spending controls beyond process-local rate limits.
- **Scope.** The first version leaves out document sharing, persistent transcripts, asynchronous ingestion, and background OCR. Keeping ingestion synchronous makes replacement failure observable and keeps version consistency in one place. Large-scale ingestion and richer formats need different resource limits and evaluation.

## Verification

`npm run build` builds and type-checks the production frontend. `npm run check` runs the TypeScript compiler. `npm test` uses a temporary SQLite database, a two-page PDF with a table, and a deterministic model double. It covers cross-account access, cross-origin writes, the page citation and its quote, insufficient evidence, input and output moderation, failed replacement, replacement during a pending chat, and cascading deletion followed by an unrelated upload that cannot retrieve the removed text.

The browser demo uses the same fixture provider to exercise sign-up, upload, chat, citation inspection, abstention, replacement, and deletion. It also checks mobile navigation. To reproduce it after a production build:

```sh
npx playwright install chromium
npx tsx test/demo.ts
```

The live OpenAI endpoints require a project key. A configured key authenticated and moderation responded, but the project returned `credit_balance_exhausted` for embeddings and generation. Live answer quality and latency are still unverified. A live acceptance pass should include a new multi-page PDF, an exact numeric question, an unanswerable question, a document containing embedded instructions, and a second account that cannot see the first account’s library.

See [AI_SETUP.md](AI_SETUP.md) for the AI workflow and an error caught during verification.
