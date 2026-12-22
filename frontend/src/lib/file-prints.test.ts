import type { TransferRow } from '@prusa/connect-ui/data';
import type { JobRecord, JobsPrinter } from '@prusa/connect-ui/shell';
import { describe, expect, it } from 'vitest';

import { filePrints, isGcode, printersThatRan } from './file-prints';

const file = { storage: 'local', path: 'Sliced/bracket.gcode' };

const job = (id: string, over: Partial<JobRecord> = {}): JobRecord => ({
  id,
  display_name: 'bracket.gcode',
  path: '/usb/bracket.gcode',
  state: 'FINISHED',
  progress: 100,
  started: '2026-12-01T10:00:00Z',
  ended: '2026-12-01T11:30:00Z',
  outcome: 'finished',
  ...over,
});

const sent = (over: Partial<TransferRow> = {}): TransferRow => ({
  transferId: 't1',
  storage: file.storage,
  source: file.path,
  path: 'usb/bracket.gcode',
  bytesTotal: 10,
  bytesSent: 10,
  state: 'done',
  reason: undefined,
  startedAt: '2026-12-01T09:58:00Z',
  endedAt: '2026-12-01T09:59:00Z',
  ...over,
});

const printer = (id: string, jobs: JobRecord[] | undefined): JobsPrinter => ({
  id,
  name: id.toUpperCase(),
  jobs,
});

const model = (): string => 'MK4S';

describe('isGcode', () => {
  it.each([
    ['a/b.gcode', true],
    ['b.BGCODE', true],
    ['project.3mf', false],
    ['part.stl', false],
    ['gcode', false],
  ])('reads %s as %s', (path, expected) => {
    expect(isGcode(path)).toBe(expected);
  });
});

describe('the prints of a file', () => {
  it('asks only the printers that ran a file of its name', () => {
    const printers = [
      printer('a', [job('1')]),
      printer('b', [
        job('2', { path: '/usb/other.gcode', display_name: 'other.gcode' }),
      ]),
      // A FAT drive cuts a long name, and the screen shows the whole one.
      printer('c', [job('3', { path: '/usb/BRACKE~1.GCO' })]),
      printer('d', undefined),
    ];

    expect(printersThatRan(file, printers)).toEqual(['a', 'c']);
  });

  it('lists the prints this server sent the file for, newest first', () => {
    const running: JobRecord = {
      id: 'new',
      display_name: 'bracket.gcode',
      path: '/usb/bracket.gcode',
      state: 'PRINTING',
      progress: 12,
      started: '2026-12-02T10:00:00Z',
    };
    const prints = filePrints(
      file,
      [printer('a', [job('old')]), printer('b', [running])],
      () => [sent()],
      model,
    );

    expect(prints).toMatchObject([
      {
        id: 'new',
        href: '/jobs/new',
        printerName: 'B',
        printerHref: '/printers/b',
        printerModel: 'MK4S',
        state: 'PRINTING',
      },
      { id: 'old', outcome: 'finished', durationSeconds: 5400 },
    ]);
    expect(prints[0]?.durationSeconds).toBeUndefined();
  });

  it.each([
    ['of another folder', { source: 'Old/bracket.gcode' }],
    ['of another storage', { storage: 'usb' }],
    ['that did not arrive', { state: 'failed' }],
    [
      'sent after the print began',
      { startedAt: '2026-12-01T10:05:00Z', endedAt: '2026-12-01T10:06:00Z' },
    ],
  ])('leaves out the print of a file %s', (_what, over) => {
    expect(
      filePrints(file, [printer('a', [job('1')])], () => [sent(over)], model),
    ).toEqual([]);
  });

  it('counts a print for the file that was sent last before it', () => {
    const replaced = sent({
      transferId: 't2',
      source: 'Other/bracket.gcode',
      startedAt: '2026-12-01T09:59:10Z',
      endedAt: '2026-12-01T09:59:30Z',
    });

    expect(
      filePrints(
        file,
        [printer('a', [job('1')])],
        () => [replaced, sent()],
        model,
      ),
    ).toEqual([]);
  });
});
