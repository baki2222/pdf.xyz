import { FontNetworkError, importedOverNetwork } from "./font-network";
import {
  fontBrokenMessage,
  fontDownloadFailedMessage,
  FontUnavailableError,
} from "./unicode-font";

/** A download the faces need, whose failure says whose fault it was. */
export async function fontStep<T>(
  load: () => Promise<T>,
  what: string,
): Promise<T> {
  try {
    return await importedOverNetwork(load);
  } catch (error) {
    throw new FontUnavailableError(
      (error instanceof FontNetworkError
        ? fontDownloadFailedMessage
        : fontBrokenMessage)(what),
      { cause: error },
    );
  }
}

/** The module that draws a text no single face can, on demand. */
export const loadRunFaces = () =>
  fontStep(() => import("./run-faces"), "The font engine");
