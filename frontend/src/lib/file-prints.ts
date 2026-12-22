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

/** The file's name with no folder and no extension. */
const stemOf = (path: string): string =>
  (path.split('/').at(-1) ?? path).replace(/\.[^.]+$/u, '').toLowerCase();

/**
 * The printers that ran a file of this name, whose transfers say whether it
 * was this one. A printer that keeps both files under one name adds to the
 * name, so the name is looked for and not compared. On a FAT drive only the
 * name on the screen is the whole one.
 */
export const printersThatRan = (
  file: StoredFile,
  printers: readonly JobsPrinter[],
): string[] => {
  const stem = stemOf(file.path);

  return printers
    .filter((printer) =>
      printer.jobs?.some((job) =>
        [job.path, job.display_name].some((name) =>
          stemOf(name).includes(stem),
        ),
      ),
    )
    .map((printer) => printer.id);
};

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

  for (const id of printersThatRan(file, printers)) {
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
