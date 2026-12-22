<!--
  The build-plate workspace the Slicing page opens on: one row over it for the
  view, the models and the printer, the tools beside a 3D view of the chosen
  printer's bed, the print settings at its end, and a bar under it that slices
  and prints. Parts are added from files or from Storage, placed, laid flat
  and arranged, then sliced on this server and sent to the printer.
-->
<script lang="ts">
  import { FileUp, ListTree, TriangleAlert, X } from '@lucide/svelte';
  import {
    describeFault,
    type FaultText,
    formatBytes,
    formatNumber,
    type MessageParams,
  } from '@prusa/connect-ui/i18n';
  import {
    Alert,
    AlertDescription,
    AlertTitle,
    Button,
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
    ConfirmDialog,
    FaultAlert,
    Input,
    Label,
    toast,
  } from '@prusa/connect-ui/primitives';
  import type { Device } from '@prusa/connect-ui/domain';
  import { parseFileRef } from '@prusa/connect-ui/slots';
  import { onMount, untrack } from 'svelte';
  import { Vector3 } from 'three';

  import type { STLBed, Translate } from '../../api';
  import { footprintOf, modifierMatrix, worldMatrix } from '../../plate/part';
  import { makeProject } from '../../plate/project-3mf';
  import { drawPictures } from '../../plate/thumbnails';
  import { PaintBrush } from '../../plate/paint-brush.svelte';
  import {
    AUTOMATIC_THRESHOLD,
    PaintLayers,
    PaintStroke,
  } from '../../plate/paint-stroke';
  import { AutoSlice } from '../../plate/auto-slice.svelte';
  import { goTo, printerHref } from '../../go';
  import { holdTab } from '../../plate/hold-tab';
  import { PlateFlow, signatureOf } from '../../plate/plate-flow.svelte';
  import {
    plateScene,
    type PlateScene,
    type SceneStroke,
  } from '../../plate/plate-scene';
  import { CutPlane } from '../../plate/cut-plane.svelte';
  import { Measure } from '../../plate/measure.svelte';
  import { Plate, type SplitInto } from '../../plate/plate.svelte';
  import { PlateKeeper } from '../../plate/plate-keeper';
  import { freeParts } from '../../plate/kept-plate';
  import { gizmoFrame } from '../../plate/transforms';
  import type { SendSnapshot } from '../../plate/sendable';
  import {
    changeOf,
    choicesKey,
    type PlateChoices,
    type PrintSettings,
    PRINTER_KEY,
    readChoices,
    writeChoices,
  } from '../../plate/print-settings';
  import {
    autoPrinterPreset,
    baseOf,
    checkedValues,
    effectiveValues,
    filamentChoices,
    modifiedKeys,
    printChoices,
    sectionOf,
    selectionOf,
    simpleOf,
    simpleValues,
    USER_PREFIX,
    type Values,
    withChange,
  } from '../../plate/presets';
  import { PresetStore } from '../../plate/preset-store.svelte';
  import {
    type PresetRefusal,
    UserPresets,
  } from '../../plate/user-presets.svelte';
  import { SETTINGS } from '../../settings/catalog';
  import { type DrawerMode, MODES } from '../../settings/visible';
  import type { SettingSection } from '../../settings/types';
  import {
    actionFor,
    bedOccupied,
    decidePrint,
    defaultPrinterOf,
    plateBlockOf,
    printerBlockOf,
    printerChoicesOf,
  } from '../../plate/printers';
  import { PreviewStore } from '../../preview/preview.svelte';
  import { readerOn } from '../../preview/reader';
  import type { Remembered } from '../../remembered.svelte';
  import { ObjectList } from '../object-list';
  import { ObjectSettings } from '../object-settings';
  import { OpenDialog } from '../open-dialog';
  import { PaintPanel } from '../paint-panel';
  import { PlateStatus } from '../plate-status';
  import { PlateToolbar, type ToolbarLink } from '../plate-toolbar';
  import { PlateTools } from '../plate-tools';
  import { PrintButton } from '../print-button';
  import { PrintCard } from '../print-card';
  import { PresetActions } from '../preset-actions';
  import { NO_SLICER, PresetPickers } from '../preset-pickers';
  import { SettingsDrawer } from '../settings-drawer';
  import { SettingsToggle } from '../settings-toggle';
  import { SimpleSettings } from '../simple-settings';
  import { PreviewStats } from '../preview-stats';
  import { PrinterPicker } from '../printer-picker';
  import { SliceButton } from '../slice-button';
  import { SlicePreview } from '../slice-preview';
  import { SliceProgress } from '../slice-progress';
  import { StoragePicker } from '../storage-picker';
  import { CutPanel } from '../cut-panel';
  import { MeasurePanel } from '../measure-panel';
  import { TransformPanel } from '../transform-panel';
  import { WorkspaceMode, type WorkspaceView } from '../workspace-mode';
  import { importFaultKey } from './import-faults';
  import {
    MAX_PLATE_TRIANGLES,
    MAX_TRIANGLES,
    maxBytesOf,
    maxTrianglesOf,
    ModelReadError,
  } from './import-limits';
  import {
    STEP_TOLERANCE_MM,
    StepError,
    StepMeshLimitError,
  } from './import-step';
  import { readMeshFile } from './mesh-import';
  import type { Destination, PrepareApi } from './prepare-api';

  let {
    hasSlicer,
    source,
    api,
    devices,
    remember,
    links = [],
    t,
  }: {
    hasSlicer: boolean;
    /** A model in Storage to open, as `<storage>:<path>`. */
    source?: string | undefined;
    api: PrepareApi;
    /** The printers the person may see, as the host's fleet lists them. */
    devices: readonly Device[];
    /** What the page remembers for this person between visits. */
    remember: Remembered;
    links?: readonly ToolbarLink[];
    t: Translate;
  } = $props();

  // The file types the readers in mesh-import.ts take.
  const ACCEPT = '.stl,.3mf,.step,.stp';

  const id = $props.id();
  const controller = new AbortController();
  /**
   * Ends what the flow is doing. It outlives the page while a print asked for
   * is on its way, and never the person's session.
   */
  const work = new AbortController();
  // The API and the store a workspace is mounted with stay its own.
  const signedIn = untrack(() => api.signedIn);
  const flow = new PlateFlow(
    untrack(() => api),
    signedIn ? AbortSignal.any([work.signal, signedIn]) : work.signal,
  );
  // The Preview reads the G-code as it arrives where the API can stream it.
  const preview = new PreviewStore(
    readerOn(
      untrack(() => api.open) ??
        ((storage, path, signal) =>
          untrack(() => api)
            .download(storage, path, signal)
            .then((blob) => blob.stream())),
    ),
  );
  let view = $state<WorkspaceView>('prepare');
  /**
   * The plate is as narrow as a phone's. A container query lays the tools
   * out, but which tools and which settings mode are offered is the page's
   * choice, so the width is read here.
   */
  let narrow = $state(false);
  /** The settings stand beside the plate, rather than over it. */
  let wide = $state(false);
  /** The settings drawer was opened by its toggle, so it takes the focus. */
  let drawerFocus = $state(false);
  /** The settings are open over a plate too narrow to stand beside. */
  let drawerOver = $state(false);
  /** The object list is open over a plate too narrow to stand beside. */
  let objectsOver = $state(false);
  /** The fields of the transform panel, which a narrow plate opens on asking. */
  let transformOpen = $state(false);
  /** The plate the job on show in Preview was sliced from, by its signature. */
  let shown = $state<string>();
  let root = $state<HTMLElement>();
  let scene = $state.raw<PlateScene>();
  let webglFailed = $state(false);
  let top = $state(false);
  /** How many batches of files are waiting or being read. */
  let batches = $state(0);
  let reads: Promise<unknown> = Promise.resolve();
  const loading = $derived(batches > 0);
  /** One line per file the last batches could not add, shown in one alert. */
  let modelFaults = $state.raw<readonly string[]>([]);
  /** The list of the alert is shown. The alert opens as one line. */
  let faultsOpen = $state(false);
  // One file's reason fits the alert, so it shows without a Show button.
  const faultsShown = $derived(faultsOpen || modelFaults.length === 1);
  let plateArea = $state<HTMLElement>();
  /** One note about a file, and the parts reading that file put on the plate. */
  interface ImportNote {
    readonly id: number;
    readonly batch: number;
    readonly text: string;
    readonly parts: readonly string[];
  }
  /**
   * What each batch said about its files, named by file. A batch sets only
   * its own notes. A note is shown while one of its parts is on the plate, so
   * deleting the parts hides it and Undo brings it back; a note with no parts
   * stays until it is dismissed.
   */
  let importNotes = $state.raw<readonly ImportNote[]>([]);
  let noteCount = 0;
  const shownNotes = $derived.by(() => {
    const onPlate = new Set(plate.parts.map((part) => part.id));
    return importNotes.filter(
      (note) =>
        note.parts.length === 0 || note.parts.some((id) => onPlate.has(id)),
    );
  });
  const dismiss = (id: number): void => {
    importNotes = importNotes.filter((note) => note.id !== id);
  };
  let batchCount = 0;
  /** The STEP mesh tolerance for files added from now on, in mm. */
  let tolerance = $state(STEP_TOLERANCE_MM);
  /** A STEP file was added or refused, so its tolerance is shown. */
  let stepUsed = $state(false);
  let notice = $state<{ key: string; params: MessageParams }>();
  let destinations = $state.raw<Destination[]>([]);
  let destinationFault = $state<FaultText>();
  // Read again when the store has read the person's records, so a page opened
  // before they arrived draws them once they do.
  const printerChoice = $derived(remember.read(PRINTER_KEY) ?? undefined);

  const printers = $derived(printerChoicesOf(devices));
  /**
   * The printer the page opened for while none was chosen. It stays the
   * plate's printer while others start and finish, so the bed under the parts
   * never changes on its own.
   */
  let opened: string | undefined;
  const printer = $derived.by(() => {
    const one =
      printers.find((one) => one.id === printerChoice) ??
      printers.find((one) => one.id === opened) ??
      defaultPrinterOf(printers);
    opened = one?.id;
    return one;
  });
  const presetStore = new PresetStore(untrack(() => api));
  const own = new UserPresets(
    untrack(() => api.ownPresets),
    untrack(() => remember),
  );
  // A choice of a preset moved from the module store names it as the server
  // keeps it.
  const choices = $derived.by(() => {
    const read = readChoices(remember.read(choicesKey(printer?.id)));
    return {
      ...read,
      print: own.resolve(read.print),
      filament: own.resolve(read.filament),
    };
  });
  const printerPresets = $derived(presetStore.list?.printers ?? []);
  const autoPrinter = $derived(autoPrinterPreset(printer, printerPresets));
  // A printer preset chosen by hand, else the one the printer maps to.
  const printerPreset = $derived(
    choices.printer && printerPresets.some((one) => one.id === choices.printer)
      ? choices.printer
      : autoPrinter,
  );
  const printerDetails = $derived(
    printerPresets.find((one) => one.id === printerPreset),
  );
  const fits = $derived(presetStore.compatibleFor(printerPreset));
  const prints = $derived(printChoices(fits, own.list));
  const printId = $derived(
    prints.some((one) => one.id === choices.print)
      ? choices.print
      : fits?.default_print,
  );
  const printBase = $derived(baseOf(printId, prints));
  const filaments = $derived(filamentChoices(fits, printBase, own.list));
  const filamentId = $derived(
    filaments.some((one) => one.id === choices.filament)
      ? choices.filament
      : fits?.default_filament,
  );
  const filamentBase = $derived(baseOf(filamentId, filaments));
  const selection = $derived(
    selectionOf(printerPreset, printBase, filamentBase),
  );
  const ownPreset = (id: string | undefined) =>
    id?.startsWith(USER_PREFIX)
      ? own.get(id.slice(USER_PREFIX.length))
      : undefined;
  const ownPrint = $derived(ownPreset(printId));
  const ownFilament = $derived(ownPreset(filamentId));
  const served = $derived(presetStore.valuesFor(selection));
  // The presets' values: the vendor's or saved, then the person's own.
  const presetValues = $derived(
    effectiveValues(
      { ...served?.print, ...served?.filament },
      {
        ...sectionOf(ownPrint?.values ?? {}, 'print'),
        ...sectionOf(ownFilament?.values ?? {}, 'filament'),
      },
      {},
    ),
  );
  const values = $derived(effectiveValues(presetValues, {}, choices.changes));
  const modified = $derived(modifiedKeys(choices.changes, presetValues));
  // What the job sends over the base presets: the person's own values and
  // this plate's changes.
  const overrides = $derived(
    checkedValues({
      ...sectionOf(ownPrint?.values ?? {}, 'print'),
      ...sectionOf(ownFilament?.values ?? {}, 'filament'),
      ...choices.changes,
    }),
  );
  const shownSimple = $derived(simpleOf(values));
  const loadKey = $derived(
    JSON.stringify([presetStore.list !== undefined, printerPreset, selection]),
  );
  const loadPresets = (signal: AbortSignal): void => {
    if (!printerPreset) return;
    void presetStore.fits(printerPreset, signal);
    if (selection) void presetStore.values(selection, signal);
  };
  const DRAWER_KEY = 'plate.drawer';
  const MODE_KEY = 'plate.settingsMode';
  const mode = $derived(
    MODES.find((one) => one === remember.read(MODE_KEY)) ?? 'simple',
  );
  // Beside the plate the settings are open until the person closes them, and
  // the page remembers that. Over a narrow plate they open only when asked.
  const drawerOpen = $derived(
    wide ? remember.read(DRAWER_KEY) !== 'closed' : drawerOver,
  );
  const openDrawer = (open: boolean): void => {
    if (wide) remember.write(DRAWER_KEY, open ? 'open' : 'closed');
    else drawerOver = open;
  };
  // The object list is closed until it is asked for, and kept the same way.
  const OBJECTS_KEY = 'plate.objects';
  const objectsOpen = $derived(
    wide ? remember.read(OBJECTS_KEY) === 'open' : objectsOver,
  );
  const openObjects = (open: boolean): void => {
    if (wide) remember.write(OBJECTS_KEY, open ? 'open' : 'closed');
    else objectsOver = open;
  };
  // The volume the parts must stand in: the printer's, placed where the
  // printer preset's bed starts, and no larger than the preset's bed, which
  // is what the slicer checks against.
  const bed = $derived.by((): STLBed | undefined => {
    const own = printer?.bed;
    const preset = printerDetails?.bed;
    if (!own) return preset;
    const minX = preset?.min_x ?? 0;
    const minY = preset?.min_y ?? 0;
    return {
      min_x: minX,
      min_y: minY,
      max_x: Math.min(minX + own.max_x, preset?.max_x ?? Infinity),
      max_y: Math.min(minY + own.max_y, preset?.max_y ?? Infinity),
      height: Math.min(own.height, preset?.height ?? Infinity),
    };
  });
  const plate = new Plate(() => bed);
  /**
   * Keeps the plate in this browser as it changes, so a reload, or a visit
   * to another page and back, puts it back as it was left.
   */
  const shelf = untrack(() => api.plates);
  const keeper = shelf
    ? new PlateKeeper(shelf, () => {
        unkept = true;
      })
    : undefined;
  /**
   * The plate is not kept: the shelf could not be read or written. The page
   * says so for as long as it is open, on a line of its own that no other
   * notice replaces.
   */
  let unkept = $state(false);
  /**
   * The model the page was opened on is on the plate, read now or put back
   * with the kept plate. Only then does the kept plate name it, so a plate
   * written while the model is still read, or after it failed, does not stop
   * the next visit from reading it.
   */
  let sourceOpened = $state(false);
  /**
   * The kept plate has been read, or there was none. Until then the plate is
   * not written, so the empty plate the page opens on never replaces it. A
   * shelf that could not be read leaves it false, and the plate it holds stays.
   */
  let reopened = $state(false);
  $effect(() => {
    const { parts } = plate;
    if (keeper && reopened)
      keeper.keep(parts, sourceOpened ? source : undefined);
  });
  /** What the paint tools are set to; it stays as it is between strokes. */
  const brush = new PaintBrush();
  /** What the Cut tool is set to. */
  const cutPlane = new CutPlane();
  /** The picks of the Measure tool. */
  const measure = new Measure();
  /** The meshes the 3D view draws the painting and the overhangs with. */
  const layers = new PaintLayers();
  /** The stroke the pointer is drawing, and what the view shows of it. */
  let stroke: PaintStroke | undefined;
  let live: { frame: number | undefined; geometry?: { dispose: () => void } } =
    { frame: undefined };
  // The support threshold the overhangs are shaded at: an object's own, else
  // the print settings'. 0 is PrusaSlicer's automatic detection.
  const presetThreshold = $derived(
    Number.parseFloat(values.support_material_threshold ?? '0') || 0,
  );
  const thresholdOf = (settings: Readonly<Record<string, string>>): number =>
    Number.parseFloat(settings.support_material_threshold ?? '') ||
    presetThreshold ||
    AUTOMATIC_THRESHOLD;
  const shownThreshold = $derived({
    setting:
      Number.parseFloat(
        plate.selection[0]?.settings.support_material_threshold ?? '',
      ) || presetThreshold,
    shownAt: thresholdOf(plate.selection[0]?.settings ?? {}),
  });

  /** Draws the stroke's painting so far, once a frame. */
  const showLive = (): void => {
    if (live.frame !== undefined) return;
    live.frame = window.requestAnimationFrame(() => {
      live.frame = undefined;
      if (!stroke) return;
      const geometry = stroke.overlay();
      scene?.overlay(stroke.part.id, geometry);
      live.geometry?.dispose();
      live.geometry = geometry;
    });
  };

  const endLive = (): void => {
    if (live.frame !== undefined) window.cancelAnimationFrame(live.frame);
    live.geometry?.dispose();
    live = { frame: undefined };
  };

  /** Draws a part's own painting again, in place of a stroke's. */
  const unpaint = (id: string): void => {
    const part = plate.parts.find((one) => one.id === id);
    scene?.overlay(id, part ? layers.paintOf(part, brush.tool) : undefined);
  };

  /** One place of a stroke the 3D view reports. */
  const painting = (event: SceneStroke): void => {
    if (event.phase === 'start') {
      const part = plate.parts.find((one) => one.id === event.id);
      if (!part) return;
      plate.choose(part.id);
      stroke = new PaintStroke(part, {
        tool: brush.tool,
        cursor: brush.cursor,
        state: brush.state,
        radius: brush.radius,
        angle: brush.angle,
      });
    }
    if (stroke?.part.id !== event.id) return;
    if (event.phase === 'end') {
      const done = stroke;
      stroke = undefined;
      endLive();
      const end = done.finish(plate);
      if (end === 'tooLong')
        notice = { key: 'slicer.paint.tooLong', params: {} };
      // A stroke that kept nothing gives the view back the painting it hid.
      if (end !== 'kept') unpaint(done.part.id);
      return;
    }
    // Undo, or anything else that changed the part's painting under the
    // stroke, ends it, and it keeps nothing.
    if (!stroke.current(plate.parts)) {
      stroke = undefined;
      endLive();
      unpaint(event.id);
      return;
    }
    // A smart fill paints once, where the press was.
    if (event.phase === 'move' && stroke.brush.cursor === 'fill') return;
    if (stroke.at(event)) showLive();
  };
  // Undo, Redo or Clear in the middle of a stroke ends it at once, so the
  // view stops drawing what it would have painted.
  $effect(() => {
    const { parts } = plate;
    if (!stroke || stroke.current(parts)) return;
    const { id } = stroke.part;
    stroke = undefined;
    endLive();
    unpaint(id);
  });
  const destination = $derived(
    destinations.find((one) => one.name === choices.storage) ?? destinations[0],
  );
  const storage = $derived(destination?.name ?? '');
  const meshes = $derived(
    plate.parts.map((part) => ({
      id: part.id,
      geometry: part.geometry,
      matrix: worldMatrix(part),
    })),
  );
  const key = $derived(String(plate.revision));
  const signature = $derived(
    signatureOf({ meshKey: key, presets: selection, overrides, storage }),
  );
  const sliced = $derived(flow.slicedFor(signature));
  const readiness = $derived({
    parts: plate.parts.length,
    outside: plate.outside.length,
    profile: selection !== undefined,
    slicer: hasSlicer,
    // The plate is sliced as a 3MF project, so the storage must take one.
    storage: destination?.takes.project === true,
    busy: flow.busy,
    importing: loading,
    reading: remember.reading ?? false,
  });
  const decision = $derived(
    decidePrint(printer, readiness, flow.queueBlock(printer?.id)),
  );
  const queueTarget = $derived(
    decision.action === 'queue' && printer?.mayPrint ? printer.id : undefined,
  );
  const waiting = $derived(printer ? flow.waitingFor(printer.id) : undefined);
  const flowFault = $derived.by(() => {
    const fault = flow.fault;
    if (!fault?.code?.startsWith('server-slicing/')) return fault;
    const key = `error.${fault.code}`;
    const title = t(key);
    if (title === key || title === fault.title) return fault;
    return { ...fault, title, detail: fault.detail ?? fault.title };
  });
  const canSlice = $derived(plateBlockOf(readiness) === undefined);
  // A slice stays viewable after the plate changes, marked out of date. In
  // Preview that is the job on show; in Prepare, the one Preview would open.
  const stale = $derived(
    view === 'preview'
      ? shown !== signature
      : flow.latest !== undefined && flow.latest.signature !== signature,
  );
  const showPreview = (): void => {
    const latest = flow.latest;
    if (!latest) return;
    view = 'preview';
    shown = latest.signature;
    void preview.open(latest.job);
  };
  const selectedName = $derived(
    plate.selection.length === 1 ? plate.selection[0]?.name : undefined,
  );

  const input = () => ({
    meshKey: key,
    pictures: JSON.stringify(printerDetails?.thumbnails ?? []),
    name: plate.parts[0]?.name ?? 'plate.stl',
    meshes,
    // The pictures the printer shows of the file, drawn as the plate is now.
    project: async () =>
      makeProject(
        plate.parts,
        await drawPictures(meshes, printerDetails?.thumbnails ?? []),
      ),
    storage,
    presets: selection,
    overrides,
  });

  // A choice the store did not keep still applies to this plate. It is gone
  // the next time the page opens, so the person is told.
  const unsaved = $derived(
    (remember.unsaved?.(PRINTER_KEY) ?? false) ||
      (remember.unsaved?.(choicesKey(printer?.id)) ?? false),
  );

  const choose = (next: string): void => {
    remember.write(PRINTER_KEY, next);
  };

  const checkQueue = (signal: AbortSignal): void => {
    if (queueTarget) void flow.checkQueue(queueTarget, signal);
  };

  /**
   * Changes this printer's stored choices. The change is made on what is
   * stored, which the store may not have read yet, so it names the fields it
   * sets rather than writing every one.
   */
  const changeChoices = (
    change: (base: PlateChoices) => PlateChoices,
  ): void => {
    remember.update(choicesKey(printer?.id), (stored) =>
      writeChoices(change(readChoices(stored))),
    );
  };

  const keep = (next: PlateChoices): void => {
    changeChoices(changeOf(choices, next));
  };

  /** Sets one setting, or gives the presets' value back with undefined. */
  const setSetting = (key: string, value: string | undefined): void => {
    keep({
      ...choices,
      changes: withChange(choices.changes, presetValues, key, value),
    });
  };

  const setSimple = (settings: PrintSettings): void => {
    let changes: Values = choices.changes;
    for (const [key, value] of Object.entries(simpleValues(settings)))
      changes = withChange(changes, presetValues, key, value);
    keep({ ...choices, changes });
  };

  /** The changes of the plate without those of one preset. */
  const withoutSection = (section: SettingSection): Values =>
    Object.fromEntries(
      Object.entries(choices.changes).filter(
        ([key]) => SETTINGS[key]?.section !== section,
      ),
    );

  const chosenOf = (section: SettingSection) =>
    section === 'print'
      ? { id: printId, base: printBase, own: ownPrint }
      : { id: filamentId, base: filamentBase, own: ownFilament };

  /** The changes a preset picked just now took off the plate. */
  let dropped = $state.raw<{
    printer: string | undefined;
    changes: Values;
  }>();

  /**
   * Picks a preset. The settings changed over the last preset of its kind go
   * with that preset, or they would hide what the new one is for. The page
   * says so and can put them back.
   */
  const pickPreset = (section: SettingSection, id: string): void => {
    if (id === chosenOf(section).id) return;
    const gone = sectionOf(choices.changes, section);
    dropped =
      Object.keys(gone).length > 0
        ? { printer: printer?.id, changes: gone }
        : undefined;
    keep({ ...choices, [section]: id, changes: withoutSection(section) });
  };

  /** Puts the changes the last picked preset took off back over it. */
  const restoreDropped = (): void => {
    if (!dropped) return;
    keep({ ...choices, changes: { ...choices.changes, ...dropped.changes } });
    dropped = undefined;
  };

  const saveAs = async (
    section: SettingSection,
    name: string,
  ): Promise<PresetRefusal | undefined> => {
    const chosen = chosenOf(section);
    if (!chosen.base) return 'name';
    const saved = await own.save(
      section,
      name,
      chosen.base,
      {
        ...sectionOf(chosen.own?.values ?? {}, section),
        ...sectionOf(choices.changes, section),
      },
      controller.signal,
    );
    if ('refused' in saved) return saved.refused;
    keep({
      ...choices,
      [section]: USER_PREFIX + saved.id,
      changes: withoutSection(section),
    });
    return undefined;
  };

  /** Why the last change of the person's own presets was not made. */
  let ownRefusal = $state<PresetRefusal>();
  const unavailable = $derived([
    ...own.unmoved.map((one) => ({ ...one, legacy: true })),
    ...own.list.flatMap(({ id, name, problem }) =>
      problem ? [{ id, name, reason: problem, legacy: false }] : [],
    ),
  ]);
  let removing = $state.raw<(typeof unavailable)[number]>();

  const presetChoiceKeys = (): string[] => [
    choicesKey(undefined),
    ...devices.map((device) => choicesKey(device.id)),
  ];

  const removeUnavailable = async (): Promise<void> => {
    const preset = removing;
    removing = undefined;
    if (!preset) return;
    const { signal } = controller;
    ownRefusal = await (preset.legacy
      ? own.discardLegacy(preset.id, signal, presetChoiceKeys())
      : own.remove(preset.id, signal));
  };

  const saveInto = async (section: SettingSection): Promise<void> => {
    const chosen = chosenOf(section);
    if (!chosen.own) return;
    ownRefusal = await own.update(
      chosen.own.id,
      { ...chosen.own.values, ...sectionOf(choices.changes, section) },
      controller.signal,
    );
    // The changes stay on the plate when the preset did not take them.
    if (!ownRefusal) keep({ ...choices, changes: withoutSection(section) });
  };

  // Why the server's presets could not be read. A fault of the person's own
  // presets is shown before it, so a missing slicer is told apart.
  const presetFault = $derived(
    presetStore.listFault ?? presetStore.faultFor(printerPreset, selection),
  );

  const ownFault = $derived.by(() => {
    if (ownRefusal)
      return {
        code: undefined,
        title: t('slicer.presets.unsaved'),
        detail: t(`slicer.presets.refused.${ownRefusal}`),
      };
    if (own.fault) return own.fault;
    if (own.dropped > 0)
      return {
        code: undefined,
        title: t('slicer.presets.dropped', { count: own.dropped }),
        detail: t('slicer.presets.droppedDetail'),
      };
    return own.unmoved.length > 0
      ? {
          code: undefined,
          title: t('slicer.presets.unmoved', { count: own.unmoved.length }),
          detail: undefined,
        }
      : undefined;
  });

  const removeOwn = async (section: SettingSection): Promise<void> => {
    const chosen = chosenOf(section);
    if (!chosen.own) return;
    ownRefusal = await own.remove(chosen.own.id, controller.signal);
    if (!ownRefusal) keep({ ...choices, [section]: chosen.base });
  };

  const backToVendor = (section: SettingSection): void => {
    const chosen = chosenOf(section);
    keep({
      ...choices,
      [section]: chosen.base,
      changes: withoutSection(section),
    });
  };

  const settingsSummary = $derived(
    [
      shownSimple.layer_height_mm === undefined
        ? undefined
        : `${String(shownSimple.layer_height_mm)} mm`,
      filaments.find((one) => one.id === filamentId)?.detail,
      shownSimple.infill_percent === undefined
        ? undefined
        : `${String(shownSimple.infill_percent)} %`,
    ]
      .filter(Boolean)
      .join(' · '),
  );

  /**
   * Reads files onto the plate as one batch, in the order given. A batch that
   * arrives while another is read waits for it, so every file is added. A
   * file that cannot be read is named in the faults, and the others are still
   * added. It ends with how many files the batch put on the plate.
   */
  const load = (
    files: readonly (Promise<File> | File)[],
    names: readonly string[] = [],
    anew = false,
  ): Promise<number> => {
    // They are awaited one after another, so one that fails while another is
    // read, or after the page closed, is answered here as well.
    for (const file of files) if (file instanceof Promise) file.catch(() => 0);
    if (batches === 0) {
      modelFaults = [];
      faultsOpen = false;
      notice = undefined;
    }
    batches += 1;
    batchCount += 1;
    const batch = batchCount;
    // A file is meshed at the tolerance shown when it was added.
    const atTolerance = tolerance;
    const read = reads.then(() =>
      readBatch(files, names, atTolerance, batch, anew),
    );
    reads = read.finally(() => {
      batches -= 1;
    });
    return read;
  };

  /** True once the workspace closed. A function, so each wait reads it anew. */
  const closed = (): boolean => controller.signal.aborted;

  /**
   * Puts back the plate this browser kept, with the person's changes, then
   * opens the model in Storage the page was opened on. The model is not read
   * again when the kept plate was opened on it, and the person is asked first
   * when the plate holds something else.
   */
  const openPlate = async (from: string | undefined): Promise<void> => {
    let kept;
    let readable = true;
    try {
      kept = await keeper?.reopen();
    } catch {
      readable = false;
      unkept = true;
    }
    if (closed()) {
      if (kept) freeParts(kept.parts);
      return;
    }
    if (kept && (from === undefined || kept.source === from)) {
      // A plate the person already changed refuses the kept one, and the
      // model is then not on it.
      sourceOpened = plate.reopen(kept.parts) && from !== undefined;
    } else if (from !== undefined) {
      // The kept plate comes back before the person is asked what the model
      // is for, so nothing they made is lost by opening another one.
      if (kept && kept.parts.length > 0 && plate.reopen(kept.parts))
        opening = { ref: from, name: nameOf(from) };
      else openSource(from);
    }
    reopened = readable;
  };

  const nameOf = (ref: string): string =>
    parseFileRef(ref)?.path.split('/').at(-1) ?? '';

  /** Models of Storage, named so that one that fails to read is named too. */
  const loadStored = (refs: readonly string[], anew = false): Promise<number> =>
    load(
      refs.map((ref) => api.read(ref, controller.signal)),
      refs.map(nameOf),
      anew,
    );

  /** Reads the model the page was opened on onto the plate, or a new one. */
  const openSource = (from: string, anew = false): void => {
    void loadStored([from], anew).then((added) => {
      if (!closed()) sourceOpened = added > 0;
    });
  };

  /** The model the person is asked about: to add it, or to start anew. */
  let opening = $state.raw<{ ref: string; name: string }>();

  const answerOpening = (anew: boolean): void => {
    const asked = opening;
    opening = undefined;
    if (asked) openSource(asked.ref, anew);
  };

  /**
   * `names` holds the name of a file that is not here yet, such as one read
   * from Storage, so a file that fails while it is read is still named. With
   * `anew` the first model that was read takes the place of the plate, which
   * stays as it is when none could be.
   */
  const readBatch = async (
    files: readonly (Promise<File> | File)[],
    names: readonly string[],
    atTolerance: number,
    batch: number,
    anew: boolean,
  ): Promise<number> => {
    let added = 0;
    const faults: string[] = [];
    const notes: { text: string; parts: readonly string[] }[] = [];
    for (const [at, file] of files.entries()) {
      // A batch that waited for another may start after the page closed.
      if (closed()) return added;
      let reading = true;
      let name = names[at] ?? '';
      stepUsed ||= isStep(name);
      try {
        const loaded = await file;
        if (closed()) return added;
        reading = false;
        name = loaded.name;
        stepUsed ||= isStep(loaded.name);
        // The workspace's signal stops a STEP worker when the page closes.
        const imported = await readMeshFile(loaded, {
          tolerance: atTolerance,
          signal: controller.signal,
        });
        if (closed()) {
          for (const part of imported.parts) part.geometry.dispose();
          return added;
        }
        const replaces = anew && added === 0 && plate.parts.length > 0;
        if (replaces) {
          // Taken off as one step, so Undo brings the last plate back.
          plate.selectAll();
          plate.remove();
        }
        if (plate.add(imported, loaded.name)) {
          if (replaces) plate.undo();
          faults.push(
            t('slicer.plate.fileFault', {
              file: loaded.name,
              reason: t('slicer.plate.notice.tooManyTriangles', plateLimit),
            }),
          );
          continue;
        }
        added += 1;
        // The plate selects exactly the parts it has just added.
        const parts = plate.selected;
        if (loaded.name.toLowerCase().endsWith('.3mf'))
          notes.push({
            text: t('slicer.plate.fileFault', {
              file: loaded.name,
              reason: t('slicer.prepare.geometryOnly'),
            }),
            parts,
          });
        if (imported.bodies !== undefined && imported.bodies > 1)
          notes.push({
            text: t('slicer.plate.fileFault', {
              file: loaded.name,
              reason: t('slicer.prepare.bodies', { count: imported.bodies }),
            }),
            parts,
          });
        if (plate.mirrorDropped > 0)
          notes.push({
            text: t('slicer.plate.fileFault', {
              file: loaded.name,
              reason: t('slicer.prepare.paintMirrored', {
                count: plate.mirrorDropped,
              }),
            }),
            parts,
          });
      } catch (error) {
        if (closed()) return added;
        const reason = reasonOf(error, reading, name);
        faults.push(
          name ? t('slicer.plate.fileFault', { file: name, reason }) : reason,
        );
      }
    }
    if (faults.length > 0) modelFaults = [...modelFaults, ...faults];
    importNotes = [
      ...importNotes.filter((note) => note.batch !== batch),
      ...notes.map((note) => ({ ...note, batch, id: (noteCount += 1) })),
    ];
    return added;
  };

  const isStep = (name: string): boolean => /\.(?:step|stp)$/iu.test(name);

  /** The plate's triangle limit, as the notices that name it take it. */
  const plateLimit = { count: formatNumber(MAX_PLATE_TRIANGLES) };

  const reasonOf = (error: unknown, reading: boolean, name: string): string => {
    if (error instanceof StepError)
      return error.reason === 'empty'
        ? t('slicer.prepare.noSolids')
        : t('slicer.prepare.badStep', { reason: error.message });
    if (error instanceof StepMeshLimitError)
      return t(
        error.reason === 'time'
          ? 'slicer.prepare.tooSlow'
          : 'slicer.prepare.tooDense',
        { count: formatNumber(MAX_TRIANGLES) },
      );
    return t(importFaultKey(error, reading), {
      ...(error instanceof ModelReadError && error.format
        ? { format: error.format }
        : {}),
      // A limit names the bound of this file's own format.
      size: formatBytes(maxBytesOf(name)),
      count: formatNumber(maxTrianglesOf(name)),
    });
  };

  /**
   * Takes each valid value as it is typed, so a file dropped while the field
   * still has focus is meshed at what the field shows.
   */
  const typeTolerance = (event: Event): void => {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const input = event.currentTarget;
    if (Number.isFinite(input.valueAsNumber) && input.validity.valid)
      tolerance = input.valueAsNumber;
  };

  /** Puts the value in use back when the field is left with an invalid one. */
  const changeTolerance = (event: Event): void => {
    typeTolerance(event);
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const input = event.currentTarget;
    if (!(Number.isFinite(input.valueAsNumber) && input.validity.valid))
      input.value = String(tolerance);
  };

  /**
   * Closes the alert and puts focus on Add, the control a person most likely
   * wants next, or on the plate while Add is disabled.
   */
  const dismissFaults = (): void => {
    modelFaults = [];
    faultsOpen = false;
    const add = root?.querySelector('[data-part="plate-add"]');
    if (add instanceof HTMLButtonElement && !add.disabled) add.focus();
    else plateArea?.focus();
  };

  /** Looks straight down at the bed, or from an angle. */
  const look = (down: boolean): void => {
    top = down;
    scene?.view(down);
  };

  /** The dialog that adds models from Storage is open. */
  let choosing = $state(false);

  const browse = (): void => {
    document.getElementById(`${id}-model`)?.click();
  };

  const pick = (event: Event): void => {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = '';
    if (files.length > 0) void load(files);
  };

  const droppedFiles = (event: DragEvent): void => {
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length > 0) void load(files);
  };

  const arrangeParts = (scope: 'all' | 'selection', turn: boolean): void => {
    const count = scope === 'all' ? plate.parts.length : plate.selected.length;
    const unplaced = plate.arrange(scope, turn);
    notice = unplaced
      ? { key: 'slicer.plate.notice.unplaced', params: { count: unplaced } }
      : { key: 'slicer.plate.notice.arranged', params: { count } };
  };

  /** Cuts the object being edited where the Cut tool's plane stands. */
  const cut = (): void => {
    const part = transformed;
    if (!part) return;
    const outcome = plate.cut(
      part.id,
      cutPlane.planeFor(part),
      cutPlane.keep,
      cutPlane.layAbove,
    );
    if (outcome.kind === 'refused')
      notice = {
        key:
          outcome.reason === 'tooManyTriangles'
            ? 'slicer.plate.notice.tooManyTriangles'
            : `slicer.plate.notice.cutRefused.${outcome.reason}`,
        params: outcome.reason === 'tooManyTriangles' ? plateLimit : {},
      };
    else if (outcome.unpainted > 0)
      notice = {
        key: 'slicer.plate.notice.cutUnpainted',
        params: { count: outcome.unpainted },
      };
    else
      notice = {
        key: 'slicer.plate.notice.cut',
        params: { count: outcome.parts.length },
      };
  };

  const split = (into: SplitInto): void => {
    const [id] = plate.selected;
    if (id === undefined || plate.selected.length !== 1) return;
    const count = plate.split(id, into);
    notice =
      count < 2
        ? { key: 'slicer.plate.notice.onePiece', params: {} }
        : {
            key:
              into === 'objects'
                ? 'slicer.plate.notice.splitObjects'
                : 'slicer.plate.notice.splitParts',
            params: { count },
          };
  };

  const copy = (): void => {
    const added = plate.copy();
    if (added === 'noRoom')
      notice = { key: 'slicer.plate.notice.noRoom', params: {} };
    else if (added === 'tooManyTriangles')
      notice = {
        key: 'slicer.plate.notice.tooManyTriangles',
        params: plateLimit,
      };
    else if (added > 0)
      notice = { key: 'slicer.plate.notice.copied', params: { count: added } };
  };

  /**
   * The plate as it was when the page was left. A print asked for before
   * goes on with it, since nobody can change that plate any more.
   */
  let left = $state.raw<SendSnapshot>();

  /** The plate and the printer as a send depends on them, read when asked. */
  const now = (): SendSnapshot => {
    const at = left
      ? printerChoicesOf(devices).find((one) => one.id === left?.printer)
      : printer;
    const takes = printerBlockOf(at, flow.queueBlock(at?.id)) === undefined;
    if (left)
      return {
        ...left,
        printer: at?.id,
        state: at?.state,
        action: actionFor(at),
        sendable: left.sendable && takes,
      };
    return {
      plate: JSON.stringify([signature, bed, at?.bed]),
      printer: at?.id,
      state: at?.state,
      action: decision.action,
      sendable: plate.printable && takes,
      importing: loading,
    };
  };

  /** The printer the person is asked about, whose last print has ended. */
  let clearing = $state.raw<{ id: string; name: string }>();

  const print = async (clear = false): Promise<void> => {
    notice = undefined;
    if (decision.block !== undefined || !printer) return;
    if (!clear && bedOccupied(printer)) {
      clearing = { id: printer.id, name: printer.name };
      return;
    }
    // Keep the chosen printer when live updates reorder the list.
    if (printerChoice !== printer.id) choose(printer.id);
    const { id: to, name } = printer;
    const queued = decision.action === 'queue';
    sent = undefined;
    sendingTo = { id: to, name };
    const sending = queued
      ? flow.enqueue(input(), printer, now)
      : flow.print(input(), printer, now);
    holdTab(sending);
    const ok = await sending;
    if (left) {
      report(ok, queued, { id: to, name });
      return;
    }
    if (!ok) return;
    sent = { id: to, name, queued };
    showPreview();
  };

  /** Where the plate was sent, for the card that leads to the printer. */
  let sent = $state.raw<{ id: string; name: string; queued: boolean }>();
  /** The printer the plate is on its way to. */
  let sendingTo: { id: string; name: string } | undefined;
  /** The toast of a print that goes on after the page was left. */
  let leaving: string | number | undefined;
  /** The person took that print back. */
  let withdrawn = false;

  /**
   * Says, on whatever page the person is now, that the print goes on, with a
   * way to stop it for as long as nothing has reached the printer.
   */
  const sayLeaving = (): void => {
    leaving = toast.loading(
      t('slicer.sent.leaving', { printer: sendingTo?.name ?? '' }),
      {
        description: t('slicer.sent.leavingNote'),
        action: {
          label: t('slicer.sent.stop'),
          onClick: (event) => {
            // The toast stays until the print has stopped, or has started.
            event.preventDefault();
            flow.withdraw(() => {
              withdrawn = true;
              work.abort();
            });
          },
        },
      },
    );
  };

  /** Says what became of a print once its page was left. */
  const report = (
    ok: boolean,
    queued: boolean,
    to: { id: string; name: string },
  ): void => {
    if (leaving !== undefined) toast.dismiss(leaving);
    // Whoever signs in next is told nothing about this person's print.
    if (signedIn?.aborted) return;
    if (ok) {
      const done = queued
        ? 'slicer.plate.notice.queued'
        : 'slicer.plate.notice.printing';
      toast.success(t(done, { printer: to.name }), {
        action: {
          label: t(queued ? 'slicer.sent.open' : 'slicer.sent.watch'),
          onClick: () => {
            goTo(printerHref(to.id));
          },
        },
      });
    } else {
      const say = withdrawn ? toast.info : toast.error;
      const why = flow.notice;
      const description =
        flowFault?.title ?? (why ? t(why.key, why.params) : undefined);
      say(
        t('slicer.sent.stopped', { printer: to.name }),
        description === undefined ? {} : { description },
      );
    }
    work.abort();
  };

  const sliceOnly = async (): Promise<void> => {
    notice = undefined;
    if (canSlice && (await flow.slice(input()))) showPreview();
  };

  const AUTO_SLICE_KEY = 'plate.autoSlice';
  const autoSliceOn = $derived(remember.read(AUTO_SLICE_KEY) === 'on');
  // Slices the plate on its own once it stops changing. It shows nothing by
  // itself: the Print button gains the time, and Preview the slice.
  const auto = new AutoSlice(flow, () => {
    if (canSlice) void flow.slice(input(), { quiet: true });
  });
  // The timer is the side effect. It reads the plate, the flow and the
  // switch, so each change to any of them starts the wait again.
  $effect(() => {
    auto.update({ enabled: autoSliceOn, signature, canSlice });
  });

  const saveStl = async (): Promise<void> => {
    notice = undefined;
    if (plate.parts.length > 0 && storage) await flow.save(input());
  };

  const download = async (): Promise<void> => {
    notice = undefined;
    if (!canSlice) return;
    const before = flow.latest;
    const file = await flow.download(input());
    // A download of a changed plate slices it again, and Preview shows that
    // slice even when the download itself fails.
    if (view === 'preview' && flow.latest !== before) showPreview();
    if (!file) return;
    const href = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = href;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(href);
  };

  const attach = (canvas: HTMLCanvasElement): (() => void) | undefined => {
    try {
      const made = plateScene(canvas, {
        press: (part, additive) => {
          plate.press(part, additive);
        },
        pressModifier: (ref) => {
          plate.pressModifier(ref.part, ref.modifier);
        },
        dragStart: (modifier) => {
          plate.beginMove(modifier);
        },
        drag: (dx, dy) => {
          plate.moveBy(dx, dy);
        },
        dragEnd: () => {
          plate.endMove();
        },
        layFlat: (part, face) => {
          plate.layFlat(part, face);
        },
        paint: painting,
        transformStart: () => {
          plate.beginMove();
        },
        transform: (change) => {
          plate.transformBy(change);
        },
        transformEnd: () => {
          plate.endMove();
        },
        measure: (feature) => {
          measure.pick(feature, plate.revision);
        },
        cutHeight: (height) => {
          if (transformed) cutPlane.setHeight(transformed, height);
        },
      });
      scene = made;
      return () => {
        made.dispose();
      };
    } catch {
      webglFailed = true;
      return undefined;
    }
  };

  /** A key typed into a field, a menu or a dialog is not the plate's. */
  const typing = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    target.closest(
      'input, textarea, select, [contenteditable], [role="menu"], [role="dialog"], [role="listbox"]',
    ) !== null;

  const keyed = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || typing(event.target)) return;
    // The plate's keys change the plate, which the Preview does not show.
    if (view === 'preview') return;
    const onPage =
      event.target === document.body ||
      (event.target instanceof Node && root?.contains(event.target) === true);
    if (!onPage) return;
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (command && key === 'z' && !event.shiftKey) {
      event.preventDefault();
      plate.undo();
    } else if (command && ((key === 'z' && event.shiftKey) || key === 'y')) {
      event.preventDefault();
      plate.redo();
    } else if (command || event.altKey) {
      return;
    } else if (event.key === 'r' || event.key === 'R') {
      plate.rotate();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      plate.remove();
    } else if (event.key === 'Escape') {
      if (plate.mode !== 'move') plate.mode = 'move';
      else plate.clearSelection();
    }
  };

  $effect(() => {
    if (bed) scene?.bed(bed);
  });

  // The bed is certain once the presets were read, or could not be: until
  // then a preset may still make it smaller. The plate then fits its parts to
  // the bed, and again when another printer brings another one.
  const bedCertain = $derived(
    presetStore.list !== undefined || presetStore.listFault !== undefined,
  );
  $effect(() => {
    if (!bed || !bedCertain) return;
    untrack(() => {
      plate.settle();
    });
  });

  $effect(() => {
    const outside = plate.outside;
    const selected = plate.selected;
    const hidden = plate.hidden;
    const chosen = plate.modifier;
    const paintMode = plate.mode === 'paint';
    const tool = brush.tool;
    const overhangs = paintMode && tool === 'supports' && brush.overhangs;
    layers.keep(new Set(plate.parts.map((part) => part.id)));
    if (!overhangs) layers.dropOverhangs();
    scene?.parts(
      plate.parts.map((part) => ({
        ...(paintMode ? { paint: layers.paintOf(part, tool) } : {}),
        ...(overhangs
          ? { overhang: layers.overhangOf(part, thresholdOf(part.settings)) }
          : {}),
        id: part.id,
        geometry: part.geometry,
        matrix: worldMatrix(part),
        rect: footprintOf(part),
        selected: selected.includes(part.id),
        outside: outside.includes(part.id),
        hidden: hidden.includes(part.id),
        modifiers: part.modifiers.map((modifier) => ({
          id: modifier.id,
          type: modifier.type,
          geometry: modifier.geometry,
          matrix: modifierMatrix(part, modifier),
          selected: chosen?.part === part.id && chosen.modifier === modifier.id,
        })),
      })),
    );
  });

  $effect(() => {
    scene?.mode(plate.mode);
  });

  /**
   * The one object the tools change: the object being edited while
   * it alone is selected, no modifier of it is, and the view shows it.
   */
  const transformed = $derived.by(() => {
    if (view !== 'prepare' || plate.modifier || plate.selected.length !== 1)
      return undefined;
    const part = plate.parts.find((one) => one.id === plate.editing);
    return part && !plate.hidden.includes(part.id) ? part : undefined;
  });
  const gizmoMode = $derived(
    plate.mode === 'move' || plate.mode === 'rotate' || plate.mode === 'scale'
      ? plate.mode
      : undefined,
  );

  /** The tool whose values stand beside the tools, when it has any to show. */
  const toolShown = $derived.by(() => {
    const { mode } = plate;
    if (view !== 'prepare' || plate.parts.length === 0) return undefined;
    if (mode === 'measure' || mode === 'paint') return mode;
    if (mode === 'layflat') return undefined;
    // One scale is typed for several selected objects at once.
    if (mode === 'scale' && !plate.modifier && plate.selected.length > 1)
      return mode;
    return transformed ? mode : undefined;
  });

  $effect(() => {
    const part = transformed;
    if (plate.mode !== 'cut' || !part) {
      scene?.cut(undefined);
      return;
    }
    const across = Math.hypot(part.size.halfX * 2, part.size.halfY * 2);
    scene?.cut({
      centre: new Vector3(part.x, part.y, cutPlane.heightFor(part)),
      normal: cutPlane.normal,
      size: Math.max(across, part.size.height) * 1.2,
    });
  });

  $effect(() => {
    scene?.picks(
      view === 'prepare' && plate.mode === 'measure'
        ? measure.picksAt(plate.revision)
        : [],
    );
  });

  $effect(() => {
    scene?.gizmo(
      transformed && gizmoMode
        ? { mode: gizmoMode, ...gizmoFrame(transformed) }
        : undefined,
    );
  });

  $effect(() => {
    scene?.brush({ kind: brush.cursor, radius: brush.radius });
  });

  // A plate under 40 rem, a phone's width, gets the compact tools. From 56
  // rem on, the container size the layout switches at (@4xl), the settings
  // stand beside it.
  $effect(() => {
    if (!root) return;
    const element = root;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const measured = (): void => {
      narrow = element.clientWidth < 40 * rem;
      wide = element.clientWidth >= 56 * rem;
    };
    // Read before the first picture, so nothing opens or moves after it.
    measured();
    const observer = new ResizeObserver(measured);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  });

  /** Closes the settings drawer and gives the focus back to its toggle. */
  const closeDrawer = (): void => {
    openDrawer(false);
    drawerFocus = false;
    const toggle = root?.querySelector('[data-part="settings-toggle"]');
    if (toggle instanceof HTMLElement) toggle.focus();
  };

  $effect(() => {
    // A listener on the window, because the keys reach the body when nothing
    // on the page has focus. It ends with the workspace.
    window.addEventListener('keydown', keyed);
    return () => {
      window.removeEventListener('keydown', keyed);
    };
  });

  onMount(() => {
    const { signal } = controller;
    void presetStore.load(signal);
    void own.load(signal, presetChoiceKeys());
    // A phone's plate stays in view until a tool's values are asked for.
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    transformOpen = (root?.clientWidth ?? 0) >= 40 * rem;
    const from = source;
    void api
      .destinations(signal)
      .then((values) => {
        if (signal.aborted) return;
        destinations = values;
        const candidate = from && parseFileRef(from)?.storage;
        if (
          candidate &&
          !choices.storage &&
          values.some((one) => one.name === candidate)
        )
          // A storage stored for this printer, once read, stays.
          changeChoices((base) =>
            base.storage ? base : { ...base, storage: candidate },
          );
      })
      .catch((error: unknown) => {
        if (!signal.aborted) destinationFault = describeFault(error);
      });

    void openPlate(from);
    // A reload right after a change still keeps it.
    const flush = (): void => {
      void keeper?.flush();
    };
    window.addEventListener('pagehide', flush);

    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
      controller.abort();
      // A print asked for goes on with the plate as it is now. Anything else
      // the flow does was for this page, and ends with it.
      if (flow.sending) {
        left = now();
        sayLeaving();
      } else work.abort();
      preview.dispose();
      importNotes = [];
      endLive();
      auto.dispose();
      layers.dispose();
      plate.dispose();
    };
  });

  const noticeText = $derived.by(() => {
    // The card says where the plate went, and more, until it is dismissed.
    const said =
      flow.notice?.key === 'slicer.plate.notice.printing' ||
      flow.notice?.key === 'slicer.plate.notice.queued';
    const shown = said ? notice : (flow.notice ?? notice);
    return shown && t(shown.key, shown.params);
  });
  const blocked = $derived.by(() => {
    const { block } = decision;
    if (!block || (block === 'busy' && flow.busy)) return undefined;
    return t(
      block === 'queueInstall' && sliced
        ? 'slicer.plate.blocked.queueInstallSliced'
        : `slicer.plate.blocked.${block}`,
    );
  });
</script>

<div
  bind:this={root}
  class="workspace @container/plate grid min-w-0 bg-background"
  data-part="prepare-panel"
>
  <PlateToolbar
    {plate}
    {top}
    adding={loading}
    {links}
    {t}
    onAdd={browse}
    onAddStored={() => {
      choosing = true;
    }}
    onView={look}
    editing={view === 'prepare'}
    {narrow}
  >
    {#snippet leading()}
      <WorkspaceMode
        {view}
        available={flow.latest !== undefined}
        {stale}
        {t}
        onChange={(next: WorkspaceView) => {
          if (next === 'preview') showPreview();
          else view = 'prepare';
        }}
      />
      {#if view === 'prepare'}
        <Button
          variant="ghost"
          size="md"
          class={{ 'px-2.5!': narrow }}
          aria-expanded={objectsOpen}
          aria-controls="{id}-objects"
          data-part="objects-toggle"
          onclick={() => {
            openObjects(!objectsOpen);
          }}
        >
          <ListTree aria-hidden="true" />
          <span class="@max-4xl/plate:sr-only"
            >{t('slicer.objects.toggle')}</span
          >
          {#if plate.parts.length > 0}
            <span class="font-mono text-xs">{plate.parts.length}</span>
          {/if}
        </Button>
      {/if}
    {/snippet}
    {#snippet trailing()}
      {#if stepUsed}
        <div
          class={[
            'flex items-center gap-2',
            narrow && 'basis-full justify-end',
          ]}
          data-part="step-tolerance"
        >
          <Label for="{id}-tolerance"
            ><span class="whitespace-nowrap"
              >{t('slicer.prepare.tolerance')}</span
            ></Label
          >
          <!-- The input fills its box, so the box sets its width. -->
          <div class="w-20">
            <Input
              id="{id}-tolerance"
              type="number"
              min="0.001"
              max="1"
              step="any"
              aria-describedby="{id}-tolerance-note"
              value={tolerance}
              oninput={typeTolerance}
              onchange={changeTolerance}
            />
          </div>
          <span
            id="{id}-tolerance-note"
            class="text-xs whitespace-nowrap text-muted-foreground @max-7xl/plate:sr-only"
            >{t('slicer.prepare.toleranceNote')}</span
          >
        </div>
      {/if}
      <PrinterPicker
        {printers}
        chosen={printer?.id}
        {narrow}
        {t}
        onChoose={choose}
      />
      {#key loadKey}
        <SettingsToggle
          open={drawerOpen}
          controls="{id}-settings"
          summary={settingsSummary}
          {t}
          onToggle={() => {
            if (drawerOpen) closeDrawer();
            else {
              drawerFocus = true;
              openDrawer(true);
            }
          }}
          onLoad={loadPresets}
        />
      {/key}
    {/snippet}
  </PlateToolbar>

  <Input
    id="{id}-model"
    type="file"
    accept={ACCEPT}
    multiple
    class="hidden"
    onchange={pick}
  />

  <div class="stage min-h-0 min-w-0" data-narrow={narrow}>
    <!-- The box of the tools stays while the Preview is on show, so the view
         after it keeps its place in the layout. -->
    <div class="grid min-h-0 min-w-0 shrink-0">
      {#if view === 'prepare'}
        <PlateTools
          {plate}
          {brush}
          {top}
          {narrow}
          {t}
          onView={look}
          onArrange={arrangeParts}
          onCopy={copy}
          onSplit={split}
        />
      {/if}
    </div>
    <div class="relative flex min-h-0 min-w-0 flex-1">
      {#if view === 'prepare' && objectsOpen}
        <aside
          id="{id}-objects"
          class="objects absolute inset-y-0 start-0 z-10 grid min-h-0 w-80 max-w-full border-e border-border bg-card @4xl/plate:static"
          aria-label={t('slicer.objects.title')}
        >
          <ObjectList {plate} {t} />
          <ObjectSettings {plate} profile={shownSimple} {t} />
        </aside>
      {/if}
      <div
        bind:this={plateArea}
        class="plate-area relative min-h-0 min-w-0 flex-1 overflow-hidden bg-muted/50"
        tabindex="-1"
        role="region"
        aria-label={t('slicer.prepare.plate')}
        ondragover={(event) => {
          event.preventDefault();
        }}
        ondrop={droppedFiles}
      >
        <canvas
          class="absolute inset-0 size-full touch-none"
          aria-label={t('slicer.prepare.view')}
          data-mode={plate.mode}
          {@attach attach}
        ></canvas>

        {#if view === 'preview'}
          <div class="absolute inset-0">
            <SlicePreview
              {preview}
              {bed}
              {top}
              {meshes}
              {stale}
              reslicing={flow.busy}
              {t}
              onReslice={() => void sliceOnly()}
            />
          </div>
        {/if}

        {#if view === 'prepare' && (loading || plate.parts.length === 0 || webglFailed)}
          <div
            class="pointer-events-none absolute inset-0 grid place-items-center p-3"
          >
            <div
              class="grid max-w-80 place-items-center gap-3 border border-border bg-card p-5 text-center text-sm"
            >
              <FileUp class="size-6 text-muted-foreground" aria-hidden="true" />
              <div class="grid gap-1" aria-live="polite">
                {#if loading}
                  <p>{t('slicer.prepare.reading')}</p>
                {:else if webglFailed}
                  <p>{t('slicer.prepare.noWebGL')}</p>
                {:else}
                  <p class="text-base font-semibold">
                    {t('slicer.prepare.start')}
                  </p>
                  <p class="text-muted-foreground">
                    {t('slicer.prepare.drop')}
                  </p>
                {/if}
              </div>
              {#if !loading && plate.parts.length === 0}
                <div
                  class="pointer-events-auto flex flex-wrap justify-center gap-2"
                >
                  <Button size="md" onclick={browse}
                    >{t('slicer.plate.chooseFiles')}</Button
                  >
                  <Button
                    size="md"
                    variant="secondary"
                    onclick={() => {
                      choosing = true;
                    }}>{t('slicer.plate.addFromStorage')}</Button
                  >
                </div>
              {/if}
            </div>
          </div>
        {/if}

        <!-- What the tool in use is set to stands beside the tools, and the
           alerts take the rest of the row, so neither covers the other. On a
           narrow plate they are one column, the alerts first. -->
        <div
          class="over pointer-events-none absolute inset-3 grid content-start items-start gap-3"
        >
          {#if toolShown}
            <div
              class="tool-panel pointer-events-auto max-w-full min-w-0 justify-self-start overflow-y-auto"
              data-part="tool-panel"
            >
              {#if toolShown === 'measure'}
                <MeasurePanel {plate} {measure} {t} />
              {:else if toolShown === 'cut'}
                <CutPanel {plate} plane={cutPlane} {t} onCut={cut} />
              {:else if toolShown === 'paint'}
                <PaintPanel
                  {brush}
                  canClear={plate.hasPaint(brush.tool)}
                  threshold={shownThreshold}
                  {t}
                  onClear={() => {
                    plate.clearPaint(brush.tool);
                  }}
                />
              {:else}
                <TransformPanel
                  {plate}
                  tool={toolShown}
                  open={transformOpen}
                  {t}
                  onToggle={() => {
                    transformOpen = !transformOpen;
                  }}
                />
              {/if}
            </div>
          {/if}
          <div
            class="faults pointer-events-auto grid min-w-0 gap-2 empty:hidden"
          >
            <FaultAlert fault={destinationFault} />
            <FaultAlert fault={flowFault} />
            {#if unsaved}
              <div data-part="choices-unsaved">
                <FaultAlert
                  fault={{
                    code: undefined,
                    title: t('slicer.prepare.choicesUnsaved'),
                    detail: t('slicer.prepare.choicesUnsavedDetail'),
                  }}
                />
              </div>
            {/if}
            {#if modelFaults.length > 0}
              <!-- Every file a batch could not add is one line of one alert. The
             alert opens as its title alone, so a large batch still leaves
             the plate in view, and Show opens the list. -->
              <Alert variant="destructive" data-part="file-faults">
                <TriangleAlert aria-hidden="true" />
                <div class="col-start-2 flex min-w-0 items-center gap-2">
                  <AlertTitle class="min-w-0 flex-1"
                    >{t('slicer.plate.faults.title', {
                      count: modelFaults.length,
                    })}</AlertTitle
                  >
                  {#if modelFaults.length > 1}
                    <Button
                      variant="link"
                      size="compact"
                      aria-expanded={faultsOpen}
                      aria-controls="{id}-faults"
                      onclick={() => {
                        faultsOpen = !faultsOpen;
                      }}
                      >{t(
                        faultsOpen
                          ? 'slicer.plate.faults.hide'
                          : 'slicer.plate.faults.show',
                      )}</Button
                    >
                  {/if}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    label={t('slicer.plate.faults.dismiss')}
                    onclick={dismissFaults}><X /></Button
                  >
                </div>
                <AlertDescription id="{id}-faults" hidden={!faultsShown}>
                  <!-- The list scrolls, so it is a region in the tab order: WebKit
                 does not put a scrolling box there by itself, and a reason
                 below the fold could not be reached by keyboard. -->
                  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                  <div
                    class="fault-list w-full min-w-0 overflow-y-auto rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    role="region"
                    tabindex="0"
                    aria-label={t('slicer.plate.faults.list')}
                  >
                    <ul class="grid min-w-0 gap-1">
                      {#each modelFaults as fault, at (at)}
                        <li class="min-w-0 wrap-anywhere">{fault}</li>
                      {/each}
                    </ul>
                  </div>
                </AlertDescription>
              </Alert>
            {/if}
          </div>
        </div>

        <div
          class="notes pointer-events-none absolute inset-x-3 bottom-3 flex justify-center"
          data-view={view}
          role="status"
          aria-live="polite"
        >
          <div
            class="grid max-w-full min-w-0 justify-items-center gap-1 wrap-anywhere"
          >
            {#each shownNotes as note (note.id)}
              <p
                class="flex items-center gap-1 border-s-2 border-primary bg-card py-0.5 ps-3 pe-0.5 text-sm text-foreground"
                data-part="plate-notice"
              >
                <span>{note.text}</span>
                <Button
                  class="pointer-events-auto"
                  variant="ghost"
                  size="icon-sm"
                  label={t('slicer.plate.dismissNote')}
                  onclick={() => {
                    dismiss(note.id);
                  }}><X /></Button
                >
              </p>
            {/each}
            {#if sent}
              {@const to = sent}
              <PrintCard
                printer={printers.find((one) => one.id === to.id)}
                name={to.name}
                queued={to.queued}
                {t}
                onClose={() => {
                  sent = undefined;
                }}
              />
            {/if}
            {#if noticeText}
              <p
                class="border-s-2 border-primary bg-card px-3 py-1.5 text-sm text-foreground"
                data-part="plate-notice"
              >
                {noticeText}
              </p>
            {/if}
            {#if unkept}
              <p
                class="border-s-2 border-primary bg-card px-3 py-1.5 text-sm text-foreground"
                data-part="plate-notice"
              >
                {t('slicer.plate.notice.notKept')}
              </p>
            {/if}
          </div>
        </div>
      </div>
      {#if drawerOpen}
        <SettingsDrawer
          id="{id}-settings"
          {mode}
          {values}
          {modified}
          extruders={printerDetails?.extruders ?? 1}
          {narrow}
          focus={drawerFocus}
          {t}
          onMode={(next: DrawerMode) => {
            remember.write(MODE_KEY, next);
          }}
          onChange={setSetting}
          onResetAll={() => {
            // Every change goes, including one stored but not read yet.
            changeChoices((base) => ({ ...base, changes: {} }));
          }}
          onClose={closeDrawer}
        >
          {#snippet presets()}
            <PresetPickers
              printers={printerPresets}
              chosenPrinter={choices.printer}
              {autoPrinter}
              {prints}
              print={printId}
              {filaments}
              filament={filamentId}
              loading={presetStore.loadingFor(printerPreset)}
              noSlicer={presetFault?.code === NO_SLICER}
              fault={ownFault ?? presetFault}
              {t}
              onPrinter={(next: string | undefined) => {
                keep({ ...choices, printer: next });
              }}
              onPrint={(next: string) => {
                pickPreset('print', next);
              }}
              onFilament={(next: string) => {
                pickPreset('filament', next);
              }}
            >
              {#snippet actions(section: SettingSection)}
                {@const chosen = chosenOf(section)}
                <PresetActions
                  {section}
                  ownName={chosen.own?.name}
                  changed={Object.keys(sectionOf(choices.changes, section))
                    .length}
                  {t}
                  onSaveAs={(name: string) => saveAs(section, name)}
                  onSave={() => {
                    void saveInto(section);
                  }}
                  onRename={(name: string) =>
                    chosen.own
                      ? own.rename(chosen.own.id, name, controller.signal)
                      : Promise.resolve('name' as const)}
                  onDelete={() => {
                    void removeOwn(section);
                  }}
                  onReset={() => {
                    backToVendor(section);
                  }}
                />
              {/snippet}
            </PresetPickers>
            {#if dropped && dropped.printer === printer?.id}
              <p
                class="flex items-center justify-between gap-2 border-s-2 border-primary ps-3 text-sm"
                role="status"
                data-part="dropped-changes"
              >
                <span
                  >{t('slicer.presets.droppedChanges', {
                    count: Object.keys(dropped.changes).length,
                  })}</span
                >
                <Button variant="secondary" size="sm" onclick={restoreDropped}
                  >{t('slicer.presets.restoreChanges')}</Button
                >
              </p>
            {/if}
            {#if unavailable.length > 0}
              <Collapsible>
                <CollapsibleTrigger variant="row">
                  {t('slicer.presets.manageUnavailable')}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul class="grid gap-2 pt-2">
                    {#each unavailable as preset (String(preset.legacy) + preset.id)}
                      <li class="flex items-start justify-between gap-2">
                        <div class="min-w-0 text-sm wrap-break-word">
                          <p>{preset.name}</p>
                          <p class="text-xs text-muted-foreground">
                            {preset.reason}
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label={t('slicer.presets.deleteTitle', {
                            name: preset.name,
                          })}
                          onclick={() => {
                            removing = preset;
                          }}>{t('slicer.presets.delete')}</Button
                        >
                      </li>
                    {/each}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            {/if}
            <ConfirmDialog
              open={removing !== undefined}
              onOpenChange={(open: boolean) => {
                if (!open) removing = undefined;
              }}
              title={t('slicer.presets.deleteTitle', {
                name: removing?.name ?? '',
              })}
              description={t('slicer.presets.deleteDescription')}
              confirmLabel={t('slicer.presets.delete')}
              onConfirm={() => {
                void removeUnavailable();
              }}
            />
          {/snippet}
          {#snippet simple()}
            <SimpleSettings
              shown={shownSimple}
              nozzleMM={printerDetails?.nozzle_mm}
              presetBrimMM={simpleOf(presetValues).brim_width_mm}
              {destinations}
              storage={destination}
              {t}
              onChange={setSimple}
              onStorage={(name: string) => {
                keep({ ...choices, storage: name });
              }}
            />
          {/snippet}
        </SettingsDrawer>
      {/if}
    </div>
  </div>

  <PlateStatus
    parts={plate.parts.length}
    selected={plate.selected.length}
    {selectedName}
    {bed}
    printerName={printer?.name}
    {waiting}
    {blocked}
    warning={plate.overlapping.length > 0
      ? t('slicer.plate.overlap', { count: plate.overlapping.length })
      : undefined}
    blockedId="{id}-blocked"
    summary={view === 'preview' ? stats : undefined}
    progress={flow.slicing ? slicing : undefined}
    {t}
  >
    {#snippet actions()}
      <div class="flex items-stretch gap-2 @max-2xl/plate:w-full">
        <SliceButton
          step={flow.acting === 'slice' ? flow.step : 'idle'}
          sliced={sliced !== undefined}
          {canSlice}
          describedBy="{id}-blocked"
          {t}
          onSlice={() => void sliceOnly()}
        />
        {#key queueTarget}
          <PrintButton
            {decision}
            estimate={sliced?.result?.estimated_seconds}
            step={flow.acting === 'slice' ? 'idle' : flow.step}
            primary={sliced !== undefined}
            {canSlice}
            canSave={plate.parts.length > 0 &&
              destination?.takes.stl === true &&
              !flow.busy}
            autoSlice={autoSliceOn}
            onAutoSlice={(on: boolean) => {
              remember.write(AUTO_SLICE_KEY, on ? 'on' : 'off');
            }}
            describedBy="{id}-blocked"
            {t}
            onCheckQueue={checkQueue}
            onPrint={() => void print()}
            onDownload={() => void download()}
            onSaveStl={() => void saveStl()}
          />
        {/key}
      </div>
    {/snippet}
  </PlateStatus>

  {#if choosing}
    <StoragePicker
      {api}
      {t}
      onAdd={(refs: string[]) => {
        choosing = false;
        void loadStored(refs);
      }}
      onClose={() => {
        choosing = false;
      }}
    />
  {/if}

  {#if opening}
    <OpenDialog
      name={opening.name}
      parts={plate.parts.length}
      {t}
      onAdd={() => {
        answerOpening(false);
      }}
      onNew={() => {
        answerOpening(true);
      }}
      onClose={() => {
        opening = undefined;
      }}
    />
  {/if}

  <ConfirmDialog
    open={clearing !== undefined}
    onOpenChange={(open: boolean) => {
      if (!open) clearing = undefined;
    }}
    variant="confirm"
    title={t('slicer.plate.clearBed.title', { printer: clearing?.name ?? '' })}
    description={t('slicer.plate.clearBed.description')}
    confirmLabel={t('slicer.plate.clearBed.confirm')}
    onConfirm={() => {
      // The answer is about the printer asked about, not one chosen since.
      const asked = clearing;
      clearing = undefined;
      if (!asked) return;
      // Nor is it a yes to anything but a print now: a printer that took a
      // job meanwhile would add the plate to its queue.
      if (asked.id === printer?.id && decision.action === 'print')
        void print(true);
      else
        notice = {
          key: 'slicer.plate.notice.taken',
          params: { printer: asked.name },
        };
    }}
  />

  {#snippet stats()}
    <PreviewStats stats={preview.stats} {t} />
  {/snippet}

  {#snippet slicing()}
    {#if flow.slicing}
      <SliceProgress
        slicing={flow.slicing}
        {t}
        onCancel={() => void flow.cancel()}
      />
    {/if}
  {/snippet}
</div>

<style>
  .workspace {
    grid-template-rows: auto minmax(0, 1fr) auto;
    /* The workspace fills the window between the app's header and its phone
       bar; both heights are published by the app shell. */
    block-size: calc(
      100svh - var(--app-header-height, 0px) - var(--app-phone-bar-height, 0px)
    );
    min-block-size: 28rem;
  }

  /* Over the Preview, a note stands clear of the move slider. */
  .notes[data-view='preview'] {
    inset-block-end: calc(var(--spacing) * 20);
    inset-inline-end: calc(var(--spacing-touch-target) + var(--spacing) * 24);
  }

  /* The alerts never reach past the plate's lower edge; a long list scrolls
     inside its own box first. */
  /* The plate is a size container, so the alerts can be held to a part of
     its height. */
  .plate-area {
    container-type: size;
  }

  /* The list scrolls and the settings under it keep their own height. */
  .objects {
    grid-template-rows: minmax(0, 1fr) auto;
  }

  /* The tools stand in a column before the plate, or on a narrow one in a
     row over it. */
  .stage {
    display: flex;
  }

  .stage[data-narrow='true'] {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
  }

  /* The values of the tool and the alerts share the plate's upper edge. */
  .over {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .tool-panel {
    max-block-size: calc(100cqb - var(--spacing) * 6);
  }

  .faults:only-child {
    grid-column: 1 / -1;
  }

  .stage[data-narrow='true'] .over {
    grid-template-columns: minmax(0, 1fr);
  }

  .stage[data-narrow='true'] .faults {
    order: -1;
  }

  /* The alerts end at the plate's middle, and an open list scrolls inside a
     fifth of the plate. */
  .faults {
    max-block-size: calc(50cqb - var(--spacing) * 3);
    overflow-y: auto;
  }

  .fault-list {
    max-block-size: 20cqb;
  }

  canvas[data-mode='layflat'] {
    cursor: crosshair;
  }

  canvas:global([data-hover='paint']) {
    cursor: crosshair;
  }

  canvas:global([data-hover='move']) {
    cursor: grab;
  }

  canvas:global([data-hover='layflat']) {
    cursor: pointer;
  }

  canvas:global([data-hover='measure']) {
    cursor: crosshair;
  }

  canvas:global([data-hover='plane']) {
    cursor: ns-resize;
  }

  canvas:global([data-hover='gizmo']) {
    cursor: pointer;
  }
</style>
