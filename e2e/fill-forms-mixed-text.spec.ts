import { test } from "@playwright/test";
import { fillsMixedText } from "./fill-forms-mixed-text-flow";

test("Bengali, Hindi and Bengali with Chinese are drawn in the download as the browser draws them", async ({
  page,
}) => {
  await fillsMixedText(page);
});
