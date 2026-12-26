"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Download, Trash2, X } from "lucide-react";
import type { ImageSignature } from "@/lib/pdf/signature";
import { isOpaque, type RgbaImage } from "@/lib/pdf/signature-image";
import {
  HANDWRITING_STYLES,
  SIGNATURE_SOURCES,
  SIGNATURE_SOURCE_LABEL,
  SIGNATURE_STYLES,
  SIGNATURE_STYLE_LABEL,
  type HandwritingStyle,
  type SignatureStyle,
} from "@/lib/pdf/offered-kinds";
import {
  DEFAULT_SIGNATURE_STYLE,
  isHandwritingStyle,
  typedSignatureText,
} from "@/lib/pdf/signature-style";
import {
  handwritingMissing,
  handwritingMissingLabels,
} from "@/lib/pdf/handwriting";
import {
  PREVIEW_LINE_EMS,
  handwritingFamily,
  loadHandwritingFamily,
  loadHandwritingMeasure,
} from "./handwriting-faces";
import { SIGNATURE_INKS } from "@/lib/pdf/editor/signature-ink";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { RunBar } from "../run-bar";
import { Dropzone, RunButton } from "../runner-kit";
import { SignaturePad } from "../signature-pad";
import { decodeImageFile, signatureFromPixels } from "../signature-bitmap";
import type { Pending } from "./editor-state";

/** The signature pictures Upload takes: both its picker and its camera. */
const SIGNATURE_IMAGE_ACCEPT = "image/png,image/jpeg,image/webp";
/** A touch screen: where `capture` opens a camera rather than a file dialog. */
const CAMERA_POINTER_QUERY = "(pointer: coarse)";

/** Whether this device points by touch (no matchMedia: no, as on the server). */
function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof matchMedia === "undefined") return () => {};
      const mq = matchMedia(CAMERA_POINTER_QUERY);
      mq.addEventListener("change", notify);
      return () => mq.removeEventListener("change", notify);
    },
    () =>
      typeof matchMedia !== "undefined" &&
      matchMedia(CAMERA_POINTER_QUERY).matches,
    () => false,
  );
}
import {
  readSavedSignatures,
  saveSignature,
  bytesOfDataUrl,
  forgetSignature,
  type NotSavedReason,
  type SaveResult,
  type SavedSignature,
} from "@/lib/pdf/editor/saved-signatures";

/**
 * Make a signature to place: draw it, type it, or pick a picture of one —
 * the same three sources Sign PDF has always offered (`SIGNATURE_SOURCES`),
 * through the same pad and the same bitmap preparation
 * (`signature-bitmap.ts`, `signature-image.ts`):
 *
 *  - drawn: the pad's ink, cropped to it;
 *  - typed: placed as TEXT, not a picture — in a handwriting face
 *    (`HANDWRITING_STYLES`, previewed in the very face the PDF embeds), or
 *    the Script (Times Italic) or Print (Helvetica) face. A name with a
 *    letter a handwriting face does not have is set as Script sets it, and
 *    the panel says which letters, under the styles;
 *  - uploaded: cropped to the ink, its paper keyed out unless "Remove paper
 *    background" is unticked (shown only for a file with no transparency).
 *
 * Draw and Type take an ink from `SIGNATURE_INKS` (audit sign-pdf#2): the
 * pad strokes in it and a typed name is written in it. An uploaded picture
 * keeps the colours it has, so the swatches are not shown for it.
 *
 * "Download as PNG" saves the signature on its own (audit
 * catalogue-missing-tools#11, 2026-12-23; `./signature-download`, loaded on
 * the press). A picture whose paper was kept is a JPEG, and the button says so.
 *
 * "Save for next time" is opt-in and keeps the signature in this browser's
 * storage only (`./saved-signatures`); nothing is ever sent anywhere.
 *
 * TWO PLACES since 2026-12-26: Sign PDF's editor, where the signature is
 * placed on a page (`onReady`), and Signature Maker, a page of its own with no
 * PDF (`maker`), where the picture is the result. There the panel has nothing
 * to close or place: Download is its one button, "Save for next time" keeps
 * the signature as it is downloaded, and a saved one is opened again.
 */

/** Signature Maker's run: the picture that was downloaded, and its pixels. */
export interface MadeSignature {
  picture: ImageSignature;
  size: { width: number; height: number } | null;
  /** It is in this browser now, under "Saved on this device". */
  kept: boolean;
  /** Why it was not kept, when that was asked for. */
  notice?: string;
}

type PanelProps =
  | {
      /**
       * `notice`: said with the signature when "Save for next time" was ticked
       * and the browser did not keep it (audit #50). The panel closes on use,
       * so the editor is where the reader can be told.
       */
      onReady: (pending: Pending, notice?: string) => void;
      onClose: () => void;
      maker?: undefined;
    }
  | {
      onReady?: undefined;
      onClose?: undefined;
      maker: {
        busy: boolean;
        error: string | null;
        make: (task: () => Promise<MadeSignature>) => void;
      };
    };

const UNREADABLE_SAVED =
  "That saved signature could not be read; it was removed.";

/** Said when no picture came out: the font or the code did not load. */
const NOT_MADE = "The picture could not be made. Try again.";

/** Said when a button needs a signature and there is none yet. */
const NO_SIGNATURE: Record<(typeof SIGNATURE_SOURCES)[number], string> = {
  type: "Type your name first.",
  draw: "Draw your signature first.",
  upload: "Choose a picture of your signature first.",
};

/** What the reader is told when "Save for next time" could not keep it. */
const SIGNATURE_NOT_SAVED_MESSAGE: Record<NotSavedReason, string> = {
  too_large:
    "This signature couldn’t be saved for next time: the picture is too large to keep in this browser.",
  storage:
    "This signature couldn’t be saved for next time: this browser’s storage is full or blocked for this site.",
};

/** Script and Print preview in the browser's lookalikes of Times and Helvetica. */
const SCRIPT_PREVIEW = '"Times New Roman", Times, serif';
const PRINT_PREVIEW = "Helvetica, Arial, sans-serif";

/**
 * One previewed line: its height IS its line height, both tall enough for
 * the tallest handwriting face's ink (`PREVIEW_LINE_EMS`), so a fixed box
 * neither clips a descender nor moves when a face arrives.
 */
const PREVIEW_LINE = {
  lineHeight: `${PREVIEW_LINE_EMS}em`,
  height: `${PREVIEW_LINE_EMS}em`,
} as const;

/**
 * The paper an ink preview is drawn on. An ink is the colour that lands on a
 * white page, so the name is previewed on white in BOTH schemes: faithful to
 * the PDF, and every ink in `SIGNATURE_INKS` clears 4.5:1 on it. Drawn straight
 * on the dark panel, black ink read at 1.21:1 (Lane D's axe sweep,
 * 2026-11-18). Inline, not utility classes: the stylesheet is at its ceiling.
 * Horizontal padding only, so a preview line keeps its fixed height.
 */
const ON_PAPER = {
  backgroundColor: "#ffffff",
  padding: "0 0.25em",
  borderRadius: "0.25rem",
} as const;

/**
 * How a style previews `name`: a handwriting face that has every letter in
 * itself (the face the PDF embeds), and otherwise as Script — which is how
 * the export sets that name (`handwritingFor`). Asked of the name as the
 * export will hold it (`typedSignatureText`), never of the raw keystrokes.
 */
function previewFont(
  style: SignatureStyle,
  name: string,
): { fontFamily: string; fontStyle: "italic" | "normal" } {
  if (
    isHandwritingStyle(style) &&
    handwritingMissing(style, typedSignatureText(name)).length === 0
  )
    return {
      fontFamily: `"${handwritingFamily(style)}", cursive`,
      fontStyle: "normal",
    };
  if (style === "print")
    return { fontFamily: PRINT_PREVIEW, fontStyle: "normal" };
  return { fontFamily: SCRIPT_PREVIEW, fontStyle: "italic" };
}

const MISSING_LIST = new Intl.ListFormat("en", { type: "disjunction" });

/**
 * The sentence under the styles when the chosen handwriting face cannot draw
 * the name, or null. Exported for the test that types such a name.
 */
export function handwritingFallbackNote(
  style: SignatureStyle,
  name: string,
): string | null {
  if (!isHandwritingStyle(style)) return null;
  // Readable labels: a script the face has none of by name, an invisible or
  // combining character as its code point — never a blank or an orphaned
  // vowel sign (`handwritingMissingLabels`).
  const missing = handwritingMissingLabels(
    style,
    typedSignatureText(name.trim()),
  );
  if (missing.length === 0) return null;
  const shown = MISSING_LIST.format(missing.slice(0, 8));
  return `${SIGNATURE_STYLE_LABEL[style]} has no ${shown}, so this name will be set as ${SIGNATURE_STYLE_LABEL.signature} sets it.`;
}

function sizeOf(
  sig: ImageSignature,
): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(sig.bytes).buffer], {
        type: sig.format === "png" ? "image/png" : "image/jpeg",
      }),
    );
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth || 3, height: img.naturalHeight || 1 });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve(null);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

async function pendingOf(sig: ImageSignature): Promise<Pending> {
  const size = (await sizeOf(sig)) ?? { width: 3, height: 1 };
  return { kind: "signature", format: sig.format, bytes: sig.bytes, ...size };
}

function SavedThumb({ saved }: { saved: SavedSignature }) {
  if (saved.kind === "typed") {
    return (
      <span
        className="text-fg truncate text-lg"
        style={{
          // Saved before inks existed: black, the ink it was made in.
          color: saved.color ?? SIGNATURE_INKS[0].hex,
          ...ON_PAPER,
          ...PREVIEW_LINE,
          ...previewFont(saved.style, saved.text),
        }}
      >
        {saved.text}
      </span>
    );
  }
  return (
    // A data URL held in this browser: a thumbnail, not a page image.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={saved.dataUrl}
      alt=""
      className="h-8 max-w-full object-contain"
      style={ON_PAPER}
    />
  );
}

/**
 * The typed signature's styles as one radio group: every option shows the
 * name (or, before one is typed, the style's own name) in the face the PDF
 * will get, in a box of fixed size — 64 px tall, two to a row on a phone,
 * with a preview line tall enough for Homemade Apple's ink — so a face
 * arriving late moves nothing and no descender is cut. One tab stop, the checked option;
 * the arrows move the choice and the focus with it, wrapping.
 */
function StylePicker({
  style,
  name,
  ink,
  onPick,
  onReach,
}: {
  style: SignatureStyle;
  name: string;
  ink: string;
  onPick: (style: SignatureStyle) => void;
  /** The reader is reaching for the options: fetch every face. */
  onReach: () => void;
}) {
  const note = handwritingFallbackNote(style, name);
  const sample = typedSignatureText(name.trim());
  return (
    <>
      <div
        role="radiogroup"
        aria-label="Style"
        className="grid grid-cols-2 gap-1.5 sm:grid-cols-3"
        onPointerEnter={onReach}
        onFocus={onReach}
      >
        {SIGNATURE_STYLES.map((s, at) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={style === s}
            aria-label={SIGNATURE_STYLE_LABEL[s]}
            data-style={s}
            tabIndex={style === s ? 0 : -1}
            onKeyDown={(e) => {
              const step =
                e.key === "ArrowRight" || e.key === "ArrowDown"
                  ? 1
                  : e.key === "ArrowLeft" || e.key === "ArrowUp"
                    ? -1
                    : 0;
              if (!step) return;
              e.preventDefault();
              const n = SIGNATURE_STYLES.length;
              const to = (at + step + n) % n;
              onPick(SIGNATURE_STYLES[to]!);
              const radios =
                e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
                  '[role="radio"]',
                );
              radios?.[to]?.focus();
            }}
            onClick={() => onPick(s)}
            className={cn(
              "rounded-ctl flex h-16 min-w-0 flex-col items-start justify-center overflow-hidden border px-2 text-left",
              style === s
                ? "border-accent ring-accent/40 bg-accent/10 ring-2"
                : "border-line hover:border-accent/40",
            )}
          >
            <span
              aria-hidden
              className="block w-full truncate text-xl"
              style={{
                color: ink,
                ...ON_PAPER,
                ...PREVIEW_LINE,
                ...previewFont(s, sample),
              }}
            >
              {sample || SIGNATURE_STYLE_LABEL[s]}
            </span>
            <span aria-hidden className="text-muted text-[11px] leading-4">
              {SIGNATURE_STYLE_LABEL[s]}
            </span>
          </button>
        ))}
      </div>
      <p
        aria-live="polite"
        data-style-fallback=""
        className={cn("text-muted text-xs", !note && "sr-only")}
      >
        {note ?? ""}
      </p>
    </>
  );
}

const noChange = () => () => {};

export function SignaturePanel({ onReady, onClose, maker }: PanelProps) {
  // Opens on Type, as Sign PDF always has, so signing works without a
  // pointer.
  const [source, setSource] =
    useState<(typeof SIGNATURE_SOURCES)[number]>("type");
  // The picture being made of the drawing, as the pad last handed it on.
  const drawn = useRef<Promise<ImageSignature | null> | null>(null);
  const setDrawn = useCallback((next: typeof drawn.current) => {
    drawn.current = next;
  }, []);
  const [name, setName] = useState("");
  const [style, setStyle] = useState<SignatureStyle>(DEFAULT_SIGNATURE_STYLE);
  // Set once the reader types a name or reaches for the Style options: from
  // then on every handwriting face is fetched, so every option previews in
  // its own face.
  const [reachedStyles, setReachedStyles] = useState(false);
  // Bumped as each handwriting face arrives, so the previews redraw in it.
  const [, setFacesLoaded] = useState(0);
  const [ink, setInk] = useState<string>(SIGNATURE_INKS[0].hex);
  const [uploadPixels, setUploadPixels] = useState<RgbaImage | null>(null);
  const [uploadIsPhoto, setUploadIsPhoto] = useState(false);
  const [removeBackground, setRemoveBackground] = useState(true);
  const [uploaded, setUploaded] = useState<ImageSignature | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remember, setRemember] = useState(false);
  // The server draws Signature Maker's panel and knows no saved signature: the
  // list comes with the first render after it, not as a page that differs.
  const inBrowser = useSyncExternalStore(
    noChange,
    () => true,
    () => false,
  );
  const stored = useMemo(
    () => (inBrowser ? readSavedSignatures() : []),
    [inBrowser],
  );
  const [changed, setSaved] = useState<SavedSignature[] | null>(null);
  const saved = changed ?? stored;
  const prepareSeq = useRef(0);
  const cameraInput = useRef<HTMLInputElement>(null);
  // Take a photo only where `capture` opens a camera: on a computer it
  // would be a second file dialog (review 2026-12-06).
  const offerCamera = useCoarsePointer();
  const uploadedUrl = useMemo(
    () =>
      uploaded
        ? URL.createObjectURL(
            new Blob([new Uint8Array(uploaded.bytes).buffer], {
              type: uploaded.format === "png" ? "image/png" : "image/jpeg",
            }),
          )
        : null,
    [uploaded],
  );
  useEffect(
    () => () => {
      if (uploadedUrl) URL.revokeObjectURL(uploadedUrl);
    },
    [uploadedUrl],
  );

  // Which handwriting faces to fetch, and when — never with the page. The
  // panel opens on Type, so showing it fetches only the face of the style
  // that is picked (the default, Dancing Script, ~46 KB gzipped); the other faces
  // wait until the reader types a name or reaches for the Style options
  // (`reachedStyles`), so a reader who goes straight to Draw or Upload pays
  // for one face, not four (review of sign-pdf#1). A saved typed signature's
  // face loads with it, for its thumbnail. Each preview box has a fixed
  // size, so a face swapping in moves nothing.
  const wantedFaces = useMemo(() => {
    const wanted = new Set<HandwritingStyle>();
    if (source === "type") {
      if (isHandwritingStyle(style)) wanted.add(style);
      if (reachedStyles) for (const s of HANDWRITING_STYLES) wanted.add(s);
    }
    for (const s of saved)
      if (s.kind === "typed" && isHandwritingStyle(s.style))
        wanted.add(s.style);
    return [...wanted].sort().join(" ");
  }, [source, style, reachedStyles, saved]);
  useEffect(() => {
    if (!wantedFaces) return;
    let alive = true;
    for (const s of wantedFaces.split(" ") as HandwritingStyle[]) {
      void loadHandwritingFamily(s)
        .then(() => {
          if (alive) setFacesLoaded((n) => n + 1);
        })
        .catch(() => {
          // The preview stays in the fallback; placing asks again and says
          // why if the face still cannot be fetched.
        });
    }
    return () => {
      alive = false;
    };
  }, [wantedFaces]);

  // Re-prepare the upload when the paper toggle moves; only the latest lands.
  useEffect(() => {
    if (!uploadPixels) return;
    const seq = ++prepareSeq.current;
    void signatureFromPixels(uploadPixels, { removeBackground })
      .catch(() => null)
      .then((sig) => {
        if (seq !== prepareSeq.current) return;
        setUploaded(sig);
        setError(
          sig
            ? null
            : "We couldn't find a signature in that image. Use a photo or scan of dark ink on light paper, or a PNG with a transparent background.",
        );
      });
  }, [uploadPixels, removeBackground]);

  const onUpload = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setError(null);
    // The previous file stops being the signature the moment a new one is
    // dropped: it must not be used while this one decodes, and a paper toggle
    // in the meantime must not re-prepare it (sign-runner.test.tsx).
    prepareSeq.current += 1;
    setUploaded(null);
    setUploadPixels(null);
    try {
      // A WebP decodes here as a PNG or JPEG does: the browser reads it
      // (audit edit-pdf#7), and only the accept list had to change.
      const pixels = await decodeImageFile(file);
      setUploadIsPhoto(isOpaque(pixels));
      setUploadPixels(pixels);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "That image can't be used.",
      );
    }
  };

  /** Show what storage holds; the notice to pass on when it did not keep it. */
  const keep = (result: SaveResult): string | undefined => {
    setSaved(result.list);
    return result.kept ? undefined : SIGNATURE_NOT_SAVED_MESSAGE[result.reason];
  };

  /** Keep it when "Save for next time" is ticked; what to say if it was not. */
  const remembered = (sig: ImageSignature | null): string | undefined => {
    if (!remember) return undefined;
    return keep(
      saveSignature(
        source === "type"
          ? {
              kind: "typed",
              text: typedSignatureText(name.trim()),
              style,
              color: ink,
            }
          : { kind: "image", sig: sig! },
      ),
    );
  };

  const use = async () => {
    setError(null);
    if (source === "type") {
      const text = typedSignatureText(name.trim());
      if (!text) return setError(NO_SIGNATURE.type);
      // A handwriting face that will draw this name must be HERE before the
      // editor sizes the box, or the box would be as wide as the fallback.
      if (
        isHandwritingStyle(style) &&
        !handwritingMissing(style, text).length
      ) {
        try {
          await loadHandwritingMeasure(style);
        } catch (err) {
          return setError(
            err instanceof Error
              ? err.message
              : `The ${SIGNATURE_STYLE_LABEL[style]} font could not be loaded.`,
          );
        }
      }
      const notice = remembered(null);
      onReady?.({ kind: "typed", text, style, color: ink }, notice);
      return;
    }
    const sig = source === "draw" ? await drawn.current : uploaded;
    if (!sig) return setError(NO_SIGNATURE[source]);
    const notice = remembered(sig);
    onReady?.(await pendingOf(sig), notice);
  };

  const download = async () => {
    setError(null);
    const text = typedSignatureText(name.trim());
    const picture = source === "draw" ? drawn.current : uploaded;
    if (source === "type" ? !text : !picture)
      return setError(NO_SIGNATURE[source]);
    const made = async (): Promise<ImageSignature> => {
      const what =
        source === "type"
          ? {
              kind: "typed" as const,
              text,
              style,
              font: previewFont(style, text),
              ink,
            }
          : await picture;
      const { downloadSignature } = await import("./signature-download");
      const done = what && (await downloadSignature(what));
      if (!done) throw new Error(NOT_MADE);
      return done;
    };
    if (!maker) return void (await made().catch(() => setError(NOT_MADE)));
    maker.make(async () => {
      const taken = await made().catch(() => {
        throw new Error(NOT_MADE);
      });
      const notice = remembered(taken);
      return {
        picture: taken,
        size: await sizeOf(taken),
        kept: remember && notice === undefined,
        ...(notice ? { notice } : {}),
      };
    });
  };

  /** Signature Maker: a saved signature back in the panel, as it was made. */
  const reopen = (s: SavedSignature) => {
    setError(null);
    if (s.kind === "typed") {
      setSource("type");
      setName(s.text);
      setStyle(s.style);
      setInk(s.color ?? SIGNATURE_INKS[0].hex);
      setReachedStyles(true);
      return;
    }
    const bytes = bytesOfDataUrl(s.dataUrl);
    if (!bytes) {
      setSaved(forgetSignature(s.id));
      return setError(UNREADABLE_SAVED);
    }
    prepareSeq.current += 1;
    setSource("upload");
    setUploadPixels(null);
    setUploadIsPhoto(false);
    setUploaded({ kind: "image", format: s.format, bytes });
  };

  const reuse = async (s: SavedSignature) => {
    if (!onReady) return reopen(s);
    if (s.kind === "typed") {
      if (
        isHandwritingStyle(s.style) &&
        !handwritingMissing(s.style, typedSignatureText(s.text)).length
      ) {
        try {
          await loadHandwritingMeasure(s.style);
        } catch (err) {
          return setError(
            err instanceof Error
              ? err.message
              : `The ${SIGNATURE_STYLE_LABEL[s.style]} font could not be loaded.`,
          );
        }
      }
      onReady({
        kind: "typed",
        text: s.text,
        style: s.style,
        ...(s.color ? { color: s.color } : {}),
      });
      return;
    }
    const bytes = bytesOfDataUrl(s.dataUrl);
    if (!bytes) {
      setSaved(forgetSignature(s.id));
      return setError(UNREADABLE_SAVED);
    }
    onReady(await pendingOf({ kind: "image", format: s.format, bytes }));
  };

  const downloadLabel = (
    <>
      <Download className="size-4" aria-hidden />
      {source === "upload" && uploaded?.format === "jpg"
        ? "Download as JPEG"
        : "Download as PNG"}
    </>
  );

  return (
    <div
      role="region"
      aria-label="Create a signature"
      // On its own page the runner's card is around it already, and a pad as
      // wide as the page is taller than a small window.
      className={cn(
        "flex flex-col gap-3",
        !maker && "border-line bg-panel rounded-panel border p-4 shadow-lg",
      )}
      style={maker && { width: "100%", maxWidth: "44rem", margin: "0 auto" }}
    >
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Signature source"
          className="flex gap-1"
        >
          {SIGNATURE_SOURCES.map((s) => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={source === s}
              onClick={() => setSource(s)}
              className={cn(
                "rounded-ctl h-11 border px-3 py-1 text-xs font-medium",
                source === s
                  ? "border-accent/40 bg-accent/10 text-accent"
                  : "border-line text-muted hover:text-fg",
              )}
            >
              {SIGNATURE_SOURCE_LABEL[s]}
            </button>
          ))}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close signature panel"
            className="text-muted hover:text-fg rounded-ctl grid h-11 w-11 place-items-center"
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </div>

      {saved.length > 0 && (
        <section
          aria-label="Saved signatures"
          className="flex flex-col gap-1.5"
        >
          <h4 className="text-faint kicker">Saved on this device</h4>
          <ul className="flex flex-wrap gap-2">
            {saved.map((s) => (
              <li
                key={s.id}
                className="border-line bg-canvas rounded-ctl flex items-center gap-1 border pl-2"
              >
                <button
                  type="button"
                  onClick={() => void reuse(s)}
                  aria-label={`Use saved signature${s.kind === "typed" ? ` “${s.text}”` : ""}`}
                  className="flex max-w-40 items-center overflow-hidden py-1"
                >
                  <SavedThumb saved={s} />
                </button>
                <button
                  type="button"
                  onClick={() => setSaved(forgetSignature(s.id))}
                  aria-label="Delete saved signature"
                  className="text-muted hover:text-err rounded-ctl p-1.5"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* The pad stays mounted while another source is shown, so what is
          drawn on it (and its Clear) survives a switch — the defect Sign
          PDF's form had until its audit (sign-runner.test.tsx). The hidden
          wrapper carries no display class to compete with `hidden`. */}
      {source !== "upload" && (
        <div
          role="radiogroup"
          aria-label="Ink colour"
          className="flex flex-wrap items-center gap-1"
        >
          <span aria-hidden className="text-muted mr-1 text-xs font-medium">
            Ink
          </span>
          {SIGNATURE_INKS.map((i, at) => (
            <button
              key={i.id}
              type="button"
              role="radio"
              aria-checked={ink === i.hex}
              aria-label={i.label}
              title={i.label}
              // One tab stop, the checked swatch; the arrows move the choice
              // and the focus with it, wrapping (a radiogroup's keyboard).
              tabIndex={ink === i.hex ? 0 : -1}
              onKeyDown={(e) => {
                const step =
                  e.key === "ArrowRight" || e.key === "ArrowDown"
                    ? 1
                    : e.key === "ArrowLeft" || e.key === "ArrowUp"
                      ? -1
                      : 0;
                if (!step) return;
                e.preventDefault();
                const n = SIGNATURE_INKS.length;
                const to = (at + step + n) % n;
                setInk(SIGNATURE_INKS[to]!.hex);
                const radios =
                  e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
                    '[role="radio"]',
                  );
                radios?.[to]?.focus();
              }}
              onClick={() => setInk(i.hex)}
              className={cn(
                "rounded-ctl grid h-11 w-11 place-items-center border",
                ink === i.hex
                  ? "border-accent ring-accent/40 ring-2"
                  : "border-line",
              )}
            >
              <span
                aria-hidden
                className="size-5 rounded-full"
                // The white edge is what shows black ink on a dark page.
                style={{
                  backgroundColor: i.hex,
                  boxShadow: "0 0 0 2px #ffffff",
                }}
              />
            </button>
          ))}
        </div>
      )}
      <div hidden={source !== "draw"}>
        <SignaturePad onChange={setDrawn} ink={ink} />
      </div>
      {source === "type" && (
        <div className="flex flex-col gap-2">
          <label
            htmlFor="editor-sign-name"
            className="text-muted text-xs font-medium"
          >
            Your name
          </label>
          <input
            id="editor-sign-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (e.target.value.trim()) setReachedStyles(true);
            }}
            className="border-line bg-canvas text-fg rounded-ctl h-11 border px-3 py-2 text-sm"
          />
          <StylePicker
            style={style}
            name={name}
            ink={ink}
            onPick={setStyle}
            onReach={() => setReachedStyles(true)}
          />
          {name.trim() && (
            // A reserved line: the face swapping in changes no height.
            <p
              aria-hidden
              data-signature-preview=""
              className="text-fg truncate text-3xl"
              style={{
                color: ink,
                ...ON_PAPER,
                ...PREVIEW_LINE,
                ...previewFont(style, name),
              }}
            >
              {name}
            </p>
          )}
        </div>
      )}
      {source === "upload" && (
        <div className="flex flex-col gap-2">
          <Dropzone
            onFiles={(files) => void onUpload(files)}
            accept={SIGNATURE_IMAGE_ACCEPT}
            multiple={false}
            compact
            title="Drop a signature image, or"
            hint="PNG, JPEG or WebP · cropped to the ink on your device"
          />
          {/* The camera is its OWN input: `capture` on the picker above would
              take the gallery away on Android (audit edit-pdf#7). Its accept
              list is the picker's, so no GIF or HEIC reaches the decoder. */}
          {offerCamera && (
            <input
              ref={cameraInput}
              type="file"
              accept={SIGNATURE_IMAGE_ACCEPT}
              capture="environment"
              className="sr-only"
              tabIndex={-1}
              aria-label="Photograph your signature"
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = "";
                void onUpload(files);
              }}
            />
          )}
          {offerCamera && (
            <button
              type="button"
              onClick={() => cameraInput.current?.click()}
              className={cn(
                buttonVariants({ variant: "secondary", size: "md" }),
                "w-fit",
              )}
            >
              Take a photo
            </button>
          )}
          {uploadedUrl && (
            // A blob URL of the prepared picture, held in this tab.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={uploadedUrl}
              alt="Signature preview"
              className="border-line rounded-ctl h-16 w-fit max-w-full border object-contain p-1"
              style={{ backgroundColor: ON_PAPER.backgroundColor }}
            />
          )}
          {uploadIsPhoto && (
            <label className="text-muted tap-row flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={removeBackground}
                onChange={(e) => setRemoveBackground(e.target.checked)}
              />
              Remove paper background
            </label>
          )}
        </div>
      )}

      <label className="text-muted tap-row flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={remember}
          onChange={(e) => setRemember(e.target.checked)}
        />
        Save for next time
      </label>
      <p className="text-muted -mt-2 text-[11px] leading-snug">
        Saved signatures stay in this browser on this device. They are never
        uploaded, and you can delete them here.
      </p>

      {(error ?? maker?.error) && (
        <p role="alert" className="text-err text-xs">
          {error ?? maker?.error}
        </p>
      )}
      {maker ? (
        <RunBar className="flex justify-end">
          <RunButton
            onClick={() => void download()}
            busy={maker.busy}
            busyLabel="Making the picture"
          >
            {downloadLabel}
          </RunButton>
        </RunBar>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => void download()}
            className={buttonVariants({ variant: "secondary", size: "md" })}
          >
            {downloadLabel}
          </button>
          <button
            type="button"
            onClick={() => void use()}
            className={buttonVariants({ variant: "primary", size: "md" })}
          >
            Use signature
          </button>
        </div>
      )}
    </div>
  );
}
