"use client";

import type { ImageSignature } from "@/lib/pdf/signature";
import type { SignatureStyle } from "@/lib/pdf/offered-kinds";
import { isHandwritingStyle } from "@/lib/pdf/signature-style";
import { canvasPixels, signatureFromPixels } from "../signature-bitmap";
import { loadHandwritingFamily } from "./handwriting-faces";

/**
 * The signature panel's download (audit catalogue-missing-tools#11,
 * 2026-12-23): the signature on its own, as a picture. Loaded when the button
 * is pressed. Nothing is sent anywhere: the file is made in this tab.
 *
 *  - drawn, or a picture with its paper removed: the very PNG that "Use
 *    signature" places, cropped to the ink, see-through around it;
 *  - a picture whose paper was kept: a JPEG, as it is placed;
 *  - typed: drawn here in the face the panel previews it in, on a
 *    see-through canvas, then cropped as a drawn one is. A handwriting face
 *    is the one the PDF embeds; Script and Print are the browser's own.
 */

export const SIGNATURE_DOWNLOAD_CHUNK = "pdfxyz:lazy:signature-download";

/** The size a typed name is drawn at, in pixels, before it is cropped. */
const TYPE_PX = 160;
/** The widest it is drawn: a long name is set smaller, never cut. */
const MAX_WIDTH_PX = 2400;

async function typedPicture(
  text: string,
  style: SignatureStyle,
  font: { fontFamily: string; fontStyle: string },
  ink: string,
): Promise<ImageSignature | null> {
  // A face still on its way would draw the name in the fallback.
  if (isHandwritingStyle(style)) await loadHandwritingFamily(style);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  // The marker is how lazy-chunks.test.ts finds this module in the build.
  if (!ctx) throw new Error(`${SIGNATURE_DOWNLOAD_CHUNK}: no canvas`);
  const set = (px: number) => {
    ctx.font = `${font.fontStyle} ${px}px ${font.fontFamily}`;
  };
  set(TYPE_PX);
  // Three line heights tall and one letter clear at each end: no face's
  // flourish reaches the canvas's edge, and the crop takes the rest away.
  const width = ctx.measureText(text).width + 2 * TYPE_PX;
  const scale = Math.min(1, MAX_WIDTH_PX / width);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(TYPE_PX * 3 * scale);
  // Sizing a canvas clears its settings.
  set(TYPE_PX * scale);
  ctx.fillStyle = ink;
  ctx.fillText(text, TYPE_PX * scale, TYPE_PX * 1.75 * scale);
  const pixels = canvasPixels(canvas);
  return pixels && signatureFromPixels(pixels, { removeBackground: false });
}

export type SignatureToDownload =
  | ImageSignature
  | {
      kind: "typed";
      text: string;
      style: SignatureStyle;
      font: { fontFamily: string; fontStyle: string };
      ink: string;
    };

/**
 * Save it as signature.png (or .jpg), and hand back the picture that was
 * saved. Null when there was no ink to save.
 */
export async function downloadSignature(
  signature: SignatureToDownload,
): Promise<ImageSignature | null> {
  const picture =
    signature.kind === "typed"
      ? await typedPicture(
          signature.text,
          signature.style,
          signature.font,
          signature.ink,
        )
      : signature;
  if (!picture) return null;
  // Not `downloadBytes`: that marks the result on screen as kept, and a
  // signature is not the signed PDF.
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(picture.bytes).buffer], {
      type: picture.format === "png" ? "image/png" : "image/jpeg",
    }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `signature.${picture.format}`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return picture;
}
