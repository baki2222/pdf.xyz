// @vitest-environment node
/**
 * The category landing pages, read as a crawler reads them: the rendered
 * markup and the metadata Next emits — not the copy module that feeds them.
 *
 * WHY THESE PAGES EXIST: every category link on the site went to
 * `/tools?category=<id>`, a filtered view canonicalised to `/tools`, so the
 * eight category intents ("PDF converter", "AI PDF tools") had no page that
 * could rank and every tool breadcrumb's middle crumb was a non-canonical URL.
 *
 * The corpus is `categories` (what `generateStaticParams` reads), each page's
 * tool list is checked against the catalogue it is drawn from, and the JSON-LD
 * is checked against the links the SAME render produced — the composed chain,
 * so structured data cannot describe a list the reader does not see.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import CategoryPage, {
  dynamicParams,
  generateMetadata,
  generateStaticParams,
} from "./[category]/page";
import { categories, getToolsByCategory, tools } from "@/lib/tools";
import { categoryHref } from "@/lib/tools/category-href";
import { categoryPageCopy } from "@/lib/tools/category-pages";
import { cardSummary } from "@/lib/tools/page-copy";
import { processingMeta } from "@/lib/tools/processing";
import { siteConfig } from "@/lib/site";

interface Rendered {
  id: string;
  html: string;
  h1: string[];
  headings: { level: number; text: string }[];
  toolLinks: string[];
  jsonLd: Record<string, unknown>[];
}

const textOf = (markup: string) =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

async function render(id: string): Promise<Rendered> {
  const element = await CategoryPage({
    params: Promise.resolve({ category: id }),
  });
  const html = renderToStaticMarkup(element);
  const headings = [
    ...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/g),
  ].map((m) => ({ level: Number(m[1]), text: textOf(m[2] ?? "") }));
  const jsonLd = [
    ...html.matchAll(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
    ),
  ].map((m) => JSON.parse(m[1] ?? "null") as Record<string, unknown>);
  const toolLinks = [...html.matchAll(/href="\/tools\/([a-z0-9-]+)"/g)]
    .map((m) => m[1] ?? "")
    .filter((slug) => slug !== "category");
  return {
    id,
    html,
    h1: headings.filter((h) => h.level === 1).map((h) => h.text),
    headings,
    toolLinks,
    jsonLd,
  };
}

const ids = generateStaticParams().map((p) => p.category);

describe("category landing pages", () => {
  it("prerender exactly the categories, and nothing else renders", () => {
    // Health check: the corpus is the catalogue's category list, bounded.
    expect(ids).toEqual(categories.map((c) => c.id));
    expect(ids.length).toBeGreaterThanOrEqual(8);
    // A closed set: anything outside generateStaticParams is a real 404
    // rather than a 200 page that says "not found".
    expect(dynamicParams).toBe(false);
  });

  it("each page is indexable, self-canonical, and titled for its own intent", async () => {
    const titles = new Set<string>();
    for (const id of ids) {
      const meta = await generateMetadata({
        params: Promise.resolve({ category: id }),
      });
      expect(meta.alternates?.canonical, id).toBe(
        new URL(categoryHref(id), siteConfig.url).toString(),
      );
      expect(meta.robots, id).toEqual({ index: true, follow: true });
      expect(meta.title, id).toBe(categoryPageCopy[id].title);
      titles.add(String(meta.title));
    }
    expect(titles.size, "two categories share a <title>").toBe(ids.length);
  });

  // Audit search-demand#7 (2026-11-29): "convert-to" and "convert-from" were
  // titled "PDF converter: Word, Excel, JPG and more to PDF" and "PDF
  // converter: PDF to Word, Excel, JPG and more", H1s "PDF converter: turn
  // files into PDF" / "...turn PDFs into other formats", and both listed the
  // keyword "pdf converter". Each <title> was unique, so the test above
  // passed, while two pages competed for one search. Uniqueness of the whole
  // string was the wrong property; the head term (the words before the
  // colon) and each meta keyword must belong to ONE page. Read from the
  // emitted metadata and the rendered H1, over every category.
  it("no two pages share a title or H1 head term, or a meta keyword", async () => {
    const head = (s: string) => s.split(":")[0]!.trim().toLowerCase();
    const owners = new Map<string, string[]>();
    const claim = (key: string, id: string) =>
      owners.set(key, [...(owners.get(key) ?? []), id]);
    for (const id of ids) {
      const meta = await generateMetadata({
        params: Promise.resolve({ category: id }),
      });
      const page = await render(id);
      const heads = new Set([head(String(meta.title)), head(page.h1[0] ?? "")]);
      for (const h of heads) claim(`head:${h}`, id);
      // The page's own keywords: what it emits minus the site-wide list
      // `buildMetadata` puts on every page.
      const siteWide = new Set<string>(siteConfig.keywords);
      const emitted = (meta.keywords ?? []) as string[];
      expect(emitted.length, id).toBeGreaterThan(siteWide.size);
      const keywords = emitted.filter((k) => !siteWide.has(k));
      // Health: every page emits keywords of its own, or "disjoint" is vacuous.
      expect(keywords.length, id).toBeGreaterThanOrEqual(3);
      for (const k of keywords) claim(`keyword:${k.toLowerCase()}`, id);
    }
    expect(owners.size).toBeGreaterThanOrEqual(ids.length * 4);
    const shared = [...owners].filter(([, who]) => who.length > 1);
    expect(shared).toEqual([]);
  });

  // Review of audit search-demand#7 (2026-11-29): the test above finds the
  // head term with split(":"), so it checks the colon, not the property. A
  // reviewer retitled convert-to "PDF converter for Word, Excel, JPG and
  // more to PDF" (no colon) and every category test stayed green while the
  // two pages again both put "pdf converter" in a title. The PROPERTY: a
  // search phrase a page claims (its own meta keywords) appears in no OTHER
  // page's title or H1. Phrase search on word boundaries, read from the
  // emitted metadata and the rendered H1.
  describe("a page's search phrases are in no other page's title or H1", () => {
    interface Read {
      id: string;
      title: string;
      h1: string;
      keywords: string[];
    }
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
    const contains = (text: string, phrase: string) =>
      ` ${norm(text).replace(/[^\p{L}\p{N} ]+/gu, " ")} `
        .replace(/\s+/g, " ")
        .includes(` ${norm(phrase)} `);
    const crossings = (pages: readonly Read[]) =>
      pages.flatMap((a) =>
        a.keywords.flatMap((k) =>
          pages
            .filter((b) => b.id !== a.id)
            .flatMap((b) =>
              [b.title, b.h1]
                .filter((t) => contains(t, k))
                .map((t) => `"${k}" (${a.id}) is in ${b.id}: "${t}"`),
            ),
        ),
      );
    async function readAll(): Promise<Read[]> {
      const siteWide = new Set<string>(siteConfig.keywords);
      const out: Read[] = [];
      for (const id of ids) {
        const meta = await generateMetadata({
          params: Promise.resolve({ category: id }),
        });
        const page = await render(id);
        out.push({
          id,
          title: String(meta.title),
          h1: page.h1[0] ?? "",
          keywords: ((meta.keywords ?? []) as string[]).filter(
            (k) => !siteWide.has(k),
          ),
        });
      }
      return out;
    }

    it("health: every page is read with a title, an H1 and phrases of its own", async () => {
      const pages = await readAll();
      expect(pages).toHaveLength(ids.length);
      for (const p of pages) {
        expect(p.title.length, p.id).toBeGreaterThan(10);
        expect(p.h1.length, p.id).toBeGreaterThan(5);
        expect(p.keywords.length, p.id).toBeGreaterThanOrEqual(3);
      }
      // The matcher is on word boundaries and ignores punctuation.
      expect(contains("PDF converter: PDF to Word", "pdf converter")).toBe(
        true,
      );
      expect(contains("PDF converters", "pdf converter")).toBe(false);
    });

    it("no page's own phrase is in another page's title or H1", async () => {
      expect(crossings(await readAll())).toEqual([]);
    });

    it("positive controls: the titles before the fix, and the colon-free retitle, are caught", async () => {
      const pages = await readAll();
      const swap = (id: string, title: string) =>
        pages.map((p) => (p.id === id ? { ...p, title } : p));
      for (const title of [
        "PDF converter: Word, Excel, JPG and more to PDF",
        "PDF converter for Word, Excel, JPG and more to PDF",
      ]) {
        expect(
          crossings(swap("convert-to", title)).some((c) =>
            c.startsWith('"pdf converter" (convert-from) is in convert-to'),
          ),
          title,
        ).toBe(true);
      }
    });
  });

  it("the converter pages say which way they convert, and only one owns 'pdf converter'", async () => {
    const to = await render("convert-to");
    const from = await render("convert-from");
    expect(to.h1[0]).toMatch(/\bto PDF\b/);
    expect(from.h1[0]).toMatch(/\bPDFs? (into|to) /);
    expect(categoryPageCopy["convert-to"].title).toMatch(/\bto PDF\b/);
    const owning = ids.filter((id) =>
      categoryPageCopy[id].keywords.some((k) => /pdf converter/i.test(k)),
    );
    expect(owning).toEqual(["convert-from"]);
  });

  it("each page has one unique H1 and headings that do not skip a level", async () => {
    const h1s = new Set<string>();
    for (const id of ids) {
      const page = await render(id);
      expect(page.h1, id).toEqual([categoryPageCopy[id].heading]);
      h1s.add(page.h1[0] ?? "");
      let previous = 0;
      for (const heading of page.headings) {
        expect(
          heading.level,
          `${id}: <h${heading.level}> "${heading.text}" after <h${previous}>`,
        ).toBeLessThanOrEqual(previous + 1);
        previous = heading.level;
      }
    }
    expect(h1s.size, "two categories share an H1").toBe(ids.length);
  });

  // The card's line is its plain summary since 2026-10-23 (the home card
  // everywhere); it is the tagline wherever no summary is authored.
  it("each page lists exactly its category's tools, with name, summary and where it runs", async () => {
    const seen: string[] = [];
    for (const id of ids) {
      const page = await render(id);
      const expected = getToolsByCategory(id).map((t) => t.slug);
      expect(page.toolLinks, id).toEqual(expected);
      const text = textOf(page.html);
      for (const tool of getToolsByCategory(id)) {
        expect(text, `${id}: ${tool.slug} name`).toContain(tool.name);
        expect(text, `${id}: ${tool.slug} summary`).toContain(
          textOf(cardSummary(tool)),
        );
        expect(text, `${id}: ${tool.slug} runs`).toContain(
          processingMeta[tool.processing].plain,
        );
      }
      seen.push(...page.toolLinks);
    }
    // Relationship, not a count: together the pages cover the catalogue once.
    expect([...seen].sort()).toEqual(tools.map((t) => t.slug).sort());
  });

  it("the 'where these run' counts are the tools' own processing modes", async () => {
    for (const id of ids) {
      const page = await render(id);
      const text = textOf(page.html);
      const members = getToolsByCategory(id);
      for (const mode of Object.keys(processingMeta) as Array<
        keyof typeof processingMeta
      >) {
        const count = members.filter((t) => t.processing === mode).length;
        const line = `${processingMeta[mode].label}: ${count}`;
        if (count > 0) expect(text, id).toContain(line);
        else expect(text, id).not.toContain(`${processingMeta[mode].label}:`);
      }
    }
  });

  it("JSON-LD: a breadcrumb to itself and an ItemList of the tools the page links", async () => {
    for (const id of ids) {
      const page = await render(id);
      const self = new URL(categoryHref(id), siteConfig.url).toString();
      const crumbs = page.jsonLd.find((n) => n["@type"] === "BreadcrumbList");
      const items = (crumbs?.itemListElement ?? []) as { item: string }[];
      expect(items.length, id).toBeGreaterThanOrEqual(2);
      expect(items.at(-1)?.item, id).toBe(self);
      // A crumb with a query string is a crumb to a non-canonical URL.
      expect(
        items.filter((i) => i.item.includes("?")),
        id,
      ).toEqual([]);

      const collection = page.jsonLd.find(
        (n) => n["@type"] === "CollectionPage",
      );
      expect(collection?.url, id).toBe(self);
      const list = (collection?.mainEntity ?? {}) as {
        itemListElement?: { url: string }[];
      };
      // The composed chain: the structured list IS the rendered list.
      expect(
        (list.itemListElement ?? []).map((i) => new URL(i.url).pathname),
        id,
      ).toEqual(page.toolLinks.map((slug) => `/tools/${slug}`));
    }
  });

  it("each page links every other category's landing page", async () => {
    for (const id of ids) {
      const page = await render(id);
      for (const other of ids.filter((o) => o !== id)) {
        expect(page.html, `${id} → ${other}`).toContain(
          `href="${categoryHref(other)}"`,
        );
      }
    }
  });
});
