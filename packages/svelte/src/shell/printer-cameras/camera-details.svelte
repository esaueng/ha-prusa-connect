<!--
  What sits beside a camera's picture in the Cameras tab: what the camera
  serves and where it is sent its pictures. A person who may change the camera
  also sets how often the server keeps a picture of it and for how long, and the
  addresses a generic or MJPEG camera is read from. A module's camera gets its own section
  below.
-->
<script lang="ts">
  import {
    type Camera,
    cameraTypeOf,
    type CameraDeclaration,
    type CameraDraft,
    printerOf,
  } from '../../data';
  import { formatDuration, t, type FaultText } from '../../i18n';
  import {
    Button,
    FaultAlert,
    Field,
    Input,
    KeyValueList,
    type KeyValueRow,
    Label,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
  } from '../../primitives';
  import { everyChoices, secondsOf } from './snapshot-every';
  import { type KeepChoice, keepChoices } from './snapshot-keep';

  let {
    camera,
    declared,
    deviceId,
    pushUrl,
    writable,
    busy,
    fault,
    onSave,
  }: {
    camera: Camera;
    /** The camera's settings, when the person may read them. */
    declared: CameraDeclaration | undefined;
    /** The printer on screen. */
    deviceId: string;
    /** The address a camera that takes pushes is sent its pictures at. */
    pushUrl: string | undefined;
    /** Whether the person may change this camera. */
    writable: boolean;
    busy: boolean;
    /** Why the last save of this camera was refused. */
    fault: FaultText | undefined;
    onSave: (draft: CameraDraft) => void;
  } = $props();

  const uid = $props.id();
  const everyId = `${uid}-every`;
  const keepId = `${uid}-keep`;

  // A setting the server holds as anything but text fills nothing.
  const textOf = (value: unknown): string =>
    typeof value === 'string' ? value : '';

  const heldSnapshotUrl = $derived(textOf(declared?.config.snapshot_url));
  const heldStreamUrl = $derived(textOf(declared?.config.stream_url));
  // An interval of no length keeps no pictures, as an absent one does.
  const heldEvery = $derived.by(() => {
    const held = textOf(declared?.config.snapshot_every);

    return secondsOf(held) === 0 ? '' : held;
  });
  // The API takes a number here too. The server cannot read one and deletes
  // nothing, so the field shows it rather than the server's own age.
  const heldKeep = $derived.by(() => {
    const held = declared?.config.snapshot_keep;

    return held === undefined || typeof held === 'string'
      ? textOf(held)
      : JSON.stringify(held);
  });

  const type = $derived(declared === undefined ? '' : cameraTypeOf(declared));

  // What is typed, as one draft: a save sends all of it or none. It reads the
  // held texts and not the declaration, so it outlasts the read that follows a
  // refused save. When somebody else changed one of them, or put a camera of
  // another type under the name, all of it starts over from what the server
  // holds.
  let draft = $derived({
    type,
    snapshotUrl: heldSnapshotUrl,
    streamUrl: heldStreamUrl,
    every: heldEvery,
    keep: heldKeep,
  });

  // A select reads an empty value as nothing chosen, and the server may hold
  // any text, so an option's value is the held text behind a prefix.
  const PREFIX = 'held:';
  const everyOptions = $derived(
    everyChoices(heldEvery).map(({ value, seconds }) => ({
      value: `${PREFIX}${value}`,
      label:
        value === ''
          ? t('printerCameras.form.everyNone')
          : t('printerCameras.form.everyTime', {
              time: seconds === undefined ? value : formatDuration(seconds),
            }),
    })),
  );

  const keepLabel = ({ value, days }: KeepChoice): string => {
    if (days === undefined) {
      return t('printerCameras.form.keepTime', { time: value });
    }

    return days === 0
      ? t('printerCameras.form.keepAll')
      : t('printerCameras.form.keepDays', { count: days });
  };
  const keepOptions = $derived(
    keepChoices(heldKeep).map((row) => ({
      value: `${PREFIX}${row.value}`,
      label: keepLabel(row),
    })),
  );

  // A generic camera needs no address: with none it takes the pictures the
  // camera sends. An MJPEG camera reads at least one.
  const takesUrls = $derived(type === 'generic' || type === 'mjpeg');
  const needsUrl = $derived(type === 'mjpeg');

  const changed = $derived(
    declared !== undefined &&
      (draft.every !== heldEvery ||
        draft.keep !== heldKeep ||
        draft.snapshotUrl.trim() !== heldSnapshotUrl ||
        draft.streamUrl.trim() !== heldStreamUrl),
  );
  const missingUrl = $derived(
    needsUrl &&
      draft.snapshotUrl.trim() === '' &&
      draft.streamUrl.trim() === '',
  );

  const submit = (event: SubmitEvent): void => {
    event.preventDefault();
    if (declared === undefined || !changed || missingUrl || busy) return;
    onSave({
      name: declared.name,
      type: declared.type,
      printer: printerOf(declared) ?? deviceId,
      snapshotUrl: draft.snapshotUrl,
      streamUrl: draft.streamUrl,
      snapshotEvery: draft.every,
      // Left out unless it was changed here: a value this form cannot write
      // must not turn into the server's own age.
      snapshotKeep: draft.keep === heldKeep ? undefined : draft.keep,
    });
  };

  const urlProps = (
    value: string,
    set: (next: string) => void,
  ): Record<string, unknown> => ({
    value,
    type: 'url',
    autocomplete: 'off',
    disabled: busy,
    oninput: (event: Event & { currentTarget: HTMLInputElement }) => {
      set(event.currentTarget.value);
    },
  });

  // A WebRTC view relays the camera's own codec, which the listing names among
  // its formats.
  const liveOf = (row: Camera): string => {
    const codec = row.formats?.some((format) => format.startsWith('h265'))
      ? 'H.265'
      : 'H.264';
    if (row.stream && row.watch) {
      return t('printerCameras.info.liveBoth', { codec });
    }
    if (row.stream) return t('printerCameras.info.liveMjpeg');
    if (row.watch) return codec;

    return t('printerCameras.info.none');
  };

  // What the server says of a camera it does not run is not known, so a
  // camera that is not running shows none of it.
  const rows = $derived<KeyValueRow[]>([
    ...(camera.serving
      ? [
          {
            id: 'still',
            label: t('printerCameras.info.still'),
            value: camera.snapshot
              ? t('printerCameras.info.available')
              : t('printerCameras.info.none'),
          },
          {
            id: 'live',
            label: t('printerCameras.info.live'),
            value: liveOf(camera),
          },
          {
            id: 'formats',
            label: t('printerCameras.info.formats'),
            value: camera.formats?.length
              ? camera.formats.join(', ')
              : undefined,
            mono: true,
          },
          {
            id: 'pace',
            label: t('printerCameras.info.pace'),
            value:
              camera.min_interval_ms === undefined
                ? undefined
                : t('printerCameras.info.seconds', {
                    seconds: camera.min_interval_ms / 1000,
                  }),
          },
        ]
      : []),
    ...(pushUrl === undefined
      ? []
      : [
          {
            id: 'upload',
            label: t('printerCameras.info.upload'),
            value: pushUrl,
            mono: true,
            wrap: true,
            copyable: true,
          },
        ]),
  ]);
</script>

<!-- Not a `Field`: a select's name belongs on its trigger. -->
{#snippet choice({
  id,
  label,
  note,
  value,
  options,
  set,
}: {
  id: string;
  label: string;
  note: string;
  value: string;
  options: { value: string; label: string }[];
  set: (next: string) => void;
})}
  <div class="flex flex-col gap-2">
    <Label for={id}>{label}</Label>
    <Select
      value={`${PREFIX}${value}`}
      items={options}
      disabled={busy}
      onValueChange={(next: string) => {
        set(next.slice(PREFIX.length));
      }}
    >
      <SelectTrigger {id} aria-describedby={`${id}-note`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {#each options as option (option.value)}
          <SelectItem value={option.value} label={option.label}>
            {option.label}
          </SelectItem>
        {/each}
      </SelectContent>
    </Select>
    <p id={`${id}-note`} class="text-sm text-muted-foreground">{note}</p>
  </div>
{/snippet}

{#snippet info()}
  <KeyValueList {rows} />
{/snippet}

{#if writable}
  <Tabs value="settings">
    <TabsList>
      <TabsTrigger value="settings">
        {t('printerCameras.tabSettings')}
      </TabsTrigger>
      {#if rows.length > 0}
        <TabsTrigger value="info">{t('printerCameras.tabInfo')}</TabsTrigger>
      {/if}
    </TabsList>
    <TabsContent value="settings" class="pt-2">
      <form class="flex flex-col gap-4" data-part="settings" onsubmit={submit}>
        {#if fault}
          <FaultAlert {fault} />
        {/if}
        {#if takesUrls}
          <Field
            label={t('printerCameras.form.snapshotUrl')}
            {...needsUrl
              ? {}
              : { description: t('printerCameras.form.snapshotUrlNote') }}
            error={changed && missingUrl
              ? t('printerCameras.form.missingUrl')
              : ''}
            control={Input}
            controlProps={urlProps(draft.snapshotUrl, (next) => {
              draft = { ...draft, snapshotUrl: next };
            })}
          />
          <Field
            label={t('printerCameras.form.streamUrl')}
            {...needsUrl
              ? {}
              : { description: t('printerCameras.form.streamUrlNote') }}
            control={Input}
            controlProps={urlProps(draft.streamUrl, (next) => {
              draft = { ...draft, streamUrl: next };
            })}
          />
        {/if}
        {@render choice({
          id: everyId,
          label: t('printerCameras.form.every'),
          note: t('printerCameras.form.everyNote'),
          value: draft.every,
          options: everyOptions,
          set: (next) => {
            draft = { ...draft, every: next };
          },
        })}
        <!-- Also while no picture is stored: the ones from before still go. -->
        {@render choice({
          id: keepId,
          label: t('printerCameras.form.keep'),
          note: t('printerCameras.form.keepNote'),
          value: draft.keep,
          options: keepOptions,
          set: (next) => {
            draft = { ...draft, keep: next };
          },
        })}
        <div>
          <Button
            type="submit"
            size="sm"
            disabled={busy || !changed || missingUrl}
            aria-busy={busy}
          >
            {t('printerCameras.form.save')}
          </Button>
        </div>
      </form>
    </TabsContent>
    <TabsContent value="info" class="pt-2">
      {@render info()}
    </TabsContent>
  </Tabs>
{:else if rows.length > 0}
  {@render info()}
{/if}
