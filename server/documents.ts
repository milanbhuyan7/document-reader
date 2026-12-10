import { extname } from "node:path";
import { PDFParse } from "pdf-parse";
import type { Passage, WorkspaceDocument } from "./store";
import { HttpError } from "./errors";

const maxPassages = 1000;
const passageLength = 1900;

function splitPage(text: string, page: number): Passage[] {
  const result: Passage[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + passageLength, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf("\n", end - 1);
      const boundary = newline > start + 1100 ? newline : text.lastIndexOf(" ", end - 1);
      if (boundary > start + 1100) end = boundary;
    }
    const passage = text.slice(start, end).trim();
    if (passage) result.push({ page, text: passage });
    if (end === text.length) break;
    const overlap = text.lastIndexOf("\n", end - 180);
    start = overlap > end - 390 ? overlap + 1 : end - 180;
  }
  return result;
}

export async function extract(file: { originalname: string; buffer: Buffer }) {
  const name = file.originalname.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const kind = extname(name).toLowerCase().slice(1) as WorkspaceDocument["kind"];
  if (name.length > 180 || !["pdf", "txt", "md", "csv"].includes(kind)) {
    throw new HttpError(400, "Choose a PDF, TXT, Markdown, or CSV file with a name under 181 characters.");
  }

  let pages: { page: number; text: string }[];
  if (kind === "pdf") {
    if (!file.buffer.subarray(0, 1024).includes(Buffer.from("%PDF-"))) throw new HttpError(422, "This file is not a readable PDF.");
    const parser = new PDFParse({ data: new Uint8Array(file.buffer), isEvalSupported: false, stopAtErrors: true });
    try {
      const info = await parser.getInfo();
      if (info.total > 250) throw new HttpError(413, "PDFs can have up to 250 pages.");
      const result = await parser.getText({ lineEnforce: true, cellSeparator: " | ", pageJoiner: "" });
      pages = result.pages.map(item => ({ page: item.num, text: item.text }));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(422, "Could not read this PDF. Check whether it is encrypted or damaged.");
    } finally {
      await parser.destroy();
    }
  } else {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(file.buffer);
    } catch {
      throw new HttpError(422, "Export this file as UTF-8 and upload it again.");
    }
    if (text.includes("\0")) throw new HttpError(422, "This file contains binary data.");
    pages = [{ page: 1, text }];
  }

  let skipped = 0;
  let characters = 0;
  const passages: Passage[] = [];
  for (const page of pages) {
    const text = page.text.normalize("NFC").replace(/\r\n?/g, "\n").trim();
    if (!/[\p{L}\p{N}]/u.test(text)) {
      skipped++;
      continue;
    }
    characters += text.length;
    if (characters > 1_500_000) throw new HttpError(413, "This document contains too much text. Split it into smaller files.");
    for (const passage of splitPage(text, page.page)) passages.push(passage);
  }
  if (!passages.length) throw new HttpError(422, "No selectable text found. Run OCR on scanned pages before uploading.");
  if (passages.length > maxPassages) throw new HttpError(413, "This document is too large to index. Split it into smaller files.");
  return { name, kind, pages: pages.length, skipped, passages };
}
