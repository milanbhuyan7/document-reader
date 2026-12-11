"use client";

import {
  ArrowDown, ArrowRight, ArrowUp, BookOpen, Check, ChevronDown, ChevronRight,
  CircleHelp, Database, FileText, FolderClosed, Layers3, LoaderCircle, LogOut, Menu,
  Plus, Quote, ScanLine, ShieldCheck, Sparkles, Trash2, UploadCloud, X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Workflow } from "./workflow";
import type { Stage } from "../shared/progress";
import type { WorkspaceDocument } from "../server/store";

type Citation = { source: string; quote: string; documentId: string; name: string; page: number; kind: string; version: number };
type Answer = { status: "answered" | "insufficient"; message?: string; claims: { text: string; citations: Citation[] }[]; revision: number; stages: Stage[] };
type DocumentIndex = {
  document: WorkspaceDocument & { model: string };
  pages: { page: number; count: number; excerpt: string }[];
};
type Exchange = { question: string; answer?: Answer };
type Workspace = { documents: (WorkspaceDocument & { indexed: boolean })[]; revision: number; aiReady: boolean; canIndex: boolean; configurationHint?: string };

class RequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  headers.set("Accept", "application/json");
  const base = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "";
  const response = await fetch(base + "/api" + path, {
    cache: "no-store", credentials: base ? "include" : "same-origin", ...options, headers,
  });
  if (response.status === 204) return undefined as T;
  const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json" && !type?.endsWith("+json")) {
    if (response.status === 401 || response.status === 403 || response.redirected) {
      throw new RequestError(0, "The preview requires access. Reopen it from your signed-in Codex chat, then retry.");
    }
    if (response.status === 413) {
      throw new RequestError(413, "The preview rejected this upload as too large. Try a smaller file.");
    }
    throw new RequestError(response.status, `The workspace returned an unexpected response (HTTP ${response.status}). Reload the page and try again.`);
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new RequestError(response.status, "The API response was incomplete. Reload the page and try again.");
  }
  if (!response.ok) {
    throw new RequestError(response.status, typeof data?.error === "string" ? data.error : "The request could not be completed.");
  }
  return data as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Something went wrong.";

function IndexContents({ data }: { data: DocumentIndex }) {
  const counts = new Map(data.pages.map(page => [page.page, page]));
  const skipped = Array.from({ length: data.document.pages }, (_, i) => i + 1).filter(page => !counts.has(page));
  return <>
    <p>{data.document.name} · Version {data.document.version}</p>
    <Workflow stages={[
      { kind: "input", label: "Document", detail: "The active file version for this index.", facts: [
        { label: "File type", value: data.document.kind.toUpperCase() },
        { label: "Pages", value: String(data.document.pages) },
      ] },
      { kind: "extract", label: "Extracted pages", detail: "Search uses pages with selectable text.", facts: [
        { label: "Pages indexed", value: `${data.pages.length} of ${data.document.pages}` },
        { label: "Skipped pages", value: skipped.join(", ") || "None" },
      ] },
      { kind: "index", label: "Search index", detail: "PostgreSQL stores the passages and their embeddings.", facts: [
        { label: "Embedding model", value: data.document.model },
        { label: "Passages", value: String(data.pages.reduce((sum, item) => sum + item.count, 0)) },
      ] },
    ]} />
    <h3 className="index-pages-title">Indexed pages</h3>
    {data.pages.map(item => <details className="workflow-passage" key={item.page}>
      <summary>Page {item.page} · {item.count} {item.count === 1 ? "passage" : "passages"}</summary>
      <p>Beginning of the first indexed passage</p><pre>{item.excerpt}</pre>
    </details>)}
  </>;
}

function Brand() {
  return <div className="brand"><span className="brand-mark"><ScanLine size={20} /></span><span>Viral<span className="brand-accent">Lens</span></span></div>;
}

function Auth({ signedIn }: { signedIn: (email: string) => void }) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const signup = mode === "signup";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const result = await api<{ email: string }>("/auth/" + mode, json({
        email: fields.get("email"), password: fields.get("password"),
      }));
      signedIn(result.email);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return <main className="auth-shell">
    <div className="auth-top"><Brand /></div>
    <div className="auth-grid">
      <section className="auth-intro">
        <div className="auth-visual" aria-hidden="true">
          <div className="visual-lines" />
          <div className="visual-document"><FileText size={29} /><i /><i /><i /><i /></div>
          <div className="visual-answer"><Quote size={16} /><i /><i /><span><Check size={11} /> Source verified</span></div>
        </div>
        <h1>Talk to your<br />documents<span>.</span></h1>
        <p>Find answers in your files and trace them back to the passage that supports them.</p>
      </section>
      <section className="auth-card">
        <div className="auth-icon"><ShieldCheck size={23} /></div>
        <h2>{signup ? "Create your workspace" : "Welcome back"}</h2>
        <p>{signup ? "Your library is scoped to your account. The configured AI provider receives selected excerpts to answer questions." : "Sign in to open your document library."}</p>
        <form onSubmit={submit}>
          <label>Email address<input aria-label="Email address" name="email" type="email" placeholder="you@example.com" required autoComplete="email" maxLength={254} /></label>
          <label>Password<input aria-label="Password" name="password" type="password" placeholder="At least 10 characters" required minLength={10} maxLength={128} autoComplete={signup ? "new-password" : "current-password"} /></label>
          {error && <p className="notice error" role="alert">{error}</p>}
          <button type="submit" className="primary auth-submit" disabled={pending}>
            {signup ? "Create account" : "Sign in"}{pending ? <LoaderCircle className="spin" size={18} /> : <ArrowRight size={18} />}
          </button>
        </form>
        <div className="auth-switch">{signup ? "Already have an account?" : "New to ViralLens?"}{" "}
          <button disabled={pending} onClick={() => { setMode(signup ? "login" : "signup"); setError(""); }}>{signup ? "Sign in" : "Create an account"}</button>
        </div>
      </section>
    </div>
  </main>;
}

const suggestions = ["Summarize the key points", "What dates or deadlines are mentioned?", "What requirements should I know about?"];

export default function Home() {
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [sessionError, setSessionError] = useState("");
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [selected, setSelected] = useState<string>();
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState("");
  const [activeStages, setActiveStages] = useState<Stage[]>([]);
  const [uploadReport, setUploadReport] = useState<{ name: string; stages: Stage[] }>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [indexView, setIndexView] = useState<{ id: string; data?: DocumentIndex; error?: string }>();
  const [source, setSource] = useState<Citation>();
  const [deleting, setDeleting] = useState<WorkspaceDocument>();
  const [mobileOpen, setMobileOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const revision = useRef(-1);
  const replacing = useRef<string | undefined>(undefined);
  const operation = useRef(false);
  const currentAccount = useRef<string | null | undefined>(undefined);
  currentAccount.current = email;

  const workspaceApi = useCallback(<T,>(path: string, options?: RequestInit) => {
    const headers = new Headers(options?.headers);
    if (email) headers.set("X-Workspace-Account", email);
    return api<T>(path, { ...options, headers });
  }, [email]);

  useEffect(() => {
    api<{ email: string }>("/auth/session").then(result => setEmail(result.email)).catch(error => {
      if (error instanceof RequestError && error.status === 401) setEmail(null);
      else setSessionError(errorMessage(error));
    });
  }, []);

  const clearChat = useCallback(() => { setExchanges([]); setSource(undefined); setIndexView(undefined); }, []);

  const refresh = useCallback(async () => {
    const result = await workspaceApi<Workspace>("/workspace");
    if (currentAccount.current !== email) return;
    if (result.revision < revision.current) return;
    if (result.revision !== revision.current) {
      clearChat();
      setUploadReport(undefined);
    }
    revision.current = result.revision;
    setWorkspace(result);
    setSelected(current => result.documents.some(doc => doc.id === current) ? current : undefined);
  }, [clearChat, email, workspaceApi]);

  useEffect(() => {
    if (!email) return;
    const reload = () => refresh().catch(error => {
      if (currentAccount.current !== email) return;
      if (error instanceof RequestError && error.status === 401) {
        revision.current = -1; clearChat(); setWorkspace(null); setSelected(undefined); setQuestion(""); setNotice(undefined); setUploadReport(undefined); setEmail(null);
      } else {
        setNotice({ text: errorMessage(error), error: true });
      }
    });
    void reload();
    const interval = window.setInterval(reload, 5000);
    window.addEventListener("focus", reload);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", reload); };
  }, [email, refresh, clearChat]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [exchanges]);

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setSource(undefined);
        setIndexView(undefined);
        setDeleting(undefined);
        setMobileOpen(false);
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);

  function choose(id?: string) {
    if (operation.current) return;
    setSelected(id);
    setQuestion("");
    setNotice(undefined);
    clearChat();
    setMobileOpen(false);
  }

  function uploadPicker(id?: string) {
    if (operation.current) return;
    replacing.current = id;
    fileInput.current?.click();
  }

  async function openIndex(id: string) {
    setIndexView({ id });
    try {
      const data = await workspaceApi<DocumentIndex>(`/documents/${id}/index`);
      setIndexView(current => current?.id === id ? { id, data } : current);
    } catch (error) {
      setIndexView(current => current?.id === id ? { id, error: errorMessage(error) } : current);
    }
  }

  function watchProgress(first: Stage) {
    const id = crypto.randomUUID();
    let watching = true;
    let fetching = false;
    setActiveStages([first]);
    const timer = window.setInterval(async () => {
      if (fetching) return;
      fetching = true;
      try {
        const { stages } = await workspaceApi<{ stages: Stage[] }>("/progress/" + id);
        if (watching && stages.length) setActiveStages([first, ...stages]);
      } catch {
        // The operation response reports failures independently of progress polling.
      } finally {
        fetching = false;
      }
    }, 300);
    return {
      headers: { "X-Operation-ID": id },
      stop() { watching = false; window.clearInterval(timer); setActiveStages([]); },
    };
  }

  async function upload(file?: File) {
    if (!file || operation.current) return;
    const target = replacing.current;
    operation.current = true;
    setBusy(target ? "Replacing document…" : "Reading and indexing…");
    setNotice(undefined);
    setUploadReport(undefined);
    const first = { label: "Send file", detail: `Send ${file.name} to your workspace for processing.` };
    const progress = watchProgress(first);
    try {
      const body = new FormData();
      body.set("file", file);
      const { document, revision: current, stages } = await workspaceApi<{ document: WorkspaceDocument; revision: number; stages: Stage[] }>(
        target ? "/documents/" + target : "/documents", { method: target ? "PUT" : "POST", body, headers: progress.headers },
      );
      clearChat();
      revision.current = Math.max(revision.current, current);
      setMobileOpen(false);
      await refresh();
      if (revision.current === current) setUploadReport({ name: document.name, stages: [first, ...stages] });
      const skipped = document.skipped ? ` ${document.skipped} page(s) without selectable text were skipped.` : "";
      setNotice({ text: (target ? "Current version replaced." : "Document added to your library.") + skipped, error: false });
    } catch (error) {
      setNotice({ text: errorMessage(error), error: true });
    } finally {
      progress.stop(); setBusy(""); operation.current = false;
    }
  }

  async function remove(document: WorkspaceDocument) {
    if (operation.current) return;
    operation.current = true;
    setDeleting(undefined);
    setBusy("Deleting document…");
    setNotice(undefined);
    try {
      const result = await workspaceApi<{ revision: number }>("/documents/" + document.id, { method: "DELETE" });
      clearChat();
      setUploadReport(undefined);
      revision.current = Math.max(revision.current, result.revision);
      await refresh();
      setNotice({ text: "Document and its indexed passages deleted. The conversation was cleared.", error: false });
    } catch (error) {
      setNotice({ text: errorMessage(error), error: true });
    } finally {
      setBusy(""); operation.current = false;
    }
  }

  async function ask(value: string) {
    const query = value.trim();
    if (!query || operation.current || !workspace?.aiReady || !workspace.documents.length) return;
    operation.current = true;
    const expectedRevision = revision.current;
    setBusy("Finding evidence…");
    setNotice(undefined);
    setQuestion("");
    const history = exchanges.filter(exchange => exchange.answer).slice(-3).map(exchange => ({
      question: exchange.question,
      answer: exchange.answer?.claims.map(claim => claim.text).join("\n").slice(0, 1800) || "",
    }));
    setExchanges(previous => [...previous, { question: query }]);
    const progress = watchProgress({ label: "Send question", detail: "Use the current document library and chat scope." });
    try {
      const request = json({ question: query, documentId: selected, expectedRevision, history });
      const headers = new Headers(request.headers);
      headers.set("X-Operation-ID", progress.headers["X-Operation-ID"]);
      const answer = await workspaceApi<Answer>("/chat", { ...request, headers });
      if (answer.revision === revision.current) {
        setExchanges(previous => [...previous.slice(0, -1), { question: query, answer }]);
      }
    } catch (error) {
      if (expectedRevision === revision.current) {
        setExchanges(previous => previous.slice(0, -1));
        setQuestion(query);
      }
      setNotice({ text: errorMessage(error), error: true });
      if (error instanceof RequestError && error.status === 409) await refresh().catch(() => {});
    } finally {
      progress.stop(); operation.current = false; setBusy(""); composer.current?.focus();
    }
  }

  async function logout() {
    if (operation.current) return;
    operation.current = true;
    try {
      await api("/auth/logout", { method: "POST" });
      revision.current = -1;
      setWorkspace(null); setEmail(null); setSelected(undefined); setQuestion(""); setNotice(undefined); setUploadReport(undefined); clearChat();
    } catch (error) {
      setNotice({ text: errorMessage(error), error: true });
    } finally {
      operation.current = false;
    }
  }

  if (sessionError) return <main className="loading">
    <section className="session-error">
      <Brand />
      <p role="alert">{sessionError}</p>
      <button className="secondary" onClick={() => window.location.reload()}>Reload workspace</button>
    </section>
  </main>;
  if (email === undefined) return <main className="loading"><Brand /><LoaderCircle size={18} className="spin" aria-label="Loading workspace" /></main>;
  if (!email) return <Auth signedIn={setEmail} />;

  const files = workspace?.documents ?? [];
  const document = files.find(item => item.id === selected);
  const canAsk = Boolean(workspace?.aiReady && files.some(file => file.indexed && (!selected || file.id === selected)));
  return <div className="workspace">
    <input ref={fileInput} type="file" accept=".pdf,.txt,.md,.csv" hidden onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ""; void upload(file);
    }} />
    {mobileOpen && <button className="mobile-overlay" aria-label="Close library" onClick={() => setMobileOpen(false)} />}
    <aside aria-label="Document library" className={`sidebar ${mobileOpen ? "mobile-open" : ""}`}>
      <div className="sidebar-brand"><Brand /><button className="icon-button mobile-only" aria-label="Close library" onClick={() => setMobileOpen(false)}><X size={19} /></button></div>
      <div className="library">
        <div className="library-label"><span>LIBRARY</span><span>{files.length}</span></div>
        <button className="primary upload" onClick={() => uploadPicker()} disabled={Boolean(busy) || !workspace?.canIndex}><Plus size={18} /> Upload document</button>
        <button className={`scope ${!selected ? "active" : ""}`} onClick={() => choose()} disabled={Boolean(busy)}><Layers3 size={17} /> All documents {!selected && <ChevronRight size={15} className="scope-arrow" />}</button>
        {files.length > 0 && <div className="files">
          {files.map(file => <button key={file.id} title={file.name} className={`file ${file.id === selected ? "active" : ""}`} onClick={() => choose(file.id)} disabled={Boolean(busy)}>
            <span className="file-icon"><FileText size={16} /></span>
            <span className="file-copy"><strong>{file.name}</strong><small>{file.kind.toUpperCase()}{file.kind === "pdf" ? ` · ${file.pages} pages` : ""} · v{file.version}{!file.indexed ? " · Reindex needed" : ""}</small></span>
          </button>)}
        </div>}
      </div>
      <div className="sidebar-footer">
        <div className="private"><ShieldCheck size={16} /> Private workspace</div>
        <div className="account">
          <span className="avatar">{email[0].toUpperCase()}</span>
          <span title={email} className="account-name">{email}</span>
          <button className="icon-button" aria-label="Sign out" title="Sign out" onClick={() => void logout()} disabled={Boolean(busy)}><LogOut size={17} /></button>
        </div>
      </div>
    </aside>

    <main className="main">
      <header className="topbar">
        <div className="breadcrumbs">
          <button className="icon-button mobile-only" aria-label="Open library" onClick={() => setMobileOpen(true)}><Menu size={20} /></button>
          <FolderClosed size={17} className="breadcrumb-icon" /><span className="breadcrumb-label">Workspace</span><ChevronRight size={14} /><strong>{document?.name || "All documents"}</strong>
        </div>
        {document ? <div className="document-actions">
          <button className="secondary" aria-label="View document index" onClick={() => void openIndex(document.id)}><Database size={15} /><span>Index</span></button>
          <button className="secondary" disabled={Boolean(busy) || !workspace?.canIndex} onClick={() => uploadPicker(document.id)}><UploadCloud size={15} /><span>Replace</span></button>
          <button className="icon-button danger" title="Delete document" aria-label="Delete document" disabled={Boolean(busy)} onClick={() => setDeleting(document)}><Trash2 size={17} /></button>
        </div> : <div className="status-pill"><span />{files.length ? files.length + (files.length === 1 ? " document" : " documents") : "Private library"}</div>}
      </header>
      <section className="chat" aria-label="Document chat">
        <div className={`chat-scroll ${exchanges.length ? "with-transcript" : ""}`}>
          {exchanges.length === 0 ? <div className="welcome">
            <div className="hero-icon"><Sparkles size={29} strokeWidth={1.6} /></div>
            <h1>Chat with your documents<span>.</span></h1>
            <p>{files.length ? "Ask a question and check the cited passages behind the answer." : "Upload a document, ask a question, and see the passages behind each answer."}</p>
            {files.length ? <div className="suggestions">
              {suggestions.map(item => <button key={item} disabled={!canAsk || Boolean(busy)} onClick={() => void ask(item)}><BookOpen size={17} /><span>{item}</span><ArrowRight size={16} /></button>)}
            </div> : <button className="empty-upload" disabled={Boolean(busy) || !workspace?.canIndex} onClick={() => uploadPicker()}>
              <span className="empty-upload-icon"><UploadCloud size={21} /></span>
              <span><strong>Upload your first document</strong><small>PDF, TXT, Markdown, CSV · up to 20 MB</small></span>
              <ArrowRight size={17} className="upload-arrow" />
            </button>}
          </div> : <div className="transcript" aria-live="polite">
            {exchanges.map(({ question: asked, answer }, index) => <div className="exchange" key={index}>
              <div className="user-message">{asked}</div>
              <div className="assistant-message">
                <span className="reply-icon"><Sparkles size={16} /></span>
                <div className="reply">
                  <strong className="reply-name">ViralLens</strong>
                  {answer?.status === "answered" && answer.message && <p className="source-meta">{answer.message}</p>}
                  {answer?.status === "answered" ? answer.claims.map((claim, i) => <div className="claim" key={i}>
                    <p>{claim.text}</p>
                    <div className="citations">{claim.citations.map((citation, citeIndex) => <button key={citeIndex} onClick={() => setSource(citation)}><Quote size={13} /><span>{citation.name}{citation.kind === "pdf" ? ` · p. ${citation.page}` : ""}</span><ChevronDown size={13} /></button>)}</div>
                  </div>) : answer ? <p>{answer.message}</p> : <Workflow stages={activeStages} running />}
                  {answer && <details className="process-details" open={index === exchanges.length - 1}>
                    <summary>{answer.status === "answered" ? "How this answer was made" : "Why no answer was shown"}</summary>
                    <Workflow stages={answer.stages} />
                  </details>}
                </div>
              </div>
            </div>)}
            <div ref={bottom} />
          </div>}
        </div>
        <div className="composer-wrap">
          <div className="composer-inner">
            {workspace && !workspace.aiReady && <div className="notice" role="status"><CircleHelp size={16} /> {workspace.configurationHint ?? "Set the answer provider API key on the server."}{workspace.canIndex && " Uploads use local embeddings."}</div>}
            {document && !document.indexed && <div className="notice" role="status"><CircleHelp size={16} /> Replace this file to index it with the current embedding model.</div>}
            {document?.skipped ? <div className="notice" role="status"><CircleHelp size={16} /> {document.skipped} page(s) without selectable text were skipped.</div> : null}
            {notice && <div className={`notice ${notice.error ? "error" : "success"}`} role={notice.error ? "alert" : "status"}>
              {notice.error ? <CircleHelp size={17} /> : <Check size={17} />}<span>{notice.text}</span><button className="icon-button" aria-label="Dismiss message" onClick={() => setNotice(undefined)}><X size={15} /></button>
            </div>}
            {busy && busy !== "Finding evidence…" && (activeStages.length
              ? <section className="process-details upload-process" aria-label="Upload progress">
                <strong>{busy}</strong><Workflow stages={activeStages} running />
              </section>
              : <div className="notice" role="status"><LoaderCircle size={16} className="spin" />{busy}</div>)}
            {!busy && uploadReport && <details className="process-details upload-process">
              <summary>How {uploadReport.name} was indexed</summary>
              <Workflow stages={uploadReport.stages} />
            </details>}
            <form className="composer" onSubmit={event => { event.preventDefault(); void ask(question); }}>
              <textarea ref={composer} aria-label="Ask a question" placeholder="Ask a question about your documents…" rows={1} maxLength={1200} disabled={!canAsk} value={question} onChange={event => setQuestion(event.target.value)} onKeyDown={event => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void ask(question); }
              }} />
              <button type="submit" className="primary send" aria-label="Send question" disabled={!canAsk || !question.trim() || Boolean(busy)}><ArrowUp size={20} /></button>
            </form>
            <p className="composer-note"><ShieldCheck size={13} /> Check cited passages before relying on an answer.</p>
          </div>
        </div>
      </section>
    </main>

    {indexView && <div className="dialog-overlay" onClick={() => setIndexView(undefined)}>
      <section role="dialog" aria-modal="true" aria-label="Document index" className="dialog index-dialog" onClick={event => event.stopPropagation()}>
        <div className="dialog-top"><span className="reply-icon"><Database size={18} /></span><button autoFocus className="icon-button" aria-label="Close index" onClick={() => setIndexView(undefined)}><X size={20} /></button></div>
        <h2>Document index</h2>
        {indexView.error ? <p role="alert">{indexView.error}</p> : indexView.data
          ? <IndexContents data={indexView.data} /> : <p role="status">Loading indexed pages…</p>}
      </section>
    </div>}
    {source && <div className="dialog-overlay" onClick={() => setSource(undefined)}>
      <section role="dialog" aria-modal="true" aria-label="Source excerpt" className="dialog" onClick={event => event.stopPropagation()}>
        <div className="dialog-top"><span className="reply-icon"><Quote size={18} /></span><button autoFocus className="icon-button" aria-label="Close source" onClick={() => setSource(undefined)}><X size={20} /></button></div>
        <h2>Source excerpt</h2>
        <p className="source-meta">{source.name} · Version {source.version}{source.kind === "pdf" ? ` · Page ${source.page}` : ""}</p>
        <blockquote>{source.quote}</blockquote>
        <button className="secondary" onClick={() => choose(source.documentId)}><ArrowDown size={15} /> Focus this document</button>
      </section>
    </div>}
    {deleting && <div className="dialog-overlay" onClick={() => setDeleting(undefined)}>
      <section role="alertdialog" aria-modal="true" aria-labelledby="delete-title" className="dialog" onClick={event => event.stopPropagation()}>
        <div className="dialog-top"><span className="delete-icon"><Trash2 size={19} /></span></div>
        <h2 id="delete-title">Delete this document?</h2>
        <p>“{deleting.name}” and its indexed passages will be removed from your workspace.</p>
        <div className="dialog-actions"><button autoFocus className="secondary" onClick={() => setDeleting(undefined)}>Cancel</button><button className="delete-button" onClick={() => void remove(deleting)}>Delete document</button></div>
      </section>
    </div>}
  </div>;
}
