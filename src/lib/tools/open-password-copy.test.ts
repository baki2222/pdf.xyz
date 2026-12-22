// @vitest-environment node
/**
 * Every tool whose job may carry the password that opens its PDF
 * (`PDF_OPEN_PASSWORD_TOOLS`) says so in the places a person reads about it:
 * its own FAQ, and the password paragraphs of /privacy and /security. A tool
 * added to the list and to none of them would take a password its pages
 * never mention.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PDF_OPEN_PASSWORD_LABEL,
  PDF_OPEN_PASSWORD_TOOLS,
} from "@/lib/jobs/pdf-open-password";
import { getToolBySlug } from "@/lib/tools";
import excel from "./content/pdf-to-excel";
import powerpoint from "./content/pdf-to-powerpoint";
import tables from "./content/extract-tables";
import word from "./content/pdf-to-word";

const PAGES = [word, excel, powerpoint, tables];

/** A page's source as one line, so a wrapped sentence still matches. */
const source = (route: string) =>
  readFileSync(
    path.join(process.cwd(), "src", "app", route, "page.tsx"),
    "utf8",
  ).replace(/\s+/g, " ");

/** Does one paragraph name both the tool and a typed password? */
const names = (text: string, tool: string) =>
  text
    .split("</p>")
    .some((p) => p.includes(tool) && p.includes("password you type"));

describe.each(PDF_OPEN_PASSWORD_TOOLS)("%s takes a PDF password", (slug) => {
  it("its FAQ names the field and says the result has no password", () => {
    const faq = PAGES.find((p) => p.slug === slug)?.faqs.find((f) =>
      f.a.includes(`${PDF_OPEN_PASSWORD_LABEL} field`),
    );
    expect(faq?.a).toMatch(/ha(?:s|ve) no password\./);
    expect(faq?.a).toContain("Unlock PDF");
  });

  it.each(["privacy", "security"])("/%s names it", (route) => {
    expect(names(source(route), getToolBySlug(slug)!.name)).toBe(true);
  });
});

it("control: a tool that takes no password is named by neither paragraph", () => {
  for (const route of ["privacy", "security"])
    expect(names(source(route), getToolBySlug("split-pdf")!.name)).toBe(false);
});
