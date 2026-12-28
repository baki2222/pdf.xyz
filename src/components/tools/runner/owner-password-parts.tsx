"use client";

import dynamic from "next/dynamic";
import { lazyPart } from "../lazy-part";

/**
 * The owner-password field, its refusal and the note on the opened file
 * (`./owner-password-pdf`, over `./owner-password`), fetched only when an
 * encrypted file has been refused, or the field opened one.
 *
 * Asked for HERE and nowhere else: webpack makes a file per `import()` in the
 * source, less what that place already has, and every page's runtime lists
 * them all. Five runners asking on their own made three files of the one,
 * and the workspace page went over its size (2026-12-28).
 */
const load = () => import("./owner-password-pdf");

export const OwnerPdfRefusal = dynamic(
  lazyPart(() => load().then((m) => m.OwnerPdfRefusal)),
  { loading: () => null },
);
export const OwnedPdf = dynamic(
  lazyPart(() => load().then((m) => m.OwnedPdf)),
  { loading: () => null },
);
export const OwnerPdfField = dynamic(
  lazyPart(() => load().then((m) => m.OwnerPdfField)),
  { loading: () => null },
);
