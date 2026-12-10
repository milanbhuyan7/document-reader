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
import { retrieve, verify } from "./retrieval";
import {
  countOtherPassages, deleteDocument, findDocument, listDocuments, loadPassages, revision,
  saveDocument, transaction,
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
  if (site && site !== "same-origin" && site !== "none") {
    throw new HttpError(403, "Cross-origin requests are blocked.");
  }
  const origin = request.get("Origin");
  if (!origin) return;
  try {
    if (origin === process.env.APP_ORIGIN || new URL(origin).host === request.get("Host")) return;
  } catch {
    throw new HttpError(403, "Invalid request origin.");
  }
  throw new HttpError(403, "Cross-origin requests are blocked.");
}

export function createApi(ai: AI) {
  const router = express.Router();
  const indexing = new Set<string>();
  const querying = new Set<string>();
  const progress = new Map<string, { owner: string; stages: Stage[] }>();

  function track(req: Request, owner: string) {
    const operation = idSchema.safeParse(req.get("X-Operation-ID"));
    const stages: Stage[] = [];
    const key = operation.success ? owner + "/" + operation.data : undefined;
    const record = { owner, stages };
    if (key) progress.set(key, record);
    return {
      stages,
      add(label: string, detail: string) { stages.push({ label, detail }); },
      close() { if (key && progress.get(key) === record) progress.delete(key); },
    };
  }
  const usage = rateLimit({
    windowMs: 60_000, limit: 20, keyGenerator: req => requireUser(req).id,
    standardHeaders: "draft-8", legacyHeaders: false,
    message: { error: "Too many requests. Try again in a minute." },
  });

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) checkOrigin(req);
    next();
  });
  router.use(express.json({ limit: "24kb" }));
  authRoutes(router);

  router.get("/workspace", (req, res) => {
    const { id, email } = requireUser(req);
    res.json({ email, documents: listDocuments(id), revision: revision(id), aiReady: ai.enabled });
  });

  router.get("/progress/:id", (req, res) => {
    const { id: owner } = requireUser(req);
    const operation = progress.get(owner + "/" + idSchema.parse(req.params.id));
    res.json({ stages: operation?.stages ?? [] });
  });

  async function upload(req: Request, documentId?: string) {
    const { id: owner } = requireUser(req);
    const previous = documentId ? findDocument(owner, documentId) : undefined;
    if (documentId && !previous) throw new HttpError(404, "Document not found.");
    if (!req.file) throw new HttpError(400, "Choose one file to upload.");
    if (indexing.has(owner) || indexing.size >= 4) throw new HttpError(429, "Indexing is busy. Try again shortly.");
    if (!ai.enabled) throw new HttpError(503, "Set OPENAI_API_KEY on the server before uploading.");
    const id = documentId ?? randomUUID();
    if (!previous && listDocuments(owner).length >= 30) {
      throw new HttpError(413, "This workspace allows up to 30 documents.");
    }

    indexing.add(owner);
    const flow = track(req, owner);
    try {
      flow.add("Read the file", "Extract selectable text and preserve PDF page numbers.");
      const { passages, ...parsed } = await extract(req.file);
      if (countOtherPassages(owner, id) + passages.length > 2500) {
        throw new HttpError(413, "This workspace has reached its indexing limit. Remove a document to free space.");
      }
      flow.add("Build the search index", `Split the text into ${passages.length} passages and send them to OpenAI for embeddings.`);
      const vectors = await ai.embed(passages.map(passage => passage.text));
      const document = {
        ...parsed, id, version: (previous?.version ?? 0) + 1, updatedAt: new Date().toISOString(),
      };
      transaction(() => {
        requireUser(req);
        if (previous && findDocument(owner, id)?.version !== previous.version) {
          throw new HttpError(409, "This document changed during indexing. Refresh and try again.");
        }
        saveDocument(owner, document, passages.map((passage, i) => ({ ...passage, vector: vectors[i] })), ai.embeddingModel);
      });
      flow.add("Ready to search", previous
        ? `Version ${document.version} is active. The earlier version’s passages and embeddings were removed.`
        : `${passages.length} passages are searchable in your library.`);
      return { document, revision: revision(owner), stages: flow.stages };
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
  router.delete("/documents/:id", usage, (req, res) => {
    const { id } = requireUser(req);
    if (!deleteDocument(id, idSchema.parse(req.params.id))) throw new HttpError(404, "Document not found.");
    res.json({ revision: revision(id) });
  });

  router.post("/chat", usage, async (req, res) => {
    const { id } = requireUser(req);
    const { question, documentId, expectedRevision, history } = questionSchema.parse(req.body);
    const snapshot = revision(id);
    const checkRevision = () => {
      requireUser(req);
      if (revision(id) !== snapshot || expectedRevision !== snapshot) {
        throw new HttpError(409, "Your documents changed. Ask again against the current library.");
      }
    };
    checkRevision();
    if (documentId && !findDocument(id, documentId)) throw new HttpError(404, "Document not found.");
    if (querying.has(id) || querying.size >= 12) throw new HttpError(429, "Chat is busy. Try again shortly.");
    const passages = loadPassages(id, documentId, ai.embeddingModel);
    const flow = track(req, id);
    const abstain = (detail: string) => {
      flow.add("Withhold the answer", detail);
      return res.json({
        status: "insufficient", message: "I couldn’t find enough evidence in the current sources to answer that.",
        claims: [], revision: snapshot, stages: flow.stages,
      });
    };
    querying.add(id);
    try {
      if (!passages.length) return abstain("There were no indexed passages in the selected scope.");
      flow.add("Check the question", "Run the question through OpenAI moderation.");
      if (await ai.flagged(question)) throw new HttpError(422, "This question was flagged by the safety check.");
      checkRevision();
      const query = history.length ? question + "\nPrevious question: " + history.at(-1)?.question : question;
      flow.add("Search for evidence", `Compare the question with ${passages.length} indexed passages in ${documentId ? "the selected document" : "your library"} using keyword and semantic search.`);
      const [vector] = await ai.embed([query]);
      const matches = retrieve(passages, vector, query);
      checkRevision();
      if (!matches.length) return abstain("Search returned no matching passages.");
      const matchedDocuments = new Set(matches.map(match => match.documentId)).size;
      flow.add("Draft from sources", `Send ${matches.length} matching passages from ${matchedDocuments} document(s) to OpenAI with the question.`);
      const draft = await ai.answer(question, history, matches.map((passage, i) => ({
        source: `S${i + 1}`, document: passage.name, page: passage.page, text: passage.text,
      })));
      checkRevision();
      const claims = verify(draft, matches);
      if (!claims.length) return abstain("The model did not supply an answer with verifiable quotes.");
      const citationCount = claims.reduce((count, claim) => count + claim.citations.length, 0);
      flow.add("Verify and check the answer", `Matched ${citationCount} quoted excerpt(s) against the retrieved text. Run the generated answer through moderation.`);
      if (await ai.flagged(claims.map(claim => claim.text).join("\n"))) {
        throw new HttpError(422, "The generated answer was flagged by the safety check.");
      }
      checkRevision();
      return res.json({ status: "answered", claims, revision: snapshot, stages: flow.stages });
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
    if (error.code === "credit_balance_exhausted" || error.code === "insufficient_quota") {
      return res.status(503).json({ error: "The OpenAI project is out of API credits. Add credits in OpenAI Billing, then retry." });
    }
    if (typeof error.name === "string" && /API|RateLimit|Authentication|PermissionDenied/.test(error.name)) {
      return res.status(502).json({ error: "OpenAI could not complete the request. Check API access and billing, then try again." });
    }
    console.error("API failure", error.name);
    return res.status(500).json({ error: "The request could not be completed." });
  };
  router.use(errors);
  return router;
}
