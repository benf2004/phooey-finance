import { decode } from "./file-codecs";
// Read CSV, OFX and QIF and expand the bounded workbook archive off the UI thread.
self.onmessage = async (event: MessageEvent<File>) => {
  try {
    self.postMessage({ value: await decode(event.data) });
  } catch (e) {
    self.postMessage({
      error: e instanceof Error ? e.message : "Choose a valid statement.",
    });
  }
};
