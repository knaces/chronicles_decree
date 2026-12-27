// The text of a document the user picked, read in the browser: PDF, Word
// (docx), Markdown and plain text. Only its text goes to the model, as quoted
// source material. A PDF page without text, a scan, is also cut out into small
// PDFs for a model that can read the file itself.

export interface DocumentText {
  text: string;
  /** PDF only: how many pages there are, and how many hold no text. */
  pages?: number;
  emptyPages?: number;
  /** PDF only: the pages without text, as PDFs of a few pages each. */
  scans?: ScannedPages[];
}

export interface ScannedPages {
  /** Page numbers, from 1. */
  pages: number[];
  /** The PDF of these pages, in base64. */
  data: string;
}

/** Pages sent together, and the most base64 characters of one such PDF. */
const SCAN_PAGES = 10;
const SCAN_CHARS = 20_000_000;

/** A document that cannot be read; the message is for the user. */
export class DocumentError extends Error {}

export const DOCUMENT_TYPES = '.pdf,.docx,.txt,.md,.markdown';

/** Below this many characters a page, on average, a PDF has no real text. */
const SCANNED_PAGE_CHARS = 25;

export async function readDocument(file: File): Promise<DocumentText> {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  let result: DocumentText;
  if (extension === 'pdf') result = await readPdf(file);
  else if (extension === 'docx') result = { text: await readDocx(file) };
  else if (['txt', 'md', 'markdown'].includes(extension)) result = { text: await readPlain(file) };
  else if (extension === 'doc') {
    throw new DocumentError('The old Word format (.doc) cannot be read. Save it as .docx or PDF first.');
  } else {
    throw new DocumentError('This kind of file cannot be read. Use PDF, docx, txt or md.');
  }
  result.text = tidy(result.text);
  if (!result.text && !result.scans?.length) throw new DocumentError('This document has no text.');
  return result;
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function readPlain(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    // An older text file from Windows.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

async function readDocx(file: File): Promise<string> {
  const { unzipSync, strFromU8 } = await import('fflate');
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter: (entry) => entry.name === 'word/document.xml',
    });
  } catch {
    throw new DocumentError('This docx file is damaged or protected with a password.');
  }
  const xml = parts['word/document.xml'];
  if (!xml) throw new DocumentError('This file is not a Word document.');
  const tree = new DOMParser().parseFromString(strFromU8(xml), 'application/xml');
  const paragraphs = Array.from(tree.getElementsByTagNameNS(WORD, 'p'), (paragraph) => {
    let text = '';
    for (const node of Array.from(paragraph.getElementsByTagNameNS(WORD, '*'))) {
      if (node.localName === 't') text += node.textContent ?? '';
      else if (node.localName === 'tab') text += '\t';
      else if (node.localName === 'br') text += '\n';
    }
    return text.trim();
  });
  return paragraphs.filter(Boolean).join('\n\n');
}

async function readPdf(file: File): Promise<DocumentText> {
  // The legacy build runs on browsers without the newest language features.
  const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    const empty: number[] = [];
    let characters = 0;
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) {
        if (!('str' in item)) continue;
        text += item.str;
        if (item.hasEOL) text += '\n';
      }
      const length = text.replace(/\s/g, '').length;
      if (length === 0) empty.push(number);
      characters += length;
      pages.push(text.trim());
      page.cleanup();
    }
    // Almost no text on any page: a scan, perhaps with page numbers on it.
    const scanned = characters < doc.numPages * SCANNED_PAGE_CHARS;
    const numbers = scanned ? pages.map((_, index) => index + 1) : empty;
    const scans: ScannedPages[] = [];
    const cut = async (group: number[]): Promise<void> => {
      const bytes = await doc.extractPages([
        { document: null, includePages: group.map((number) => number - 1) },
      ]);
      const data = base64(bytes);
      if (data.length > SCAN_CHARS && group.length > 1) {
        const half = Math.ceil(group.length / 2);
        await cut(group.slice(0, half));
        await cut(group.slice(half));
      } else if (data.length <= SCAN_CHARS) {
        scans.push({ pages: group, data });
      }
    };
    for (let from = 0; from < numbers.length; from += SCAN_PAGES) {
      await cut(numbers.slice(from, from + SCAN_PAGES));
    }
    return {
      text: scanned ? '' : pages.filter(Boolean).join('\n\n'),
      pages: doc.numPages,
      emptyPages: numbers.length,
      scans,
    };
  } catch (err) {
    if (err instanceof DocumentError) throw err;
    if (err instanceof Error && err.name === 'PasswordException') {
      throw new DocumentError('This PDF is protected with a password. Save a copy without it first.');
    }
    throw new DocumentError('This PDF cannot be read. It may be damaged.');
  } finally {
    await task.destroy();
  }
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let from = 0; from < bytes.length; from += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(from, from + 0x8000));
  }
  return btoa(binary);
}
