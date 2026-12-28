"use client";

import dynamic from "next/dynamic";
import { lazyPart } from "../lazy-part";

/**
 * The owner-password field, its refusal and the note on the opened file
 * (`./owner-password-pdf`, over `./owner-password`), fetched only when an
 * encrypted file has been refused, or the field opened one.
 *
 * Asked for in THIS module and no other: webpack makes a file for each module
 * that asks, less what it already has, and every page's runtime lists
 * them all. Five runners asking on their own made three files of the one,
 * and the workspace page went over its size (2026-12-28).
 */
export const OwnerPdfRefusal = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnerPdfRefusal)),
  { loading: () => null },
);
export const OwnedPdf = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnedPdf)),
  { loading: () => null },
);
export const OwnerPdfField = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnerPdfField)),
  { loading: () => null },
);
