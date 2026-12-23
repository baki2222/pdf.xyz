import { describe, expect, it } from "vitest";
import { BATCH_LIMITS } from "@/lib/batch/limits";
import { isSafePublicHttpUrl } from "@/lib/jobs/validation";
import { RATE_LIMITS } from "@/lib/jobs/types";
import { MUST_ALLOW, MUST_BLOCK } from "@/lib/net/public-address.corpus";
import {
  MAX_READ_ENTRIES,
  MAX_WEBPAGE_ADDRESSES,
  readWebpageAddresses,
} from "./webpage-addresses";
import {
  normalizeWebpageAddress,
  webpageAddressProblem,
} from "../../webpage-address";

const sent = (text: string) =>
  readWebpageAddresses(text).accepted.map((a) => a.address);
const refused = (text: string) =>
  readWebpageAddresses(text).refused.map((r) => [r.line, r.text]);

/** The server guard's own corpus, as addresses, and the schemes and typos. */
const ENTRIES = [
  ...[...MUST_BLOCK, ...MUST_ALLOW].map(
    (host) => `http://${host.includes(":") ? `[${host}]` : host}/page`,
  ),
  "https://example.com",
  "example.com/a?b=1",
  "https://localhost/",
  "http://intranet/",
  "ftp://example.com",
  "mailto:me@example.com",
  "https://user:pw@example.com/",
];

describe("a list of addresses, read as it is typed or pasted", () => {
  it("one per line, in order, with blank lines and Windows line ends", () => {
    expect(
      sent("https://a.example/1\r\n\r\n  https://b.example/2  \nc.example/3\n"),
    ).toEqual([
      "https://a.example/1",
      "https://b.example/2",
      "https://c.example/3",
    ]);
  });

  it("several on a line, by spaces, commas or semicolons", () => {
    expect(
      sent("https://a.example, https://b.example;https://c.example"),
    ).toEqual(["https://a.example", "https://b.example", "https://c.example"]);
    expect(sent("a.example, b.example/2 c.example")).toEqual([
      "https://a.example",
      "https://b.example/2",
      "https://c.example",
    ]);
  });

  it("a comma inside an address is part of it", () => {
    expect(sent("https://a.example/x,y,z")).toEqual([
      "https://a.example/x,y,z",
    ]);
  });

  it("a copied list's bullets, numbers, brackets and words are not addresses", () => {
    expect(
      sent(
        "- https://a.example\n2. https://b.example\n\u2022 <https://c.example>\nOur terms: https://d.example/terms",
      ),
    ).toEqual([
      "https://a.example",
      "https://b.example",
      "https://c.example",
      "https://d.example/terms",
    ]);
    expect(refused("Our terms: https://d.example/terms")).toEqual([]);
  });

  it("a date, a number or a file name beside a link is not an address of its own", () => {
    const rows =
      "Terms\t12.04.2025\thttps://site.example/terms\nPrivacy\t03.05.2025\thttps://site.example/privacy\nPlan 19.99 https://site.example/plan";
    expect(sent(rows)).toEqual([
      "https://site.example/terms",
      "https://site.example/privacy",
      "https://site.example/plan",
    ]);
    expect(refused(rows)).toEqual([]);
    // The same row with no scheme on its link.
    expect(sent("12.04.2025\tsite.example/terms")).toEqual([
      "https://site.example/terms",
    ]);
    // What could be a page is named, never sent, and no page is missing.
    for (const word of ["index.html", "other.example/page", "8.8.8.8"])
      for (const line of [
        `${word} https://site.example/a`,
        `${word}\thttps://site.example/a`,
        `https://site.example/a\t${word}`,
      ]) {
        const list = readWebpageAddresses(line);
        expect(list.accepted.map((a) => a.address)).toEqual([
          "https://site.example/a",
        ]);
        expect(list.refused).toEqual([
          {
            line: 1,
            text: word,
            reason: expect.stringContaining("a line of its own") as string,
            noPage: true,
          },
        ]);
      }
  });

  it("a link with a space in it goes whole, or what follows it is named", () => {
    const file = "https://site.example/Annual Report 2024.pdf";
    expect(sent(file)).toEqual([file]);
    expect(sent(`Report\t${file}\t12.04.2025`)).toEqual([file]);
    expect(sent(`${file} https://site.example/b`)).toEqual([
      file,
      "https://site.example/b",
    ]);
    // No file name says where it ends: the words are named, not dropped.
    const list = readWebpageAddresses("https://site.example/Annual Report");
    expect(list.accepted.map((a) => a.address)).toEqual([
      "https://site.example/Annual",
    ]);
    expect(list.refused).toEqual([
      {
        line: 1,
        text: "Report",
        reason: expect.stringContaining("%20") as string,
        noPage: true,
      },
    ]);
    // A sentence, a site alone and a table's next cell hold no such space.
    for (const line of [
      "See https://site.example/terms or form.pdf",
      "https://site.example Our site",
      "https://site.example/terms\tTerms of service",
    ])
      expect(sent(line)[0], line).not.toContain(" ");
    expect(refused("https://site.example Our site")).toEqual([]);
    expect(refused("https://site.example/terms\tTerms of service")).toEqual([]);
  });

  it("what a sentence or a mail closes around an address is not part of it", () => {
    for (const [line, address] of [
      ["See the terms (https://site.example/terms).", "terms"],
      ["and https://site.example/privacy.", "privacy"],
      ["<https://site.example/returns>.", "returns"],
      ["(https://site.example/a), then more", "a"],
      ["(see https://site.example/b.)", "b"],
      ["\u201chttps://site.example/c\u201d!", "c"],
      ["Have you read https://site.example/d?", "d"],
      // The address's own brackets and last dot stay.
      ["https://site.example/wiki/Foo_(bar)", "wiki/Foo_(bar)"],
      ["(https://site.example/wiki/Foo_(bar)).", "wiki/Foo_(bar)"],
      ["See https://site.example/wiki/Foo_(bar).", "wiki/Foo_(bar)"],
      ["https://site.example/wiki/Apple_Inc.", "wiki/Apple_Inc."],
      ["<https://site.example/wiki/Apple_Inc.>", "wiki/Apple_Inc."],
      ["Apple Inc.\thttps://site.example/wiki/Apple_Inc.", "wiki/Apple_Inc."],
      ["https://site.example/e?q=1", "e?q=1"],
    ] as const)
      expect(sent(line), line).toEqual([`https://site.example/${address}`]);
  });

  it("an entry that is no web address is refused by line, and the others stay", () => {
    const list = readWebpageAddresses(
      "https://a.example\nhttp://localhost:3000/\njust some words\nftp://b.example https://c.example\nhttps://me:pw@d.example",
    );
    expect(list.accepted.map((a) => [a.line, a.address])).toEqual([
      [1, "https://a.example"],
      [4, "https://c.example"],
    ]);
    expect(list.refused.map((r) => [r.line, r.text])).toEqual([
      [2, "http://localhost:3000/"],
      [3, "just some words"],
      [4, "ftp://b.example"],
      [5, "https://me:pw@d.example"],
    ]);
    for (const r of list.refused) expect(r.reason).toMatch(/\S{3,}.*\./);
  });

  it("each entry gets the single field's own answer, both ways, and the server's", () => {
    const answers = { yes: 0, no: 0 };
    for (const entry of ENTRIES) {
      const one = normalizeWebpageAddress(entry);
      const problem = webpageAddressProblem(one);
      const list = readWebpageAddresses(entry);
      if (problem === null) {
        answers.yes += 1;
        expect(list.accepted.map((a) => a.address)).toEqual([one]);
        expect(isSafePublicHttpUrl(one)).toBe(true);
      } else {
        answers.no += 1;
        expect(list.accepted).toEqual([]);
        expect(list.refused.map((r) => r.reason)).toEqual([problem]);
      }
    }
    // Health: the corpus has both kinds.
    expect(answers.yes).toBeGreaterThanOrEqual(3);
    expect(answers.no).toBeGreaterThanOrEqual(6);
  });

  it("the same page twice is captured once, and the second line says so", () => {
    const list = readWebpageAddresses(
      "https://a.example\nHTTPS://A.example/\nhttps://a.example/#part",
    );
    expect(list.accepted).toHaveLength(2);
    expect(list.refused[0]!.line).toBe(2);
    expect(list.refused[0]!.reason).toContain("line 1");
  });

  it("takes ten, and names every one past it", () => {
    const text = Array.from(
      { length: 13 },
      (_, i) => `https://a.example/${i + 1}`,
    ).join("\n");
    const list = readWebpageAddresses(text);
    expect(list.accepted).toHaveLength(MAX_WEBPAGE_ADDRESSES);
    expect(list.refused.map((r) => r.line)).toEqual([11, 12, 13]);
    expect(list.refused[0]!.reason).toContain(String(MAX_WEBPAGE_ADDRESSES));
    // And kept for the next run, once each.
    expect(
      readWebpageAddresses(`${text}\nhttps://a.example/12`).waiting,
    ).toEqual([11, 12, 13].map((n) => `https://a.example/${n}`));
  });

  it("the cap is the worker batch's, and leaves the hour room for five more", () => {
    expect(MAX_WEBPAGE_ADDRESSES).toBe(10);
    expect(MAX_WEBPAGE_ADDRESSES).toBe(BATCH_LIMITS.workerMaxFiles);
    expect(MAX_WEBPAGE_ADDRESSES * 6).toBeLessThanOrEqual(
      RATE_LIMITS.jobsPerHourPerClient,
    );
  });

  it("a very long paste is read to a bound, and the rest is counted", () => {
    const list = readWebpageAddresses(
      Array.from({ length: 1000 }, (_, i) => `https://a.example/${i}`).join(
        "\n",
      ),
    );
    expect(list.accepted.length + list.refused.length).toBe(MAX_READ_ENTRIES);
    expect(list.unread).toBe(1000 - MAX_READ_ENTRIES);
    expect(list.accepted.length + list.waiting.length).toBe(1000);
  });
});
