<!--
  What sits beside a camera's picture in the Cameras tab: what the camera
  serves and where it is sent its pictures. A person who may change the camera
  also sets how often the server keeps a picture of it, and the addresses a
  generic or MJPEG camera is read from. A module's camera gets its own section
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
  });

  // A select reads an empty value as nothing chosen, and the server may hold
  // any text, so an option's value is the interval behind a prefix.
  const PREFIX = 'every:';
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

  // A generic camera needs no address: with none it takes the pictures the
  // camera sends. An MJPEG camera reads at least one.
  const takesUrls = $derived(type === 'generic' || type === 'mjpeg');
  const needsUrl = $derived(type === 'mjpeg');

  const changed = $derived(
    declared !== undefined &&
      (draft.every !== heldEvery ||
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
        <!-- Not a `Field`: a select's name belongs on its trigger. -->
        <div class="flex flex-col gap-2">
          <Label for={everyId}>{t('printerCameras.form.every')}</Label>
          <Select
            value={`${PREFIX}${draft.every}`}
            items={everyOptions}
            disabled={busy}
            onValueChange={(next: string) => {
              draft = { ...draft, every: next.slice(PREFIX.length) };
            }}
          >
            <SelectTrigger id={everyId} aria-describedby={`${everyId}-note`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {#each everyOptions as option (option.value)}
                <SelectItem value={option.value} label={option.label}>
                  {option.label}
                </SelectItem>
              {/each}
            </SelectContent>
          </Select>
          <p id={`${everyId}-note`} class="text-sm text-muted-foreground">
            {t('printerCameras.form.everyNote')}
          </p>
        </div>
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
