"use client";

import dynamic from "next/dynamic";
import type { RunnerKind } from "@/lib/pdf/registry";

/*
 * ONE CHUNK PER RUNNER. These were 27 static imports, and App Router puts
 * every client module a route reaches into that route's one client entry: on
 * main f2b3db8b every tool page loaded a 539 KB route chunk holding all 27
 * runners and all 13 worker panels. As `next/dynamic` loaders each runner is
 * its own chunk, and the page that mounts it preloads it from the server
 * render — SSR stays on (the default), so the server HTML, including the
 * dropzone a pre-hydration pick lands in, is unchanged.
 *
 * The property — a page's first load carries its own runner and no other
 * tool's — is measured on the build by src/deploy/own-panel-first-load.test.ts,
 * not by this comment; a static import of any runner from here (or from
 * anything the route imports) turns it red.
 *
 * Each loader takes the module's DEFAULT export. Until 2026-12-23 they picked
 * the named one, `.then(({ X }) => X)`, and those 50 names here and in
 * `../worker-panel-loaders.tsx` were 0.3 KB gzipped in every tool page's first
 * load.
 */
const MergeRunner = dynamic(() => import("./merge-runner"));
const SplitRunner = dynamic(() => import("./split-runner"));
const RotateRunner = dynamic(() => import("./rotate-runner"));
const OrganizeRunner = dynamic(() => import("./organize-runner"));
const PageSelectRunner = dynamic(() => import("./page-select-runner"));
const CompressRunner = dynamic(() => import("./compress-runner"));
const PdfToTextRunner = dynamic(() => import("./pdf-to-text-runner"));
const PdfToMarkdownRunner = dynamic(() => import("./pdf-to-markdown-runner"));
const TextToPdfRunner = dynamic(() => import("./text-to-pdf-runner"));
const MarkdownToPdfRunner = dynamic(() => import("./markdown-to-pdf-runner"));
const ImageToPdfRunner = dynamic(() => import("./image-to-pdf-runner"));
const PdfToImageRunner = dynamic(() => import("./pdf-to-image-runner"));
const PdfToTiffRunner = dynamic(() => import("./pdf-to-tiff-runner"));
const PdfToHtmlRunner = dynamic(() => import("./pdf-to-html-runner"));
const PdfToEpubRunner = dynamic(() => import("./pdf-to-epub-runner"));
const VerifySignaturesRunner = dynamic(
  () => import("./verify-signatures-runner"),
);
const SignatureMakerRunner = dynamic(() => import("./signature-maker-runner"));
const PageNumbersRunner = dynamic(() => import("./page-numbers-runner"));
const WatermarkRunner = dynamic(() => import("./watermark-runner"));
const HeaderFooterRunner = dynamic(() => import("./header-footer-runner"));
const CropRunner = dynamic(() => import("./crop-runner"));
const SignRunner = dynamic(() => import("./sign-runner"));
const FlattenRunner = dynamic(() => import("./flatten-runner"));
const OverlayRunner = dynamic(() => import("./overlay-runner"));
const GrayscaleRunner = dynamic(() => import("./grayscale-runner"));
const RedactRunner = dynamic(() => import("./redact-runner"));
const FillFormsRunner = dynamic(() => import("./fill-forms-runner"));
const CreateFormsRunner = dynamic(() => import("./create-forms-runner"));
const AnnotateRunner = dynamic(() => import("./annotate-runner"));
const EditRunner = dynamic(() => import("./edit-runner"));
const ExtractImagesRunner = dynamic(() => import("./extract-images-runner"));
const ComparePdfRunner = dynamic(() => import("./compare-pdf-runner"));

const ScanRunner = dynamic(() => import("./scan-runner"));
const MetadataRunner = dynamic(() => import("./metadata-runner"));
const ResizeRunner = dynamic(() => import("./resize-runner"));
const NUpRunner = dynamic(() => import("./n-up-runner"));
const SplitHalfRunner = dynamic(() => import("./split-half-runner"));
const ViewerRunner = dynamic(() => import("./viewer-runner"));

/**
 * Client-side dispatcher: renders the interactive runner for a supported tool.
 * The dynamic tool page decides whether a tool is supported (via the registry)
 * and, if so, mounts this component in place of the placeholder upload panel.
 * Each case renders a `next/dynamic` loader above, so mounting one runner
 * fetches that runner's chunk and no other.
 */
export function ToolRunner({ kind, slug }: { kind: RunnerKind; slug: string }) {
  switch (kind) {
    case "merge":
      return <MergeRunner />;
    case "split":
      return <SplitRunner />;
    case "rotate":
      return <RotateRunner />;
    case "extract-pages":
      return <PageSelectRunner mode="extract" />;
    case "delete-pages":
      return <PageSelectRunner mode="delete" />;
    case "organize":
      return <OrganizeRunner />;
    case "compress":
      return <CompressRunner />;
    case "pdf-to-text":
      return <PdfToTextRunner />;
    case "pdf-to-markdown":
      return <PdfToMarkdownRunner />;
    case "text-to-pdf":
      return <TextToPdfRunner />;
    case "markdown-to-pdf":
      return <MarkdownToPdfRunner />;
    case "image-to-pdf":
      return <ImageToPdfRunner kind={slug === "png-to-pdf" ? "png" : "jpg"} />;
    case "pdf-to-image":
      // The runner reads its format from the slug itself (2026-11-09):
      // resolved here, `@/lib/pdf/raster-format` rode every tool page's
      // first load for two of them.
      return <PdfToImageRunner slug={slug} />;
    case "pdf-to-tiff":
      return <PdfToTiffRunner />;
    case "pdf-to-html":
      return <PdfToHtmlRunner />;
    case "pdf-to-epub":
      return <PdfToEpubRunner />;
    case "verify-signatures":
      return <VerifySignaturesRunner />;
    case "signature-maker":
      return <SignatureMakerRunner />;
    case "page-numbers":
      return <PageNumbersRunner />;
    case "watermark":
      return <WatermarkRunner />;
    case "header-footer":
      return <HeaderFooterRunner />;
    case "crop":
      return <CropRunner />;
    case "sign":
      return <SignRunner />;
    case "flatten":
      return <FlattenRunner />;
    case "overlay":
      return <OverlayRunner />;
    case "grayscale":
      return <GrayscaleRunner />;
    case "redact":
      return <RedactRunner />;
    case "fill-forms":
      return <FillFormsRunner />;
    case "create-forms":
      return <CreateFormsRunner />;
    case "annotate":
      return <AnnotateRunner />;
    case "edit":
      return <EditRunner />;
    case "extract-images":
      return <ExtractImagesRunner />;
    case "compare":
      return <ComparePdfRunner />;
    case "scan":
      return <ScanRunner />;
    case "metadata":
      return <MetadataRunner />;
    case "resize":
      return <ResizeRunner />;
    case "n-up":
      return <NUpRunner />;
    case "split-half":
      return <SplitHalfRunner />;
    case "view":
      return <ViewerRunner />;
    default:
      return null;
  }
}
