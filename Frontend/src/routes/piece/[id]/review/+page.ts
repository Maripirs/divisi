// Same reasoning as `piece/[id]/+page.ts`: this page renders
// `EngineScoreView` (notation-engine, on a canvas) and `PdfView` (pdf.js),
// both browser-only, so it stays client-rendered. `+page.server.ts`'s
// `load` still runs (server load isn't disabled by this) and supplies
// `data` here unchanged.
export const ssr = false;
