/**
 * Public surface of the secure-worker processor layer: the {@link Processor}
 * contract, the {@link ProcessorRegistry}, the concrete compression and OCR
 * processors, and a factory that wires a ready-to-use registry.
 *
 * Every module here is node-free (native dependencies are injected), so this
 * barrel is safe to import from the eager worker entry point without pulling a
 * binary probe or a Node built-in into the bundle.
 */

import type { CompressionDeps } from "../compression/engine";
import type { PdfSecurityDeps } from "../pdf-security/engine";
import type { PdfStructureDeps } from "../pdf-structure/engine";
import type { PdfArchiveDeps } from "../pdf-archive/engine";
import type { HtmlRenderDeps } from "../html-render/engine";
import type { EpubRenderDeps } from "../epub/engine";
import type { OfficeConversionDeps } from "../office-conversion/engine";
import type { PdfOfficeExportDeps } from "../pdf-office-export/engine";
import type { TableExtractDeps } from "../table-extract/engine";
import type { PdfToSvgDeps } from "../pdf-to-svg/engine";
import type { SvgToPdfDeps } from "../svg-to-pdf/engine";
import type { SignatureRequestDeps } from "../request-signatures/engine";
import type { SummarizeDeps } from "../summarize/engine";
import type { TranslateDeps } from "../translate/engine";
import type { AiExtractDeps } from "../ai-extract/engine";
import type { ChatWithPdfDeps } from "../chat-with-pdf/engine";
import { ProcessorRegistry } from "./registry";
import { createCompressionProcessor } from "./compression";
import { createOcrProcessor, type OcrProcessorDeps } from "./ocr";
import { createPdfSecurityProcessor } from "./pdf-security";
import { createPdfStructureProcessor } from "./pdf-structure";
import { createPdfArchiveProcessor } from "./pdf-archive";
import { createHtmlRenderProcessor } from "./html-render";
import { createEpubRenderProcessor } from "./epub";
import { createOfficeConversionProcessor } from "./office-conversion";
import { createPdfOfficeExportProcessor } from "./pdf-office-export";
import { createTableExtractProcessor } from "./table-extract";
import { createPdfToSvgProcessor } from "./pdf-to-svg";
import { createSvgToPdfProcessor } from "./svg-to-pdf";
import { createRequestSignaturesProcessor } from "./request-signatures";
import { createSummarizeProcessor } from "./summarize";
import { createTranslateProcessor } from "./translate";
import { createAiExtractProcessor } from "./ai-extract";
import { createChatWithPdfProcessor } from "./chat-with-pdf";

export * from "./types";
export * from "./registry";
export * from "./compression";
export * from "./ocr";
export * from "./pdf-security";
export * from "./pdf-structure";
export * from "./pdf-archive";
export * from "./html-render";
export * from "./epub";
export * from "./office-conversion";
export * from "./pdf-office-export";
export * from "./table-extract";
export * from "./pdf-to-svg";
export * from "./svg-to-pdf";
export * from "./request-signatures";
export * from "./summarize";
export * from "./translate";
export * from "./ai-extract";
export * from "./chat-with-pdf";

/** Dependencies for the standard secure-worker processor set. */
export interface SecureWorkerProcessorDeps {
  /** Compression engine dependencies (native availability + runner). */
  compression?: CompressionDeps;
  /** OCR dependencies (engine availability + runner); none ships by default. */
  ocr?: OcrProcessorDeps;
  /** PDF security (protect/unlock) dependencies — qpdf runner + limits. */
  pdfSecurity?: PdfSecurityDeps;
  /** PDF structure (repair/linearize) dependencies — qpdf runner + limits. */
  pdfStructure?: PdfStructureDeps;
  /** PDF archive/PDF-A dependencies — Ghostscript runner + limits. */
  pdfArchive?: PdfArchiveDeps;
  /** HTML/Webpage rendering dependencies — Chromium runner + limits. */
  htmlRender?: HtmlRenderDeps;
  /** EPUB to PDF dependencies — the HTML renderer's Chromium + this engine's limits. */
  epubRender?: EpubRenderDeps;
  /** Office document conversion dependencies — LibreOffice runner + limits. */
  officeConversion?: OfficeConversionDeps;
  /** PDF to Office export dependencies — pdfjs text extraction + OpenXML packaging. */
  pdfOfficeExport?: PdfOfficeExportDeps;
  /** Table extraction dependencies — pdfjs positioned-text layout + CSV/XLSX packaging. */
  tableExtract?: TableExtractDeps;
  /** PDF to SVG dependencies: mutool, and the engine that cleans its pages. */
  pdfToSvg?: PdfToSvgDeps;
  /** SVG to PDF dependencies: Chromium, and the join of its pages. */
  svgToPdf?: SvgToPdfDeps;
  /** Request-signatures dependencies — pdf-lib field preparer + package packaging. */
  requestSignatures?: SignatureRequestDeps;
  /** Summarize dependencies — pdfjs selectable-text extractor + AI provider. */
  summarize?: SummarizeDeps;
  /** Translate dependencies — pdfjs selectable-text extractor + AI provider. */
  translate?: TranslateDeps;
  /** AI Data Extraction dependencies — pdfjs selectable-text extractor + AI provider. */
  aiExtract?: AiExtractDeps;
  /** Chat with PDF dependencies — pdfjs selectable-text extractor + AI provider. */
  chatWithPdf?: ChatWithPdfDeps;
}

/**
 * Build a registry with the standard processors wired. Compression and PDF
 * security are registered only when their dependencies are supplied (the
 * executor/adapter pass a live PATH probe; with no qpdf wired, the PDF-security
 * processor is still honestly not-ready and fails as `not_implemented`). OCR is
 * always registered so its honest `not_implemented` capability is discoverable,
 * and it flips on the moment a runner is provided.
 */
export function createProcessorRegistry(
  deps: SecureWorkerProcessorDeps = {},
): ProcessorRegistry {
  const registry = new ProcessorRegistry();
  if (deps.compression) {
    registry.register(createCompressionProcessor(deps.compression));
  }
  // One OCR processor, served for `ocr-pdf` AND handed to PDF to Word for
  // its "Recognise text in scans (OCR)" option, so both run the same check.
  const ocr = createOcrProcessor(deps.ocr ?? {});
  registry.register(ocr);
  // Protect and Unlock's qpdf, handed also to the conversions that open
  // a locked PDF with a typed password (`./open-password`).
  const security = deps.pdfSecurity;
  if (deps.pdfSecurity) {
    registry.register(createPdfSecurityProcessor(deps.pdfSecurity));
  }
  if (deps.pdfStructure) {
    registry.register(createPdfStructureProcessor(deps.pdfStructure));
  }
  if (deps.pdfArchive) {
    registry.register(createPdfArchiveProcessor(deps.pdfArchive));
  }
  if (deps.htmlRender) {
    registry.register(createHtmlRenderProcessor(deps.htmlRender));
  }
  if (deps.epubRender) {
    registry.register(createEpubRenderProcessor(deps.epubRender));
  }
  if (deps.officeConversion) {
    registry.register(createOfficeConversionProcessor(deps.officeConversion));
  }
  if (deps.pdfOfficeExport) {
    registry.register(
      createPdfOfficeExportProcessor(deps.pdfOfficeExport, { ocr, security }),
    );
  }
  if (deps.tableExtract) {
    registry.register(
      createTableExtractProcessor(deps.tableExtract, { ocr, security }),
    );
  }
  if (deps.pdfToSvg) {
    registry.register(createPdfToSvgProcessor(deps.pdfToSvg, { security }));
  }
  if (deps.svgToPdf) {
    registry.register(createSvgToPdfProcessor(deps.svgToPdf));
  }
  if (deps.requestSignatures) {
    registry.register(createRequestSignaturesProcessor(deps.requestSignatures));
  }
  if (deps.summarize) {
    registry.register(createSummarizeProcessor(deps.summarize));
  }
  if (deps.translate) {
    // The same OCR instance again, for a scan whose translate job asks for
    // OCR first (audit translate-pdf#3).
    registry.register(createTranslateProcessor(deps.translate, { ocr }));
  }
  if (deps.aiExtract) {
    registry.register(createAiExtractProcessor(deps.aiExtract));
  }
  if (deps.chatWithPdf) {
    registry.register(createChatWithPdfProcessor(deps.chatWithPdf));
  }
  return registry;
}
