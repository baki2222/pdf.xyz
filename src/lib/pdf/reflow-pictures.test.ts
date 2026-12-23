// @native-canvas
/**
 * Where PDF to HTML and PDF to EPUB find a page's pictures, through pdf.js's
 * own operator list. What they look like cut out is in `reflow.test.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  clip,
  degrees,
  endPath,
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  StandardFonts,
  TextRenderingMode,
  setTextRenderingMode,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import { gradientPng } from "../../../e2e/reflow-fixture";
import { embedRasterImage } from "./raster-image";
import {
  cutWithoutRunning,
  picturesOfPage,
  type Picture,
  type PictureOps,
  type PicturePlace,
} from "./reflow-pictures";

type Draw = (page: PDFPage, image: PDFImage, doc: PDFDocument) => unknown;

async function found(draw: Draw, characters = 500) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await PDFDocument.create();
  const image = await embedRasterImage(doc, gradientPng(32, 90), "png");
  await draw(doc.addPage([600, 800]), image, doc);
  const task = pdfjs.getDocument({ data: await doc.save(), verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(1);
    return await picturesOfPage(
      page,
      0,
      characters,
      pdfjs.OPS as unknown as PictureOps,
    );
  } finally {
    await task.destroy();
  }
}
const boxes = async (draw: Draw, characters?: number) =>
  (await found(draw, characters)).map((p) => p.box.map(Math.round));

describe("the pictures of a page", () => {
  it("a picture is where it is drawn", async () => {
    expect(
      await boxes((page, image) =>
        page.drawImage(image, { x: 50, y: 60, width: 200, height: 100 }),
      ),
    ).toEqual([[50, 60, 250, 160]]);
  });

  it("a cropped picture is only the part that shows", async () => {
    expect(
      await boxes((page, image) => {
        page.pushOperators(
          pushGraphicsState(),
          rectangle(100, 100, 50, 60),
          clip(),
          endPath(),
        );
        page.drawImage(image, { x: 0, y: 0, width: 400, height: 400 });
        page.pushOperators(popGraphicsState());
        page.drawImage(image, { x: 300, y: 600, width: 90, height: 90 });
      }),
    ).toEqual([
      [100, 100, 150, 160],
      [300, 600, 390, 690],
    ]);
  });

  it("a picture stored in strips is one, and two apart are two", async () => {
    expect(
      await boxes((page, image) => {
        for (let i = 0; i < 5; i++)
          page.drawImage(image, {
            x: 50,
            y: 100 + i * 20,
            width: 200,
            height: 20,
          });
        page.drawImage(image, { x: 50, y: 300, width: 200, height: 50 });
      }),
    ).toEqual([
      [50, 100, 250, 200],
      [50, 300, 250, 350],
    ]);
  });

  it("an icon is left out", async () => {
    expect(
      await boxes((page, image) =>
        page.drawImage(image, { x: 50, y: 60, width: 12, height: 12 }),
      ),
    ).toEqual([]);
  });

  it("a background behind text is left out, and a cover with a few words is kept", async () => {
    const full: Draw = (page, image) =>
      page.drawImage(image, { x: 0, y: 0, width: 600, height: 800 });
    expect(await boxes(full, 500)).toEqual([]);
    expect(await boxes(full, 20)).toEqual([[0, 0, 600, 800]]);
  });

  it("a scan under its unseen OCR text is left out however few its words", async () => {
    expect(
      await boxes(async (page, image, doc) => {
        page.drawImage(image, { x: 0, y: 0, width: 600, height: 800 });
        const font = await doc.embedFont(StandardFonts.Helvetica);
        page.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
        page.drawText("few words", { x: 50, y: 700, size: 12, font });
      }, 20),
    ).toEqual([]);
  });

  it("on a turned page the cut is from the page as it is shown", async () => {
    const [place] = await found((page, image) => {
      page.setRotation(degrees(90));
      page.drawImage(image, { x: 0, y: 0, width: 60, height: 80 });
    });
    // Bottom left turned a quarter to the right is top left.
    expect(place!.view.map((n) => Math.round(n * 1000) / 1000)).toEqual([
      0, 0, 0.1, 0.1,
    ]);
    expect(place!.box).toEqual([0, 0, 60, 80]);
  });

  it("a page whose operators cannot be read has no pictures, not an error", async () => {
    const broken = {
      view: [0, 0, 1, 1],
      getOperatorList: () => Promise.reject(new Error("bad stream")),
    };
    expect(await picturesOfPage(broken, 0, 0, {} as PictureOps)).toEqual([]);
  });
});

describe("a picture that runs through the document", () => {
  const place = (pageIndex: number, id: string | null, left = 500) =>
    ({ pageIndex, id, box: [left, 700, left + 30, 730] }) as PicturePlace;
  const run = async (
    places: PicturePlace[],
    pages: number,
    key: (p: PicturePlace) => string,
  ) => {
    const drawn: number[] = [];
    const { pictures } = await cutWithoutRunning(
      places,
      pages,
      async (these) => {
        drawn.push(...these.map((p) => p.pageIndex));
        return {
          pictures: these.map((p) => ({ ...p, key: key(p) }) as Picture),
          leftOut: 0,
        };
      },
    );
    return { drawn, kept: pictures.map((p) => p.pageIndex) };
  };

  it("is drawn once when pdf.js knows it, and left out of the first pages too", async () => {
    // pdf.js gives an image its shared name from the third page on.
    const logo = [0, 1, 2, 3, 4, 5].map((p) =>
      place(p, p < 2 ? `img_p${p}_1` : "g_d0_img_1"),
    );
    const { drawn, kept } = await run(logo, 6, () => "logo");
    expect(kept).toEqual([]);
    expect(drawn).toEqual([0, 1, 2]);
  });

  it("is known by its bytes otherwise, and only in the same place", async () => {
    const all = [0, 1, 2, 3].map((p) => place(p, null));
    expect((await run(all, 4, () => "logo")).kept).toEqual([]);
    const moving = [0, 1, 2, 3].map((p) => place(p, null, p * 60));
    expect((await run(moving, 4, () => "logo")).kept).toEqual([0, 1, 2, 3]);
    expect((await run(all, 4, (p) => `photo ${p.pageIndex}`)).kept).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it("two pages are not enough to say so", async () => {
    const all = [0, 1].map((p) => place(p, null));
    expect((await run(all, 2, () => "logo")).kept).toEqual([0, 1]);
  });
});
