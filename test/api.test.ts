import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { fixtureAI, policyPdf } from "./fixtures";

test("account isolation, paged citations, abstention, moderation, version races, and deletion", async t => {
  const directory = mkdtempSync(join(tmpdir(), "virallens-test-"));
  process.env.DATA_DIR = directory;
  const { createApi } = await import("../server/api");
  const { loadPassages, closeStore, userByEmail } = await import("../server/store");
  const app = express();
  let failEmbedding = false;
  let beforeAnswer: (() => Promise<void>) | undefined;
  app.use("/api", createApi({
    ...fixtureAI,
    provider: "Grok",
    async flagged(input) {
      if (input === "test billing error") throw Object.assign(new Error("Internal provider details"), { status: 402 });
      return fixtureAI.flagged(input);
    },
    async embed(input) {
      if (failEmbedding) throw new Error("Embedding failed");
      return fixtureAI.embed(input);
    },
    async answer(...args) {
      await beforeAnswer?.();
      return fixtureAI.answer(...args);
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await closeStore();
    rmSync(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  async function request(path: string, method = "GET", cookie = "", body?: object | FormData, headers?: HeadersInit) {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("Cookie", cookie);
    if (body && !(body instanceof FormData)) requestHeaders.set("Content-Type", "application/json");
    const response = await fetch(base + path, {
      method, headers: requestHeaders,
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    });
    return { response, data: response.status === 204 ? null : await response.json() };
  }
  async function signup(email: string) {
    const { response } = await request("/auth/signup", "POST", "", { email, password: "decaf-rabbit-29" });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie")!.split(";")[0];
  }
  function file(amount: number) {
    const body = new FormData();
    body.set("file", new Blob([new Uint8Array(policyPdf(amount))], { type: "application/pdf" }), "Atlas Travel Policy.pdf");
    return body;
  }
  const alice = await signup("alice@example.com");
  const bob = await signup("bob@example.com");
  assert.equal((await request("/workspace")).response.status, 401);
  const uploaded = await request("/documents", "POST", alice, file(180));
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
  const { document } = uploaded.data;
  const path = "/documents/" + document.id;
  const chat = (question: string, expectedRevision: number, cookie = alice, documentId?: string) =>
    request("/chat", "POST", cookie, { question, expectedRevision, documentId });

  assert.equal(document.pages, 2);
  assert.equal(document.version, 1);
  assert.equal(uploaded.data.revision, 1);
  assert.deepEqual(uploaded.data.stages.map((stage: { label: string }) => stage.label),
    ["Read the file", "Build the search index", "Ready to search"]);
  assert.equal((await request("/workspace", "GET", bob)).data.documents.length, 0);
  assert.equal((await request(path + "/index", "GET", bob)).response.status, 404);
  const index = await request(path + "/index", "GET", alice);
  assert.deepEqual(index.data.pages.map((page: { page: number }) => page.page), [1, 2]);
  assert.equal((await request(path, "DELETE", bob)).response.status, 404);
  assert.equal((await request(path, "PUT", bob, file(250))).response.status, 404);
  assert.equal((await chat("Standard hotel", 0, bob, document.id)).response.status, 404);
  assert.equal((await chat("Standard hotel", 0, bob)).data.status, "insufficient");
  assert.equal((await request(path, "DELETE", alice, undefined, { Origin: "https://elsewhere.example" })).response.status, 403);
  assert.equal((await request("/workspace", "GET", bob, undefined, { "X-Workspace-Account": "alice@example.com" })).response.status, 401);

  const question = "What is the standard hotel cap?";
  const initial = await chat(question, 1);
  assert.equal(initial.response.status, 200);
  assert.match(initial.data.claims[0].text, /USD 180/);
  const ranking = initial.data.stages.find((stage: { label: string }) => stage.label === "Filter and rank");
  assert.ok(ranking.passages.some((item: { page: number; keywords: string[] }) => item.page === 2 && item.keywords.includes("hotel")));
  const summary = await chat("Summarize the key points", 1);
  const summaryRank = summary.data.stages.find((stage: { label: string }) => stage.label === "Filter and rank");
  assert.equal(new Set(summaryRank.passages.map((item: { page: number }) => item.page)).size, 2);
  const { verify } = await import("../server/retrieval");
  const scoped = await loadPassages((await userByEmail("alice@example.com"))!.id,
    document.id, fixtureAI.embeddingModel, [1, 0]);
  const table = scoped.find(item => item.page === 2)!;
  const mixed = { status: "answered" as const, claims: [
    { text: "There is a maximum per night.", evidence: [{ source: "S1", quote: "Maximum per night Standard hotel" }] },
    { text: "An invented claim.", evidence: [{ source: "S1", quote: "Standard hotel USD 9999" }] },
  ] };
  const partial = verify(mixed, [table], true);
  assert.equal(partial.omitted, 1);
  assert.equal(partial.claims[0].citations[0].quote, "Maximum per night\nStandard hotel");
  assert.match(verify(mixed, [table]).reason!, /did not match/);
  assert.equal(initial.data.claims[0].citations[0].page, 2);
  assert.match(initial.data.claims[0].citations[0].quote, /Standard hotel.*USD 180/);
  assert.equal((await chat("invented", 1)).data.status, "insufficient");
  assert.equal((await chat("How many guests are allowed in each room?", 1)).data.status, "insufficient");
  assert.equal((await chat("test moderation flag", 1)).response.status, 422);
  const billing = await chat("test billing error", 1);
  assert.equal(billing.response.status, 503);
  assert.match(billing.data.error, /Grok billing blocked/);
  assert.doesNotMatch(billing.data.error, /Internal provider details/);
  assert.equal((await chat("moderated output standard hotel", 1)).response.status, 422);

  failEmbedding = true;
  assert.equal((await request(path, "PUT", alice, file(250))).response.status, 500);
  failEmbedding = false;
  assert.match((await chat(question, 1)).data.claims[0].text, /USD 180/);

  let proceed!: () => void;
  let modelStarted!: () => void;
  const started = new Promise<void>(resolve => { modelStarted = resolve; });
  const resume = new Promise<void>(resolve => { proceed = resolve; });
  beforeAnswer = () => { modelStarted(); return resume; };
  const operationId = "8c34529f-8750-4e8d-a1d9-b91bc3a4607e";
  const pending = request("/chat", "POST", alice, { question, expectedRevision: 1 }, { "X-Operation-ID": operationId });
  await started;
  const progressPath = "/progress/" + operationId;
  const progress = await request(progressPath, "GET", alice);
  assert.equal(progress.data.stages.at(-1).label, "Draft from sources");
  assert.deepEqual((await request(progressPath, "GET", bob)).data.stages, []);
  const replaced = await request(path, "PUT", alice, file(210));
  proceed();
  assert.equal(replaced.response.status, 200);
  assert.equal(replaced.data.document.version, 2);
  assert.equal((await pending).response.status, 409);
  assert.equal((await chat(question, 1)).response.status, 409);
  const current = await chat(question, 2);
  assert.match(current.data.claims[0].text, /USD 210/);
  assert.equal(current.data.claims[0].citations[0].version, 2);
  assert.equal(current.data.stages.at(-1).label, "Verify and check the answer");

  assert.equal((await request(path, "DELETE", alice)).response.status, 200);
  assert.equal((await request(path + "/index", "GET", alice)).response.status, 404);
  assert.equal((await chat(question, 3)).data.status, "insufficient");
  assert.deepEqual(await loadPassages((await userByEmail("alice@example.com"))!.id, undefined, fixtureAI.embeddingModel, [1, 0]), []);
  const unrelated = new FormData();
  unrelated.set("file", new Blob(["Employees may adopt a workplace plant."]), "Plant Policy.txt");
  const added = await request("/documents", "POST", alice, unrelated);
  assert.equal(added.response.status, 201);
  assert.equal((await chat(question, added.data.revision)).data.status, "insufficient");
  assert.deepEqual(await loadPassages((await userByEmail("alice@example.com"))!.id, document.id, fixtureAI.embeddingModel, [1, 0]), []);
  assert.equal((await request("/auth/logout", "POST", alice)).response.status, 204);
  assert.equal((await request("/workspace", "GET", alice)).response.status, 401);
});
