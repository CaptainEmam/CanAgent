/** pdfjs-dist legacy builds (ESM 5.x + CJS 3.x fallback) — the surface the pdf plugin uses. */
declare module "pdfjs-dist/legacy/build/pdf.mjs" {
  export function getDocument(src: unknown): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<{ getTextContent(): Promise<{ items: Array<{ str?: string; hasEOL?: boolean }> }>; cleanup?(): void }>;
      destroy(): Promise<void>;
    }>;
  };
}
declare module "pdfjs-dist/legacy/build/pdf.js" {
  export function getDocument(src: unknown): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<{ getTextContent(): Promise<{ items: Array<{ str?: string; hasEOL?: boolean }> }>; cleanup?(): void }>;
      destroy(): Promise<void>;
    }>;
  };
}
