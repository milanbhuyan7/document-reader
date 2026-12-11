import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import { z } from "zod";
import type { Stage } from "../shared/progress";
import { type AI } from "./ai";
import { authRoutes, requireUser } from "./auth";
import { extract } from "./documents";
import { HttpError } from "./errors";
import { isOverview, retrieve, verify } from "./retrieval";
import {
  countOtherPassages, countSearchPassages, deleteDocument, documentIndex, findDocument, loadPassages, revision,
  saveDocument, workspaceSnapshot,
} from "./store";

const maxFileSize = 20 * 1024 * 1024;
const idSchema = z.string().uuid();
const multipart = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxFileSize, files: 1, fields: 0, parts: 1 }, defParamCharset: "utf8" }).single("file");
const questionSchema = z.object({
  question: z.string().trim().min(1).max(1200),
  documentId: idSchema.optional(),
  expectedRevision: z.number().int().nonnegative(),
  history: z.array(z.object({
    question: z.string().max(1200), answer: z.string().max(1800),
  })).max(3).default([]),
});

function checkOrigin(request: Request) {
  const site = request.get("Sec-Fetch-Site");
  const origin = request.get("Origin");
  if (origin) {
    try {
      if (origin === process.env.APP_ORIGIN || new URL(origin).host === request.get("Host")) return;
    } catch {
      throw new HttpError(403, "Invalid request origin.");
    }
    throw new HttpError(403, "Cross-origin requests are blocked.");
  }
  if (site && !["same-origin", "same-site", "none"].includes(site)) {
    throw new HttpError(403, "Cross-origin requests are blocked.");
  }
}

export function createApi(ai: AI) {
  const router = express.Router();
  const indexing = new Set<string>();
  const querying = new Set<string>();
  const progress = new Map<string, { snapshot?: number; stages: Stage[] }>();

  function track(req: Request, owner: string, snapshot?: number) {
    const operation = idSchema.safeParse(req.get("X-Operation-ID"));
    const stages: Stage[] = [];
    const key = operation.success ? owner + "/" + operation.data : undefined;
    const record = { snapshot, stages };
    if (key) progress.set(key, record);
    return {
      stages,
      add(label: string, detail: string, info?: Omit<Stage, "label" | "detail">) { stages.push({ label, detail, ...info }); },
      close() { if (key && progress.get(key) === record) progress.delete(key); },
    };
  }
  const usage = rateLimit({
    windowMs: 60_000, limit: 20, keyGenerator: async req => (await requireUser(req)).id,
    standardHeaders: "draft-8", legacyHeaders: false,
    message: { error: "Too many requests. Try again in a minute." },
  });

  router.use(express.json({ limit: "24kb" }));
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    const origin = req.get("Origin");
    if (origin && origin === process.env.APP_ORIGIN) {
      res.set({
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Accept, Content-Type, X-Workspace-Account, X-Operation-ID",
        "Vary": "Origin",
      });
    }
    if (req.method === "OPTIONS") {
      if (!origin || origin !== process.env.APP_ORIGIN) return next(new HttpError(403, "Cross-origin requests are blocked."));
      return res.sendStatus(204);
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) checkOrigin(req);
    next();
  });
  authRoutes(router);

  router.get("/workspace", async (req, res) => {
    const { id, email } = await requireUser(req);
    res.json({ email, ...await workspaceSnapshot(id, ai.embeddingModel), aiReady: ai.enabled, canIndex: ai.enabled || !!ai.localIndexing, configurationHint: ai.configurationHint });
  });

  router.get("/progress/:id", async (req, res) => {
    const { id: owner } = await requireUser(req);
    const operation = progress.get(owner + "/" + idSchema.parse(req.params.id));
    const current = operation && (operation.snapshot === undefined || await revision(owner) === operation.snapshot);
    res.json({ stages: current ? operation.stages : [] });
  });

  router.get("/documents/:id/index", async (req, res) => {
    const { id: owner } = await requireUser(req);
    const index = await documentIndex(owner, idSchema.parse(req.params.id));
    if (!index) throw new HttpError(404, "Document not found.");
    res.json(index);
  });

  async function upload(req: Request, documentId?: string) {
    const { id: owner } = await requireUser(req);
    const previous = documentId ? await findDocument(owner, documentId) : undefined;
    if (documentId && !previous) throw new HttpError(404, "Document not found.");
    if (!req.file) throw new HttpError(400, "Choose one file to upload.");
    if (indexing.has(owner) || indexing.size >= 4) throw new HttpError(429, "Indexing is busy. Try again shortly.");
    if (!ai.enabled && !ai.localIndexing) throw new HttpError(503, ai.configurationHint ?? "Set the provider API key on the server before uploading.");
    const id = documentId ?? randomUUID();
    indexing.add(owner);
    const flow = track(req, owner);
    try {
      if (!previous && (await workspaceSnapshot(owner, ai.embeddingModel)).documents.length >= 30) {
        throw new HttpError(413, "This workspace allows up to 30 documents.");
      }
      flow.add("Read the file", "Extract selectable text and preserve PDF page numbers.", { kind: "extract" });
      const { passages, ...parsed } = await extract(req.file);
      if (await countOtherPassages(owner, id) + passages.length > 2500) {
        throw new HttpError(413, "This workspace has reached its indexing limit. Remove a document to free space.");
      }
      const indexedPages = new Set(passages.map(passage => passage.page));
      const skippedPages = Array.from({ length: parsed.pages }, (_, i) => i + 1).filter(page => !indexedPages.has(page));
      flow.add("Build the search index", `Split the extracted text into ${passages.length} passages and create embeddings.`, {
        kind: "index",
        facts: [
          { label: "Embedding model", value: ai.embeddingLabel ?? ai.embeddingModel },
          { label: "Pages indexed", value: `${indexedPages.size} of ${parsed.pages}` },
          { label: "Skipped pages", value: skippedPages.join(", ") || "None" },
        ],
      });
      const vectors = await ai.embed(passages.map(passage => passage.text));
      const document = {
        ...parsed, id, version: (previous?.version ?? 0) + 1, updatedAt: new Date().toISOString(),
      };
      await requireUser(req);
      const currentRevision = await saveDocument(
        owner, document, passages.map((passage, i) => ({ ...passage, vector: vectors[i] })),
        ai.embeddingModel, previous?.version,
      );
      flow.add("Ready to search", previous
        ? `Version ${document.version} is active. The earlier version’s passages and embeddings were removed.`
        : `${passages.length} passages are searchable in your library.`, {
        kind: "index", facts: [
          { label: "Storage", value: "PostgreSQL · pgvector" },
          { label: "Vector dimensions", value: String(vectors[0]?.length ?? 0) },
          { label: "Active version", value: String(document.version) },
        ],
      });
      return { document, revision: currentRevision, stages: flow.stages };
    } finally {
      flow.close();
      indexing.delete(owner);
    }
  }

  router.post("/documents", usage, multipart, async (req, res) => {
    res.status(201).json(await upload(req));
  });
  router.put("/documents/:id", usage, multipart, async (req, res) => {
    res.json(await upload(req, idSchema.parse(req.params.id)));
  });
  router.delete("/documents/:id", usage, async (req, res) => {
    const { id } = await requireUser(req);
    const currentRevision = await deleteDocument(id, idSchema.parse(req.params.id));
    if (currentRevision === undefined) throw new HttpError(404, "Document not found.");
    res.json({ revision: currentRevision });
  });

  router.post("/chat", usage, async (req, res) => {
    const { id } = await requireUser(req);
    const { question, documentId, expectedRevision, history } = questionSchema.parse(req.body);
    const snapshot = await revision(id);
    const checkRevision = async () => {
      await requireUser(req);
      if (await revision(id) !== snapshot || expectedRevision !== snapshot) {
        throw new HttpError(409, "Your documents changed. Ask again against the current library.");
      }
    };
    await checkRevision();
    if (documentId && !await findDocument(id, documentId)) throw new HttpError(404, "Document not found.");
    if (querying.has(id) || querying.size >= 12) throw new HttpError(429, "Chat is busy. Try again shortly.");
    const flow = track(req, id, snapshot);
    const abstain = (detail: string) => {
      flow.add("Withhold the answer", detail, { kind: "stop" });
      return res.json({
        status: "insufficient", message: "I couldn’t find enough evidence in the current sources to answer that.",
        claims: [], revision: snapshot, stages: flow.stages,
      });
    };
    querying.add(id);
    try {
      const count = await countSearchPassages(id, documentId, ai.embeddingModel);
      await checkRevision();
      if (!count) return abstain("There were no indexed passages in the selected scope.");
      if (!ai.enabled) throw new HttpError(503, ai.configurationHint ?? "Set the provider API key on the server.");

      flow.add("Check the question", "Run the question through the configured safety check.", { kind: "verify" });
      if (await ai.flagged(question)) throw new HttpError(422, "This question was flagged by the safety check.");
      await checkRevision();
      const query = history.length ? question + "\nPrevious question: " + history.at(-1)?.question : question;
      flow.add("Search for evidence", `Compare the question with ${count} indexed passages in ${documentId ? "the selected document" : "your library"} using keyword scoring and PostgreSQL pgvector similarity.`, {
        kind: "search", facts: [{ label: "Passages in scope", value: String(count) }],
      });
      const [vector] = await ai.embed([query]);
      await checkRevision();
      const ranked = retrieve(await loadPassages(id, documentId, ai.embeddingModel, vector), query, question);
      const matches = ranked.map(item => item.passage);
      await checkRevision();
      const passages = ranked.map(({ passage, semantic, keywords, selection }, i) => ({
        source: `S${i + 1}`, name: passage.name, page: passage.page,
        excerpt: passage.text.slice(0, 1100), similarity: semantic, keywords, selection,
      }));
      flow.add("Filter and rank", "Combine semantic similarity with matching keywords. Sparse results can include nearby context. Overview questions sample distinct pages.", {
        kind: "search", facts: [
          { label: "Selected", value: String(matches.length) },
          { label: "Left out", value: String(count - matches.length) },
        ], passages,
      });
      if (!matches.length) return abstain("Search returned no matching passages.");
      const matchedDocuments = new Set(matches.map(match => match.documentId)).size;
      flow.add("Draft from sources", `Send ${matches.length} matching passages from ${matchedDocuments} document(s) to ${ai.provider ?? "the answer model"} with the question.`, { kind: "model", facts: [{ label: "Provider", value: ai.provider ?? "Configured provider" }] });
      const draft = await ai.answer(question, history, matches.map((passage, i) => ({
        source: `S${i + 1}`, document: passage.name, page: passage.page, text: passage.text,
      })));
      await checkRevision();
      const overview = isOverview(question);
      const { claims, reason, omitted } = verify(draft, matches, overview);
      if (reason) return abstain(reason);
      const citationCount = claims.reduce((count, claim) => count + claim.citations.length, 0);
      flow.add("Verify and check the answer", `Matched ${citationCount} quoted excerpt(s) against the retrieved text. Run the generated answer through moderation.`, { kind: "verify", facts: [{ label: "Verified quotes", value: String(citationCount) }, { label: "Claims omitted", value: String(omitted) }] });
      if (await ai.flagged(claims.map(claim => claim.text).join("\n"))) {
        throw new HttpError(422, "The generated answer was flagged by the safety check.");
      }
      await checkRevision();
      const message = overview
        ? `Based on ${new Set(matches.map(match => match.documentId + ":" + match.page)).size} retrieved source pages.${omitted ? ` ${omitted} draft point(s) omitted because their citations could not be verified.` : ""}`
        : undefined;
      return res.json({ status: "answered", message, claims, revision: snapshot, stages: flow.stages });
    } finally {
      flow.close();
      querying.delete(id);
    }
  });

  router.use((_req, _res, next) => next(new HttpError(404, "API route not found.")));
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError) return res.status(400).json({ error: "Check the request fields. Passwords must be 10–128 characters." });
    if (error instanceof multer.MulterError) return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400)
      .json({ error: error.code === "LIMIT_FILE_SIZE" ? "Files can be up to 20 MB." : "Send exactly one file." });
    if (error.status === 413 || error.type === "entity.parse.failed") {
      return res.status(error.status).json({ error: "Invalid or oversized request body." });
    }
    if (error.status === 402) {
      return res.status(503).json({
        error: `${ai.provider ?? "The AI provider"} billing blocked the request. Add API credits or raise the project’s spending limit, then retry.`,
      });
    }
    if (error.code === "credit_balance_exhausted" || error.code === "insufficient_quota") {
      return res.status(503).json({ error: `${ai.provider ?? "The AI provider"} is out of API credits. Add credits to the configured project, then retry.` });
    }
    if (typeof error.name === "string" && /API|RateLimit|Authentication|PermissionDenied/.test(error.name)) {
      return res.status(502).json({ error: `${ai.provider ?? "The AI provider"} could not complete the request. Check API access and billing, then try again.` });
    }
    console.error("API failure", error.name);
    return res.status(500).json({ error: "The request could not be completed." });
  };
  router.use(errors);
  return router;
}
