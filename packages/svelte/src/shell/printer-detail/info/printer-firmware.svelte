<!-- The Firmware card: the newest official build for this printer, installed in one confirmed step. -->
<script lang="ts">
  import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
  import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';

  import {
    LIFECYCLE_TRANSITIONS,
    projectCommand,
    STATE_PATH,
    textAt,
  } from '../../../domain';
  import { describeFault, formatBytes, formatDate, t } from '../../../i18n';
  import {
    Alert,
    AlertDescription,
    AlertTitle,
    Button,
    Card,
    CardAction,
    CardContent,
    CardHeader,
    CardTitle,
    ConfirmDialog,
    FaultAlert,
    KeyValueList,
    Skeleton,
    type KeyValueRow,
  } from '../../../primitives';
  import { commandControl } from '../status/presentation';
  import type { PrinterFirmwareProps } from './types';

  let { device, firmware, commands }: PrinterFirmwareProps = $props();

  const FLASH = 'core.command.flash';

  let confirming = $state(false);

  // Runs once per store: it reads the offer when the card mounts, and ends an
  // update on its way when the card goes away, so a person who left the tab or
  // the printer is not surprised by a restart.
  $effect(() => {
    const store = firmware;
    void store.check();

    return () => {
      store.cancel();
    };
  });

  const offer = $derived(firmware.offer);
  const latest = $derived(offer?.latest);
  const fault = $derived(
    firmware.error === undefined ? undefined : describeFault(firmware.error),
  );

  // The flash is what the update ends with, so the printer's state and the
  // caller's grant refuse the button the way they refuse Flash on Files.
  const control = $derived(
    commandControl(
      projectCommand(FLASH, {
        capabilities: device.capabilities,
        transitions: commands?.transitions ?? LIFECYCLE_TRANSITIONS,
        state: textAt(device, STATE_PATH),
        locked: commands?.locked ?? false,
        permitted: device.verbs,
      }),
      commands?.sending === true,
    ),
  );

  const rows = $derived<KeyValueRow[]>([
    {
      id: 'current',
      label: t('printerDetailInfo.firmware.current'),
      value: offer?.current ?? device.firmware,
      mono: true,
    },
    {
      id: 'latest',
      label: t('printerDetailInfo.firmware.latest'),
      value:
        latest === undefined
          ? undefined
          : t('printerDetailInfo.firmware.latestValue', {
              version: latest.version,
              date: formatDate(latest.published_at),
            }),
    },
    {
      id: 'file',
      label: t('printerDetailInfo.firmware.file'),
      value:
        latest === undefined
          ? undefined
          : t('printerDetailInfo.firmware.fileValue', {
              name: latest.name,
              size: formatBytes(latest.size),
            }),
      mono: true,
    },
  ]);

  const statusText = $derived.by((): string | undefined => {
    if (offer === undefined) return undefined;
    switch (offer.status) {
      case 'available':
        return t('printerDetailInfo.firmware.status.available', {
          version: latest?.version ?? '',
        });
      case 'current':
        return t('printerDetailInfo.firmware.status.current');
      default:
        return reasonText(offer.reason);
    }
  });

  // Each reason is a key of its own, so the catalogue gate sees every one.
  const reasonText = (reason: string | undefined): string => {
    switch (reason) {
      case 'unknown_model':
        return t('printerDetailInfo.firmware.reason.unknown_model');
      case 'no_build':
        return t('printerDetailInfo.firmware.reason.no_build');
      case 'several_builds':
        return t('printerDetailInfo.firmware.reason.several_builds');
      case 'unreadable_version':
        return t('printerDetailInfo.firmware.reason.unreadable_version');
      case 'catalogue_unreachable':
        return t('printerDetailInfo.firmware.reason.catalogue_unreachable');
      case 'not_supported':
        return t('printerDetailInfo.firmware.reason.not_supported');
      default:
        return t('printerDetailInfo.firmware.reason.none');
    }
  };

  const update = (): void => {
    confirming = false;
    void firmware.update();
  };
</script>

<!-- Only for a printer whose driver can flash and a caller who may. -->
<!-- A server with firmware updates off answers status off, and draws nothing. -->
{#if control !== undefined && (device.verbs == null || device.verbs.includes(FLASH)) && offer?.status !== 'off'}
  <Card>
    <CardHeader>
      <CardTitle>
        <h2 class="contents">{t('printerDetailInfo.firmware.heading')}</h2>
      </CardTitle>
      <CardAction>
        <Button
          variant="ghost"
          size="sm"
          pending={firmware.checking}
          disabled={firmware.checking || firmware.updating}
          onclick={() => void firmware.check()}
        >
          <RefreshCwIcon aria-hidden="true" />
          {t('printerDetailInfo.firmware.check')}
        </Button>
      </CardAction>
    </CardHeader>
    <CardContent class="flex flex-col gap-4">
      {#if offer === undefined && firmware.checking}
        <div
          role="status"
          aria-label={t('printerDetailInfo.firmware.checking')}
        >
          <Skeleton class="h-4 w-full" />
        </div>
      {:else}
        <KeyValueList {rows} />

        {#if statusText !== undefined}
          <p class="text-sm text-muted-foreground" role="status">
            {statusText}
          </p>
        {/if}

        {#if latest !== undefined}
          <div>
            <Button variant="link" size="inline-icon">
              {#snippet child({ props })}
                <a
                  {...props}
                  href={latest.release_url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLinkIcon aria-hidden="true" />
                  {t('printerDetailInfo.firmware.notes', {
                    version: latest.version,
                  })}
                </a>
              {/snippet}
            </Button>
          </div>
        {/if}

        {#if firmware.updating}
          <Alert variant="info" role="status">
            <AlertTitle
              >{t('printerDetailInfo.firmware.updating.title')}</AlertTitle
            >
            <AlertDescription>
              {t('printerDetailInfo.firmware.updating.note')}
            </AlertDescription>
          </Alert>
        {:else if firmware.result !== undefined}
          {#if firmware.result.flash.ok}
            <Alert variant="success" role="status">
              <AlertTitle>
                {t('printerDetailInfo.firmware.sent.title', {
                  version: firmware.result.version,
                })}
              </AlertTitle>
              <AlertDescription>
                {t('printerDetailInfo.firmware.sent.note')}
              </AlertDescription>
            </Alert>
          {:else}
            <Alert variant="warning" role="status">
              <AlertTitle
                >{t('printerDetailInfo.firmware.refused.title')}</AlertTitle
              >
              <AlertDescription>
                {t('printerDetailInfo.firmware.refused.note', {
                  path: firmware.result.path,
                })}
              </AlertDescription>
            </Alert>
          {/if}
        {/if}

        {#if fault !== undefined}
          <FaultAlert {fault} />
        {/if}

        {#if offer?.status === 'available' && latest !== undefined}
          <div class="flex flex-wrap items-center gap-3">
            <Button
              pending={firmware.updating}
              disabled={firmware.updating || control.disabled}
              onclick={() => {
                confirming = true;
              }}
            >
              {t('printerDetailInfo.firmware.update', {
                version: latest.version,
              })}
            </Button>
            {#if control.reason !== undefined && !firmware.updating}
              <p class="text-sm text-muted-foreground">{control.reason}</p>
            {/if}
          </div>
        {/if}
      {/if}
    </CardContent>
  </Card>

  <!-- `core.command.flash` is irreversible, so the update is confirmed first. -->
  <ConfirmDialog
    open={confirming}
    onOpenChange={(open) => {
      if (!open) confirming = false;
    }}
    title={t('printerDetailInfo.firmware.confirm.title', {
      name: device.name,
      version: latest?.version ?? '',
    })}
    description={t('printerDetailInfo.firmware.confirm.note')}
    confirmLabel={t('printerDetailInfo.firmware.confirm.action')}
    onConfirm={update}
  />
{/if}
