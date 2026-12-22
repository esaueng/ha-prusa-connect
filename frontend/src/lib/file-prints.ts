// Which prints ran a file of this server's storage.
//
// A print names the file on its printer and never where it came from. The
// transfer that put it there names both ends, so the two together say it.
import { lastSentBefore, type TransferRow } from '@prusa/connect-ui/data';
import {
  type FilePrint,
  jobHref,
  type JobsPrinter,
  printerHref,
} from '@prusa/connect-ui/shell';

/** A file on one storage of this server. */
export interface StoredFile {
  readonly storage: string;
  readonly path: string;
}

/** A file that is printed as it is. A project or a model is sliced first. */
export const isGcode = (path: string): boolean =>
  /\.(?:bgcode|gcode|gco|g)$/iu.test(path);

/**
 * The printers that ran anything, whose transfers say whether it was this file.
 * A send may give the file any name, so the name of a print rules none out.
 */
export const printersThatRan = (printers: readonly JobsPrinter[]): string[] =>
  printers
    .filter((printer) => (printer.jobs?.length ?? 0) > 0)
    .map((printer) => printer.id);

/**
 * What the transfers are read for: the printers and the prints of each, as
 * text. A printer reports many times a minute, and only a new print makes its
 * transfers worth another reading.
 */
export const printsKey = (printers: readonly JobsPrinter[]): string =>
  JSON.stringify(
    printers.map((printer) => [
      printer.id,
      (printer.jobs ?? []).map((job) => job.id).sort(),
    ]),
  );

const secondsOf = (started: string, ended: string): number | undefined => {
  const seconds = (Date.parse(ended) - Date.parse(started)) / 1000;

  return Number.isFinite(seconds) ? seconds : undefined;
};

/** The prints of the file, newest first. */
export const filePrints = (
  file: StoredFile,
  printers: readonly JobsPrinter[],
  sentTo: (printer: string) => readonly TransferRow[],
  modelOf: (printer: string) => string | undefined,
): FilePrint[] => {
  const prints: FilePrint[] = [];

  for (const id of printersThatRan(printers)) {
    const printer = printers.find((one) => one.id === id);
    const rows = sentTo(id);
    for (const job of printer?.jobs ?? []) {
      const sent = lastSentBefore(
        rows,
        job.path,
        job.started,
        job.display_name,
      );
      if (sent?.storage !== file.storage || sent.source !== file.path) continue;
      prints.push({
        id: job.id,
        started: job.started,
        ended: job.ended,
        outcome: job.outcome,
        state: job.state,
        printerName: printer?.name ?? id,
        printerModel: modelOf(id),
        printerHref: printerHref(id),
        href: jobHref(job.id),
        durationSeconds:
          job.ended === undefined
            ? undefined
            : secondsOf(job.started, job.ended),
      });
    }
  }

  return prints.sort((a, b) => Date.parse(b.started) - Date.parse(a.started));
};
