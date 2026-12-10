import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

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
export type SearchPassage = IndexedPassage & {
  id: number; documentId: string; name: string; kind: WorkspaceDocument["kind"]; version: number;
};

const directory = process.env.DATA_DIR || "data";
mkdirSync(directory, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(directory, "workspace.sqlite"));
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA secure_delete = ON;
  PRAGMA journal_mode = DELETE;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS documents (
    owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
    name TEXT NOT NULL, kind TEXT NOT NULL, pages INTEGER NOT NULL, skipped INTEGER NOT NULL,
    version INTEGER NOT NULL, updatedAt TEXT NOT NULL, embeddingModel TEXT NOT NULL,
    PRIMARY KEY(owner, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS passages (
    id INTEGER PRIMARY KEY, owner TEXT NOT NULL, documentId TEXT NOT NULL,
    page INTEGER NOT NULL, text TEXT NOT NULL, vector TEXT NOT NULL,
    FOREIGN KEY(owner, documentId) REFERENCES documents(owner, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS passages_owner_document ON passages(owner, documentId);
`);

export function transaction<T>(operation: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createUser(id: string, email: string, password: string) {
  return db.prepare("INSERT OR IGNORE INTO users (id,email,password) VALUES (?,?,?)")
    .run(id, email, password).changes === 1;
}

export function userByEmail(email: string) {
  return db.prepare("SELECT id, email, password FROM users WHERE email = ?").get(email) as { id: string; email: string; password: string } | undefined;
}

export function createSession(token: string, owner: string, expires: number) {
  db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
  db.prepare("INSERT INTO sessions VALUES (?,?,?)").run(token, owner, expires);
}

export function userBySession(token: string) {
  return db.prepare(`SELECT users.id, users.email FROM sessions JOIN users
    ON users.id = sessions.owner WHERE token = ? AND expires > ?`).get(token, Date.now()) as { id: string; email: string } | undefined;
}

export function deleteSession(token: string) {
  db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
}

export function revision(owner: string) {
  return Number(db.prepare("SELECT revision FROM users WHERE id = ?").get(owner)?.revision ?? -1);
}

const metadata = "id, name, kind, pages, skipped, version, updatedAt";

export function listDocuments(owner: string) {
  return db.prepare(`SELECT ${metadata} FROM documents WHERE owner = ? ORDER BY updatedAt DESC, id`)
    .all(owner) as unknown as WorkspaceDocument[];
}

export function findDocument(owner: string, id: string) {
  return db.prepare(`SELECT ${metadata} FROM documents WHERE owner = ? AND id = ?`)
    .get(owner, id) as WorkspaceDocument | undefined;
}

export function saveDocument(owner: string, document: WorkspaceDocument, indexed: IndexedPassage[], model: string) {
  db.prepare(`INSERT INTO documents (owner, ${metadata}, embeddingModel) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(owner,id) DO UPDATE SET name=excluded.name, kind=excluded.kind,
    pages=excluded.pages, skipped=excluded.skipped, version=excluded.version,
    updatedAt=excluded.updatedAt, embeddingModel=excluded.embeddingModel`)
    .run(owner, document.id, document.name, document.kind, document.pages, document.skipped,
      document.version, document.updatedAt, model);
  db.prepare("DELETE FROM passages WHERE owner = ? AND documentId = ?").run(owner, document.id);
  const insert = db.prepare("INSERT INTO passages (owner,documentId,page,text,vector) VALUES (?,?,?,?,?)");
  for (const passage of indexed) {
    insert.run(owner, document.id, passage.page, passage.text, JSON.stringify(passage.vector));
  }
  db.prepare("UPDATE users SET revision = revision + 1 WHERE id = ?").run(owner);
}

export function deleteDocument(owner: string, id: string) {
  return transaction(() => {
    const deleted = db.prepare("DELETE FROM documents WHERE owner = ? AND id = ?").run(owner, id).changes;
    if (deleted) db.prepare("UPDATE users SET revision = revision + 1 WHERE id = ?").run(owner);
    return deleted > 0;
  });
}

export function loadPassages(owner: string, documentId: string | undefined, model: string): SearchPassage[] {
  const rows = db.prepare(`SELECT p.id, p.documentId, p.page, p.text, p.vector, d.name, d.kind, d.version
    FROM passages p JOIN documents d ON p.owner = d.owner AND p.documentId = d.id
    WHERE p.owner = ? AND d.embeddingModel = ? AND (? IS NULL OR p.documentId = ?)`)
    .all(owner, model, documentId ?? null, documentId ?? null) as unknown as
    (Omit<SearchPassage, "vector"> & { vector: string })[];
  return rows.map(row => ({ ...row, vector: JSON.parse(row.vector) as number[] }));
}

export function countOtherPassages(owner: string, documentId: string) {
  return Number(db.prepare("SELECT count(*) AS total FROM passages WHERE owner = ? AND documentId <> ?")
    .get(owner, documentId)?.total ?? 0);
}
