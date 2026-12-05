// @vitest-environment jsdom
/**
 * The Create Fillable Forms builder, driven the way a person drives it.
 *
 * Audit #39 (2026-11-06) found three things the card said that were not so:
 *  - the starter card sat at y = 700 whatever the page, so a landscape Letter
 *    or A5 PDF opened with a red "Field extends past page 1" and a disabled
 *    "Create form" before anything was touched;
 *  - Dropdown offered "Allow multiple selections", which set MultiSelect on a
 *    combo box: no viewer honours it, so the toggle did nothing;
 *  - a default typed while "Allow custom typing" was on survived the toggle
 *    going off, hidden behind a select reading "— None —", and blocked the
 *    build with "isn't one of the options" — choosing "— None —" fires no
 *    change, so the person was stuck.
 *
 * No module is mocked (see `src/tests/mock-isolation.test.ts`): a real PDF is
 * dropped, read by the real engine, and the card is judged on what it shows.
 */
import type { ReactNode } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { dropSheetsLive } from "@/tests/drop-sheets-live";
import { CreateFormsRunner } from "./create-forms-runner";
import { EDITOR_FIELD_LABEL } from "@/lib/pdf/editor/model";
import { EDITOR_FORMS_GROUP } from "@/lib/pdf/offered-kinds";
import { getToolBySlug } from "@/lib/tools";
import { getToolContent } from "@/lib/tools/content";
import { TOOL_GROUPS } from "./editor/toolbar";
import { pageImageDeps } from "./use-page-image";

// The builder draws a page preview (backlog #17); its picture is not what
// these tests judge, so the renderer is swapped through the hook's own seam
// (pdf.js would load a native canvas in this thread). The preview itself is
// tested in create-forms-preview.test.tsx.
const realRenderer = pageImageDeps.renderer;
beforeAll(() => {
  pageImageDeps.renderer = async () =>
    ({
      createThumbnailRenderer: async () => ({
        numPages: 1,
        renderPage: async () => null,
        destroy: async () => {},
      }),
    }) as unknown as typeof import("@/lib/pdf/render");
});
afterAll(() => {
  pageImageDeps.renderer = realRenderer;
});

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};

const withRouter = (children: ReactNode) => (
  <AppRouterContext.Provider value={router as never}>
    {children}
  </AppRouterContext.Provider>
);

async function pdfOfSize(size: [number, number]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage(size);
  return doc.save();
}

/** Drop a PDF of `size` into the runner and wait for the builder. */
async function openBuilder(size: [number, number]): Promise<void> {
  const bytes = await pdfOfSize(size);
  const { container } = render(withRouter(<CreateFormsRunner />));
  await dropSheetsLive(container);
  const picker = container.querySelector('input[type="file"]');
  expect(picker, "the runner offers a file picker").not.toBeNull();
  fireEvent.drop(picker!.closest("label")!, {
    dataTransfer: {
      files: [
        new File([bytes.slice().buffer as ArrayBuffer], "blank.pdf", {
          type: "application/pdf",
        }),
      ],
    },
  });
  await screen.findByRole(
    "button",
    { name: /create form/i },
    {
      timeout: 10_000,
    },
  );
  // A card's Field options are their own chunk (audit create-forms#5).
  await screen.findByLabelText("Tooltip (optional)", {}, { timeout: 10_000 });
}

const createButton = () => screen.getByRole("button", { name: /create form/i });
const isBlocked = (button: HTMLElement) =>
  button.hasAttribute("disabled") ||
  button.getAttribute("aria-disabled") === "true";

function chooseType(label: string) {
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "Field type" })).getByRole(
      "radio",
      { name: label },
    ),
  );
}

describe(
  "Create Forms: the starter card fits the page it is on",
  { timeout: 30_000 },
  () => {
    it.each([
      ["landscape Letter", [792, 612]],
      ["A5", [420, 595]],
      ["portrait Letter (control)", [612, 792]],
    ] as const)("%s: no error and Create form is enabled", async (_, size) => {
      await openBuilder([size[0], size[1]]);
      expect(screen.queryByText(/extends past page/i)).toBeNull();
      expect(isBlocked(createButton())).toBe(false);
    });
  },
);

describe(
  "Create Forms: a dropdown is single-choice",
  { timeout: 30_000 },
  () => {
    it("Dropdown offers no multiple-selection toggle; List still does", async () => {
      await openBuilder([612, 792]);
      chooseType("Dropdown");
      expect(
        screen.queryByRole("checkbox", { name: /allow multiple selections/i }),
      ).toBeNull();
      chooseType("List");
      screen.getByRole("checkbox", { name: /allow multiple selections/i });
    });
  },
);

describe(
  "Create Forms: a hidden default never blocks the build",
  { timeout: 30_000 },
  () => {
    it("unticking custom typing clears a default that is not an option", async () => {
      await openBuilder([612, 792]);
      chooseType("Dropdown");
      fireEvent.change(screen.getByLabelText(/options/i), {
        target: { value: "A\nB" },
      });
      fireEvent.click(
        screen.getByRole("checkbox", { name: /allow custom typing/i }),
      );
      fireEvent.change(screen.getByLabelText(/default value/i), {
        target: { value: "Other" },
      });
      fireEvent.click(
        screen.getByRole("checkbox", { name: /allow custom typing/i }),
      );
      expect(screen.queryByText(/isn.t one of the options/i)).toBeNull();
      expect(isBlocked(createButton())).toBe(false);
    });

    it("switching to Radio with options already present clears a stale default", async () => {
      await openBuilder([612, 792]);
      chooseType("Dropdown");
      fireEvent.change(screen.getByLabelText(/options/i), {
        target: { value: "A\nB" },
      });
      fireEvent.click(
        screen.getByRole("checkbox", { name: /allow custom typing/i }),
      );
      fireEvent.change(screen.getByLabelText(/default value/i), {
        target: { value: "Other" },
      });
      chooseType("Radio");
      expect(screen.queryByText(/isn.t one of the options/i)).toBeNull();
      expect(isBlocked(createButton())).toBe(false);
    });

    it("control: a default that IS an option survives the same toggle", async () => {
      await openBuilder([612, 792]);
      chooseType("Dropdown");
      fireEvent.change(screen.getByLabelText(/options/i), {
        target: { value: "A\nB" },
      });
      fireEvent.click(
        screen.getByRole("checkbox", { name: /allow custom typing/i }),
      );
      fireEvent.change(screen.getByLabelText(/default value/i), {
        target: { value: "B" },
      });
      fireEvent.click(
        screen.getByRole("checkbox", { name: /allow custom typing/i }),
      );
      expect(
        (screen.getByLabelText(/default selection/i) as HTMLSelectElement)
          .value,
      ).toBe("B");
    });
  },
);

describe(
  "Create Forms: points to Edit PDF's drag-out form fields (audit create-forms#1)",
  { timeout: 30_000 },
  () => {
    // The page said there was "no canvas for dragging fields into place" and
    // "no signature field type", while Edit PDF's Forms group drags out every
    // field this builder makes plus a signature field. A visitor who wanted
    // either was never told where it was.
    const editPdf = getToolBySlug("edit-pdf")!;
    const signature = EDITOR_FIELD_LABEL.signature;

    it("the Forms group exists in the editor and holds a signature field", () => {
      const group = TOOL_GROUPS.find((g) => g.name === EDITOR_FORMS_GROUP);
      expect(
        group,
        `no "${EDITOR_FORMS_GROUP}" group in the toolbar`,
      ).toBeTruthy();
      expect(group!.tools).toContain("field-signature");
      expect(editPdf.processing).toBe("client");
    });

    it("the coordinate help links to Edit PDF, naming Forms and the signature field", async () => {
      await openBuilder([612, 792]);
      const link = screen.getByRole("link", { name: editPdf.name });
      expect(link.getAttribute("href")).toBe(`/tools/${editPdf.slug}`);
      const help = link.closest("div")!.textContent ?? "";
      expect(help).toContain(EDITOR_FORMS_GROUP);
      expect(help.toLowerCase()).toContain(signature.toLowerCase());
    });

    it("the tool page says the same, and no longer that no tool drags fields", () => {
      const content = getToolContent("create-forms")!;
      const text = [
        ...content.intro,
        ...content.faqs.map((f) => `${f.q} ${f.a}`),
      ].join(" ");
      expect(text).toContain(editPdf.name);
      expect(text).toContain(`its ${EDITOR_FORMS_GROUP} group`);
      expect(text.toLowerCase()).toContain(signature.toLowerCase());
    });
  },
);

describe(
  "Create Forms: per-field options (audit create-forms#5)",
  { timeout: 30_000 },
  () => {
    it("comb boxes ask for a max length on the card, and the card clears once one is given", async () => {
      await openBuilder([612, 792]);
      for (const label of ["Required", "Read-only", "Comb boxes"])
        expect(
          screen.getByRole("checkbox", { name: new RegExp(label) }),
        ).toBeTruthy();
      expect(screen.getByLabelText("Font size")).toBeTruthy();
      expect(screen.getByLabelText("Alignment")).toBeTruthy();
      expect(screen.getByLabelText("Format")).toBeTruthy();
      fireEvent.click(screen.getByRole("checkbox", { name: /Comb boxes/ }));
      expect(
        screen.getByText(
          "Comb boxes need a max length: one box for each character.",
        ),
      ).toBeTruthy();
      expect(isBlocked(createButton())).toBe(true);
      fireEvent.change(screen.getByLabelText("Max length (optional)"), {
        target: { value: "6" },
      });
      expect(screen.queryByText(/Comb boxes need a max length/)).toBeNull();
      expect(isBlocked(createButton())).toBe(false);
    });

    it("a date format offers its layouts and says where formats work", async () => {
      await openBuilder([612, 792]);
      expect(screen.queryByLabelText("Date layout")).toBeNull();
      fireEvent.change(screen.getByLabelText("Format"), {
        target: { value: "date" },
      });
      const layout = screen.getByLabelText("Date layout") as HTMLSelectElement;
      expect([...layout.options].map((o) => o.value)).toEqual([
        "dd/mm/yyyy",
        "mm/dd/yyyy",
        "yyyy-mm-dd",
      ]);
      expect(
        screen.getByText(
          /Formats work only in PDF readers that run form scripts/,
        ),
      ).toBeTruthy();
    });

    it("a checkbox keeps Required and the tooltip but offers no font size", async () => {
      await openBuilder([612, 792]);
      chooseType("Checkbox");
      expect(screen.getByRole("checkbox", { name: /Required/ })).toBeTruthy();
      expect(screen.getByLabelText("Tooltip (optional)")).toBeTruthy();
      expect(screen.queryByLabelText("Font size")).toBeNull();
    });
  },
);

describe("Create Forms: the page names the options the card offers", () => {
  it("each option the tool page names is on a card, and formats are hedged", async () => {
    const page = getToolContent("create-forms")!.intro.join(" ");
    expect(page).toMatch(/made Required or Read-only and given a tooltip/);
    expect(page).toMatch(/comb boxes/);
    expect(page).toMatch(
      /Formats work only in PDF readers that run form scripts/,
    );
    await openBuilder([612, 792]);
    const size = screen.getByLabelText("Font size") as HTMLSelectElement;
    const sizes = [...size.options].map((o) => o.textContent);
    // The page's "from A to B pt, or Auto" is the menu's first and last size.
    const range = /font size from (\d+) to (\d+) pt, or Auto/.exec(page);
    expect(range).not.toBeNull();
    expect(sizes[0]).toMatch(/^Auto/);
    expect(sizes[1]).toBe(`${range![1]} pt`);
    expect(sizes.at(-1)).toBe(`${range![2]} pt`);
  }, 30_000);
});

/** Drop `bytes` into the runner and wait for the builder. */
async function openWith(bytes: Uint8Array): Promise<void> {
  const { container } = render(withRouter(<CreateFormsRunner />));
  await dropSheetsLive(container);
  const picker = container.querySelector('input[type="file"]');
  fireEvent.drop(picker!.closest("label")!, {
    dataTransfer: {
      files: [
        new File([bytes.slice().buffer as ArrayBuffer], "form.pdf", {
          type: "application/pdf",
        }),
      ],
    },
  });
  await screen.findByRole(
    "button",
    { name: /create form/i },
    { timeout: 10_000 },
  );
  // The list of existing fields is its own chunk, and reads the PDF itself.
  await waitFor(
    () =>
      expect(
        document.querySelectorAll("[data-existing-field]").length,
      ).toBeGreaterThan(0),
    { timeout: 10_000 },
  );
}

async function twoFieldForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);
  const form = doc.getForm();
  form
    .createTextField("name")
    .addToPage(doc.getPage(0), { x: 72, y: 700, width: 200, height: 24 });
  form
    .createTextField("phone")
    .addToPage(doc.getPage(0), { x: 72, y: 650, width: 200, height: 24 });
  return doc.save();
}

describe(
  "Create Forms: fields already in the PDF (audit create-forms#6)",
  { timeout: 30_000 },
  () => {
    it("lists each field with its place, and a deletion alone can be saved", async () => {
      await openWith(await twoFieldForm());
      const cards = document.querySelectorAll("[data-existing-field]");
      expect(
        [...cards].map((c) => c.getAttribute("data-existing-field")),
      ).toEqual(["name", "phone"]);
      // Remove the starter card: with no new field, nothing can be created yet.
      fireEvent.click(screen.getByRole("button", { name: "Remove field" }));
      expect(isBlocked(createButton())).toBe(true);
      const phone = within(cards[1] as HTMLElement);
      fireEvent.click(
        phone.getByRole("checkbox", { name: /Delete this field/ }),
      );
      expect(isBlocked(createButton())).toBe(false);
    });

    // Review finding 2 (2026-11-29): the run sent every card WITH the edits,
    // the untouched starter card included, so changing only an existing
    // field's width also added a blank "field_1" near the top of page 1 —
    // drawn over the existing answer, with only "1 field added" to say so.
    it("editing only an existing field adds no new field from the untouched starter card", async () => {
      await openWith(await twoFieldForm());
      const card = within(
        document.querySelector('[data-existing-field="name"]') as HTMLElement,
      );
      fireEvent.change(card.getByLabelText("Width"), {
        target: { value: "400" },
      });
      // Positive control: the starter card is still on screen, untouched.
      expect(screen.getByRole("button", { name: "Remove field" })).toBeTruthy();
      fireEvent.click(createButton());
      await screen.findByText(
        /0 fields added to your PDF · 1 existing field changed/,
        {},
        { timeout: 10_000 },
      );
    });

    it("control: a starter card that was changed is still added with the edits", async () => {
      await openWith(await twoFieldForm());
      fireEvent.change(screen.getAllByLabelText("Field name")[0]!, {
        target: { value: "email" },
      });
      const card = within(
        document.querySelector('[data-existing-field="name"]') as HTMLElement,
      );
      fireEvent.change(card.getByLabelText("Width"), {
        target: { value: "400" },
      });
      fireEvent.click(createButton());
      await screen.findByText(
        /1 field added to your PDF · 1 existing field changed/,
        {},
        { timeout: 10_000 },
      );
    });

    it("a rename to a name already taken is refused on the card", async () => {
      await openWith(await twoFieldForm());
      const card = within(
        document.querySelector('[data-existing-field="name"]') as HTMLElement,
      );
      fireEvent.change(card.getByLabelText("Field name"), {
        target: { value: "phone" },
      });
      expect(
        card.getByText(
          'A field named "phone" already exists — choose another name.',
        ),
      ).toBeTruthy();
      expect(isBlocked(createButton())).toBe(true);
    });

    it("a copy to a page the PDF does not have is refused in words", async () => {
      await openWith(await twoFieldForm());
      const card = within(
        document.querySelector('[data-existing-field="name"]') as HTMLElement,
      );
      fireEvent.change(card.getByLabelText("Also show on pages (optional)"), {
        target: { value: "5" },
      });
      expect(
        card.getByText('This PDF has 2 pages — "5" is out of range.'),
      ).toBeTruthy();
      expect(isBlocked(createButton())).toBe(true);
      fireEvent.change(card.getByLabelText("Also show on pages (optional)"), {
        target: { value: "2" },
      });
      expect(isBlocked(createButton())).toBe(false);
    });
  },
);
