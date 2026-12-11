import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { HttpError } from "./errors";

export type WorkspaceDocument = {
  id: string;
  name: string;
  kind: "pdf" | "txt" | "md" | "csv";
  pages: number;
  skipped: number;
  version: number;
  updatedAt: string;
};

export type Passage = { page: number; text: string };
export type IndexedPassage = Passage & { vector: number[] };
export type SearchPassage = Passage & {
  id: number; documentId: string; name: string; kind: WorkspaceDocument["kind"]; version: number;
  similarity: number;
};

type User = { id: string; email: string; password: string };
type StoreResult<T> = { rows: T[]; affectedRows: number };
type Queryable = { query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<StoreResult<T>> };

const directory = process.env.DATA_DIR || "data";
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 10_000 }) : undefined;
if (!pool) mkdirSync(directory, { recursive: true, mode: 0o700 });
const db = pool ? undefined : new PGlite(join(directory, "postgres"), { extensions: { vector } });
const schema = `
  CREATE EXTENSION IF NOT EXISTS vector;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS documents (
    owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
    name TEXT NOT NULL, kind TEXT NOT NULL, pages INTEGER NOT NULL, skipped INTEGER NOT NULL,
    version INTEGER NOT NULL, updated_at TEXT NOT NULL, embedding_model TEXT NOT NULL,
    PRIMARY KEY(owner, id)
  );
  CREATE TABLE IF NOT EXISTS passages (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, owner TEXT NOT NULL, document_id TEXT NOT NULL,
    page INTEGER NOT NULL, text TEXT NOT NULL, embedding vector NOT NULL,
    FOREIGN KEY(owner,document_id) REFERENCES documents(owner,id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS passages_owner_document ON passages(owner,document_id);
  CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);
`;
const metadata = 'id, name, kind, pages, skipped, version, updated_at AS "updatedAt"';

async function migrateLegacy() {
  if (!db) return;
  const filename = join(directory, "workspace.sqlite");
  if (!existsSync(filename)) return;
  await transact(async tx => {
    if ((await tx.query("SELECT 1 FROM migrations WHERE name = 'legacy-sqlite'")).rows.length) return;
    const legacy = new DatabaseSync(filename, { readOnly: true });
    try {
      for (const row of legacy.prepare("SELECT id,email,password,revision FROM users").iterate()) {
        await tx.query("INSERT INTO users VALUES ($1,$2,$3,$4)", [row.id, row.email, row.password, row.revision]);
      }
      for (const row of legacy.prepare("SELECT token,owner,expires FROM sessions WHERE expires > ?").iterate(Date.now())) {
        await tx.query("INSERT INTO sessions VALUES ($1,$2,$3)", [row.token, row.owner, row.expires]);
      }
      for (const row of legacy.prepare("SELECT * FROM documents").iterate()) {
        await tx.query("INSERT INTO documents VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [row.owner, row.id, row.name, row.kind, row.pages, row.skipped, row.version, row.updatedAt, row.embeddingModel]);
      }
      for (const row of legacy.prepare("SELECT * FROM passages").iterate()) {
        await tx.query("INSERT INTO passages (owner,document_id,page,text,embedding) VALUES ($1,$2,$3,$4,$5::vector)",
          [row.owner, row.documentId, row.page, row.text, row.vector]);
      }
      await tx.query("INSERT INTO migrations VALUES ('legacy-sqlite')");
    } finally {
      legacy.close();
    }
  });
}

let ready: Promise<void> | undefined;
export function initializeStore() {
  return ready ??= (pool ? pool.query(schema).then(() => undefined) : db!.exec(schema)).then(migrateLegacy);
}

export async function closeStore() {
  if (pool) await pool.end();
  else await db!.close();
}

function result<T>(value: { rows: T[]; affectedRows?: number; rowCount?: number | null }): StoreResult<T> {
  return { rows: value.rows, affectedRows: value.affectedRows ?? value.rowCount ?? value.rows.length };
}

async function query<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<StoreResult<T>> {
  if (pool) return result(await pool.query(text, params) as QueryResult<T>);
  return result(await db!.query<T>(text, params));
}

async function transact<T>(run: (tx: Queryable) => Promise<T>): Promise<T> {
  if (!pool) {
    return db!.transaction(tx => run({
      async query<U extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) {
        return result(await tx.query<U>(text, params));
      },
    }));
  }
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    const value = await run({
      async query<U extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) {
        return result(await client.query(text, params) as QueryResult<U>);
      },
    });
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createUser(id: string, email: string, password: string) {
  await initializeStore();
  const inserted = await query("INSERT INTO users (id,email,password) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [id, email, password]);
  return inserted.affectedRows === 1;
}

export async function userByEmail(email: string) {
  await initializeStore();
  return (await query<User>("SELECT id,email,password FROM users WHERE email = $1", [email])).rows[0];
}

export async function createSession(token: string, owner: string, expires: number) {
  await initializeStore();
  await transact(async tx => {
    await tx.query("DELETE FROM sessions WHERE expires <= $1", [Date.now()]);
    await tx.query("INSERT INTO sessions VALUES ($1,$2,$3)", [token, owner, expires]);
  });
}

export async function userBySession(token: string) {
  await initializeStore();
  return (await query<Pick<User, "id" | "email">>(`SELECT users.id,users.email FROM sessions JOIN users
    ON users.id = sessions.owner WHERE token = $1 AND expires > $2`, [token, Date.now()])).rows[0];
}

export async function deleteSession(token: string) {
  await initializeStore();
  await query("DELETE FROM sessions WHERE token = $1", [token]);
}

async function readRevision(connection: Queryable, owner: string) {
  return (await connection.query<{ revision: number }>("SELECT revision FROM users WHERE id = $1", [owner])).rows[0]?.revision ?? -1;
}

export async function revision(owner: string) {
  await initializeStore();
  return readRevision({ query }, owner);
}

export async function workspaceSnapshot(owner: string, model: string) {
  await initializeStore();
  return transact(async tx => {
    const { rows: documents } = await tx.query<(WorkspaceDocument & { indexed: boolean })>(
      `SELECT ${metadata}, embedding_model = $2 AS indexed FROM documents WHERE owner = $1 ORDER BY updated_at DESC,id`, [owner, model]);
    return { documents, revision: await readRevision(tx, owner) };
  });
}

export async function findDocument(owner: string, id: string) {
  await initializeStore();
  return (await query<WorkspaceDocument>(`SELECT ${metadata} FROM documents WHERE owner = $1 AND id = $2`, [owner,id])).rows[0];
}

export async function saveDocument(owner: string, doc: WorkspaceDocument, indexed: IndexedPassage[], model: string, previousVersion?: number) {
  await initializeStore();
  return transact(async tx => {
    if (previousVersion !== undefined) {
      const { rows } = await tx.query<{ version: number }>("SELECT version FROM documents WHERE owner = $1 AND id = $2 FOR UPDATE", [owner,doc.id]);
      if (rows[0]?.version !== previousVersion) {
        throw new HttpError(409, "This document changed during indexing. Refresh and try again.");
      }
    }
    await tx.query(`INSERT INTO documents VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT(owner,id) DO UPDATE SET name=excluded.name,kind=excluded.kind,pages=excluded.pages,
      skipped=excluded.skipped,version=excluded.version,updated_at=excluded.updated_at,embedding_model=excluded.embedding_model`,
      [owner,doc.id,doc.name,doc.kind,doc.pages,doc.skipped,doc.version,doc.updatedAt,model]);
    await tx.query("DELETE FROM passages WHERE owner = $1 AND document_id = $2", [owner,doc.id]);
    await tx.query(`INSERT INTO passages (owner,document_id,page,text,embedding)
      SELECT $1,$2,page,text,embedding::vector
      FROM jsonb_to_recordset($3::jsonb) AS item(page integer, text text, embedding text)`,
      [owner,doc.id,JSON.stringify(indexed.map(p => ({ page: p.page, text: p.text, embedding: JSON.stringify(p.vector) })))]);
    return (await tx.query<{ revision: number }>("UPDATE users SET revision = revision + 1 WHERE id = $1 RETURNING revision", [owner])).rows[0].revision;
  });
}

export async function deleteDocument(owner: string, id: string) {
  await initializeStore();
  return transact(async tx => {
    const result = await tx.query("DELETE FROM documents WHERE owner = $1 AND id = $2", [owner,id]);
    if (!result.affectedRows) return undefined;
    return (await tx.query<{ revision: number }>("UPDATE users SET revision = revision + 1 WHERE id = $1 RETURNING revision", [owner])).rows[0].revision;
  });
}

const scope = `FROM passages p JOIN documents d ON p.owner = d.owner AND p.document_id = d.id
  WHERE p.owner = $1 AND d.embedding_model = $2 AND ($3::text IS NULL OR p.document_id = $3)`;

export async function countSearchPassages(owner: string, documentId: string | undefined, model: string) {
  await initializeStore();
  return Number((await query<{ total: number }>("SELECT count(*) AS total " + scope, [owner,model,documentId ?? null])).rows[0].total);
}

export async function loadPassages(owner: string, documentId: string | undefined, model: string, queryVector: number[]) {
  await initializeStore();
  return (await query<SearchPassage>(`SELECT p.id, p.document_id AS "documentId", p.page, p.text, d.name, d.kind, d.version,
    CASE WHEN vector_dims(p.embedding) = vector_dims($4::vector) THEN 1 - (p.embedding <=> $4::vector) ELSE 0 END AS similarity
    ${scope} ORDER BY p.id`, [owner,model,documentId ?? null,JSON.stringify(queryVector)])).rows;
}

export async function countOtherPassages(owner: string, documentId: string) {
  await initializeStore();
  return Number((await query<{ total: number }>("SELECT count(*) AS total FROM passages WHERE owner = $1 AND document_id <> $2", [owner,documentId])).rows[0].total);
}

export async function documentIndex(owner: string, id: string) {
  await initializeStore();
  return transact(async tx => {
    const { rows: [document] } = await tx.query<WorkspaceDocument & { model: string }>(
      `SELECT ${metadata}, embedding_model AS model FROM documents WHERE owner = $1 AND id = $2`, [owner, id]);
    if (!document) return undefined;
    const { rows: pages } = await tx.query<{ page: number; count: number; excerpt: string }>(`
      WITH grouped AS (
        SELECT page, count(*)::int AS count, min(id) AS first_id
        FROM passages WHERE owner = $1 AND document_id = $2 GROUP BY page
      )
      SELECT grouped.page, grouped.count, left(passages.text, 420) AS excerpt
      FROM grouped JOIN passages ON passages.id = grouped.first_id
      ORDER BY grouped.page`, [owner, id]);
    return { document, pages };
  });
}
