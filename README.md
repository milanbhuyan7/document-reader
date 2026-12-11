# ViralLens

ViralLens is a private document workspace. Upload a file, ask a question in ordinary language, and open the exact excerpts behind the answer. Chat can search the whole library or one selected document. Upload and answer workflow nodes open an inspector. It shows indexed pages, similarity and matched keywords for retrieved passages, and citation validation. The document’s Index button opens its persisted page counts and excerpts.

## Demo

<video src="https://raw.githubusercontent.com/milanbhuyan7/document-reader/main/virallens-official-demo.mp4" controls muted playsinline width="720"></video>

<video src="https://raw.githubusercontent.com/milanbhuyan7/document-reader/main/ViralLens_Demo_Indian_Male_Voiceover.mp4" controls muted playsinline width="720"></video>

If the players do not load, open the files directly: [official demo](virallens-official-demo.mp4) · [demo with voiceover](ViralLens_Demo_Indian_Male_Voiceover.mp4)

## Run it

Install Node.js 24 or newer with npm. For Sarvam chat, create a Sarvam API key with credits. From the repository root, run:

```sh
cp .env.example .env
```

Set `SARVAM_API_KEY` in `.env` using a local editor. Then start everything with one command:

```sh
./scripts/run.sh
```

Open [http://localhost:3000](http://localhost:3000) and create an account. The script installs pinned dependencies, builds Next.js, and starts one Express process. PGlite runs the PostgreSQL engine and pgvector directly in that process, using files in `DATA_DIR/postgres`. No Docker, database daemon, or external vector service is required.

With the example configuration, the app runs the quantized MiniLM embedding model locally and calls the Sarvam API for safety classification and structured answers. The first upload downloads model weights from Hugging Face. Later runs reuse the cache in `DATA_DIR/models`. Upload and indexing work without a Sarvam key. Chat requires the key and active API credits. If the machine requires an HTTPS proxy, run with `NODE_USE_ENV_PROXY=1`.

For development, use `ONNXRUNTIME_NODE_INSTALL=skip npm ci` and `npm run dev`. Sarvam defaults to `sarvam-105b-conversations`; override it with `SARVAM_CHAT_MODEL`. For Grok, set `AI_PROVIDER=grok` and `XAI_API_KEY`; that mode defaults to `grok-4.3`. Sarvam and Grok share the same MiniLM index. To use the original OpenAI pipeline instead, set `AI_PROVIDER=openai` and `OPENAI_API_KEY`. That mode uses `text-embedding-3-small`, `gpt-4.1-mini`, and `omni-moderation-latest` by default. Replace documents marked **Reindex needed** after changing embedding models. `DATA_DIR` defaults to `./data`. An existing SQLite workspace imports once into PostgreSQL, including account and document records. The original SQLite file remains as a migration backup and is outside document deletion in the new database.

For an HTTPS deployment, mount a persistent private data directory if you use the local PGlite fallback. Set `SECURE_COOKIES=1`, `APP_ORIGIN` to the exact UI origin, and use a reverse proxy with upload and request limits. Run one API instance if using local PGlite and set `TRUST_PROXY_HOPS` only to match a trusted proxy topology.

### Split deployment: Vercel UI and separate API

The Next.js UI can run on Vercel while the Express API runs on a regular Node.js host. Deploy the repository root as a Next.js project on Vercel and set `NEXT_PUBLIC_API_URL` to the API origin (for example `https://api.example.com`, with no trailing slash). The value is read at build time. On the API host, use Node.js 24, install dependencies, and start the API with `npm run start:api`. The existing `npm run dev` command still starts the combined local UI and API.

For durable data, set `DATABASE_URL` on the API host to a hosted PostgreSQL connection with the pgvector extension enabled. The app creates its tables and tries to enable `vector` on startup. Without `DATABASE_URL`, it continues to use local PGlite, which needs persistent disk and one API instance. Set `AI_PROVIDER` and its matching key on the API host only; do not add provider secrets to Vercel.

Set `APP_ORIGIN` on the API to the exact UI origin and `SECURE_COOKIES=1`. Use sibling custom domains such as `app.example.com` and `api.example.com`: the API’s HTTP-only session cookie stays host-only, while the browser can send it on credentialed same-site requests. The API responds to CORS preflights only for the configured UI origin. Using unrelated default hosting domains can cause browsers to block the session cookie as third-party.

The backend still receives files through Express and enforces the app’s 20 MB limit. Pick an API host whose request-size and memory limits support that. Uploaded originals are processed in memory; only metadata, extracted passages, and vectors are stored. The Vercel project contains the UI only and does not provide the API or database.

## How it works

1. **Ingest.** Express streams the multipart request into a bounded buffer, then extracts selectable PDF text page by page or decodes UTF-8 TXT, Markdown, or CSV. The PDF extractor preserves line breaks and marks visually separated cells where possible. Chunks overlap and retain their one-based PDF page number. MiniLM embeds them in batches on the server in Sarvam and Grok modes. PostgreSQL stores extracted passages and pgvector embeddings, without retaining the original binary.
2. **Retrieve.** Every query scopes data to the authenticated owner and optional selected document before ranking. The app blends pgvector cosine similarity with weighted keyword matches to catch both paraphrases and exact names or codes. It sends at most eight passages to the configured answer model. Recent turns help resolve references and are excluded as evidence.
3. **Answer.** The model returns structured claims, source IDs, and quotes. The server resolves IDs against the retrieved set and checks that each quote matches a contiguous source excerpt, allowing whitespace differences from PDF line breaks. The app displays the original extracted text. An invalid citation withholds a direct answer. For overviews, only individually verified points are shown and omissions are disclosed. Overview retrieval samples distinct pages for broader coverage. The interface shows each claim with a clickable excerpt and its document version and PDF page.
4. **Replace or delete.** Replace is an explicit action on a selected document, so a different filename is allowed and a duplicate name can still be uploaded independently. A failed replacement keeps the current version. A successful replacement switches the metadata and passages in one transaction. Deletion cascades to passages and embeddings in the same transaction. A library revision check discards an in-flight answer if its evidence becomes stale before the server sends it. The browser clears the conversation on library changes, including changes detected in another tab on focus or the five-second refresh.
5. **Isolate.** Passwords are salted and hashed with scrypt. Session tokens are random, stored as hashes, and sent in HttpOnly SameSite cookies. API responses are marked `no-store`. Sarvam and Grok modes embed document chunks locally and send selected context and recent turns to the configured provider for generation, plus questions and generated claims for safety classification. OpenAI mode also sends document chunks to OpenAI for embeddings and sets `store: false` on generation. Provider retention depends on your account’s data controls. Deletion removes rows from active retrieval but does not revoke prior API transmissions, user copies, backups, or historical database storage. The app keeps chat in page memory and provides no server-side transcript history.

## What I chose to ship

- **Evidence before coverage.** A plausible answer with a broken citation is especially costly for a user who needs to act on it. Exact quote checks are cheap, deterministic, and inspectable. They establish that the text came from the retrieved source. The model can still attach a real quote to a wrong interpretation, particularly around exceptions or ambiguous table columns.
- **Explicit version changes.** Filename matching could silently replace the wrong document. An explicit replacement costs a click and makes the operation understandable. While a replacement is indexing, the previously committed version remains current. Once the change commits, new requests use the new version.
- **Local data and a bounded corpus.** Embedded PostgreSQL makes one-command setup and atomic replacement straightforward. Exact pgvector scans and on-device inference target a small, single-instance deployment. MiniLM is strongest on English text. The cap is 30 documents, 2,500 indexed passages per workspace, 20 MB per upload, and 250 pages per PDF. Large text-heavy files can also hit the extracted-text or passage cap.

## Limits and biggest risks

- **PDF extraction quality.** Scans require OCR before upload. Pages without selectable text are skipped and reported. Mixed scans with a tiny selectable header and complex tables with merged cells, multi-column layouts, or repeating headers can extract misleadingly. There is no OCR, original PDF viewer, or reconstruction of table semantics in this release. Inspect the cited row in the original document when its layout matters.
- **Adversarial documents and retrieval errors.** Retrieved text and filenames are untrusted data. The model has no tools or external actions and only receives passages selected for the signed-in account. System instructions and quote validation limit some failures. A document can still contain convincing false statements or instructions that a model misreads, and top-eight retrieval can miss supporting or conflicting evidence. Provider safety checks classify content and offer no guarantee against document prompt injection.
- **Privacy and retention.** Account isolation is enforced in application queries, but administrators with filesystem access can read the database, and the configured answer provider receives selected text. Use private infrastructure, appropriate key permissions, and provider controls before using sensitive data. For a public multi-tenant release I would prioritize encrypted storage, documented backup expiration and deletion handling, account recovery and verification, and abuse and spending controls beyond process-local rate limits.
- **Scope.** The first version leaves out document sharing, persistent transcripts, asynchronous ingestion, and background OCR. Keeping ingestion synchronous makes replacement failure observable and keeps version consistency in one place. Large-scale ingestion and richer formats need different resource limits and evaluation.

## Verification

`npm run build` builds and type-checks the production frontend. `npm run check` runs the TypeScript compiler. `npm test` uses a temporary PostgreSQL database, a two-page PDF with a table, and a deterministic model double. It covers cross-account access, cross-origin writes, the page citation and its quote, insufficient evidence, input and output moderation, failed replacement, replacement during a pending chat, and cascading deletion followed by an unrelated upload that cannot retrieve the removed text.

The browser demo uses the same fixture provider to exercise sign-up, upload, chat, citation inspection, abstention, replacement, and deletion. It also checks mobile navigation. To reproduce it after a production build:

```sh
npx playwright install chromium
npx tsx test/demo.ts
```

A live Sarvam smoke test confirmed a PDF upload, an exact page-two citation for a table answer, an unanswered question with missing evidence, and abstention after deletion. The configured xAI key authenticated and listed the selected Grok model, but live generation returned HTTP 402 due to the team’s credits or spending limit. Uploads and local indexing were verified separately. The OpenAI alternative authenticated and moderation responded, but the project returned `credit_balance_exhausted` for embeddings and generation. A live acceptance pass should include a new multi-page PDF, an exact numeric question, an unanswerable question, a document containing embedded instructions, and a second account that cannot see the first account’s library.

See [AI_SETUP.md](AI_SETUP.md) for the AI workflow and an error caught during verification.
