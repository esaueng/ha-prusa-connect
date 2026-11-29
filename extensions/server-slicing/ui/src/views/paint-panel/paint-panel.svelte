<!--
  The brush of the Paint tool, a small panel at the edge of the 3D view: the
  brush's shape, what a stroke does, its size, the smart fill's angle, the
  overhang shading for supports, and Clear, which takes the tool's painting
  off the selected objects. The swatches are the theme's colours nearest the
  blue and red the 3D view paints in, as the object list's are.
-->
<script lang="ts">
  import { Circle, Eraser, Globe, PaintBucket } from '@lucide/svelte';
  import { formatNumber } from '@prusa/connect-ui/i18n';
  import {
    Button,
    Label,
    Slider,
    Switch,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import {
    BRUSH_RADIUS,
    FILL_ANGLE,
    PAINT_ACTIONS,
    PAINT_CURSORS,
    type PaintBrush,
  } from '../../plate/paint-brush.svelte';

  let {
    brush,
    canClear,
    threshold,
    t,
    onClear,
  }: {
    brush: PaintBrush;
    /** A selected object has painting of the tool to clear. */
    canClear: boolean;
    /**
     * The support threshold of the print settings, in degrees. 0 is
     * PrusaSlicer's automatic detection, shaded at `shownAt`.
     */
    threshold: { readonly setting: number; readonly shownAt: number };
    t: Translate;
    onClear: () => void;
  } = $props();

  const id = $props.id();
  const supports = $derived(brush.tool === 'supports');
  const millimetres = $derived(
    formatNumber(brush.radius, {
      style: 'unit',
      unit: 'millimeter',
      unitDisplay: 'short',
      maximumFractionDigits: 1,
    }),
  );
  const degrees = (value: number): string =>
    formatNumber(value, {
      style: 'unit',
      unit: 'degree',
      unitDisplay: 'narrow',
    });
  const overhangNote = $derived(
    threshold.setting > 0
      ? t('slicer.paint.overhangsAt', { angle: degrees(threshold.setting) })
      : t('slicer.paint.overhangsAutomatic', {
          angle: degrees(threshold.shownAt),
        }),
  );
</script>

<section
  class="grid w-96 max-w-full gap-3 border border-border bg-card p-3 text-sm"
  aria-label={t(
    supports ? 'slicer.paint.panelSupports' : 'slicer.paint.panelSeam',
  )}
  data-part="paint-panel"
>
  <p class="font-medium text-foreground">
    {t(supports ? 'slicer.paint.panelSupports' : 'slicer.paint.panelSeam')}
  </p>

  <ToggleGroup
    type="single"
    size="sm"
    value={brush.cursor}
    aria-label={t('slicer.paint.cursor')}
    data-part="paint-cursor"
    onValueChange={(value: string) => {
      const cursor = PAINT_CURSORS.find((one) => one === value);
      if (cursor) brush.cursor = cursor;
    }}
  >
    <ToggleGroupItem value="circle" aria-label={t('slicer.paint.circle')}
      ><Circle aria-hidden="true" />{t(
        'slicer.paint.circleShort',
      )}</ToggleGroupItem
    >
    <ToggleGroupItem value="sphere" aria-label={t('slicer.paint.sphere')}
      ><Globe aria-hidden="true" />{t(
        'slicer.paint.sphereShort',
      )}</ToggleGroupItem
    >
    {#if supports}
      <ToggleGroupItem value="fill" aria-label={t('slicer.paint.fill')}
        ><PaintBucket aria-hidden="true" />{t(
          'slicer.paint.fillShort',
        )}</ToggleGroupItem
      >
    {/if}
  </ToggleGroup>

  <ToggleGroup
    type="single"
    size="sm"
    value={brush.action}
    aria-label={t('slicer.paint.action')}
    data-part="paint-action"
    onValueChange={(value: string) => {
      const action = PAINT_ACTIONS.find((one) => one === value);
      if (action) brush.action = action;
    }}
  >
    <ToggleGroupItem value="enforce"
      ><span class="size-2.5 bg-info" aria-hidden="true"></span>{t(
        'slicer.paint.enforce',
      )}</ToggleGroupItem
    >
    <ToggleGroupItem value="block"
      ><span class="size-2.5 bg-destructive" aria-hidden="true"></span>{t(
        'slicer.paint.block',
      )}</ToggleGroupItem
    >
    <ToggleGroupItem value="erase"
      ><Eraser aria-hidden="true" />{t('slicer.paint.erase')}</ToggleGroupItem
    >
  </ToggleGroup>

  {#if brush.cursor === 'fill'}
    <div class="grid gap-1">
      <div class="flex items-center justify-between gap-2">
        <Label for="{id}-angle">{t('slicer.paint.angle')}</Label>
        <span class="font-mono text-xs text-muted-foreground"
          >{degrees(brush.angle)}</span
        >
      </div>
      <Slider
        id="{id}-angle"
        type="single"
        value={brush.angle}
        min={FILL_ANGLE.min}
        max={FILL_ANGLE.max}
        step={FILL_ANGLE.step}
        aria-label={t('slicer.paint.angle')}
        onValueChange={(value: number) => {
          brush.angle = value;
        }}
      />
    </div>
  {:else}
    <div class="grid gap-1">
      <div class="flex items-center justify-between gap-2">
        <Label for="{id}-radius">{t('slicer.paint.radius')}</Label>
        <span class="font-mono text-xs text-muted-foreground"
          >{millimetres}</span
        >
      </div>
      <Slider
        id="{id}-radius"
        type="single"
        value={brush.radius}
        min={BRUSH_RADIUS.min}
        max={BRUSH_RADIUS.max}
        step={BRUSH_RADIUS.step}
        aria-label={t('slicer.paint.radius')}
        onValueChange={(value: number) => {
          brush.radius = value;
        }}
      />
    </div>
  {/if}

  {#if supports}
    <div class="grid gap-1">
      <div class="flex items-center justify-between gap-2">
        <Label for="{id}-overhangs">{t('slicer.paint.overhangs')}</Label>
        <Switch
          id="{id}-overhangs"
          size="sm"
          checked={brush.overhangs}
          aria-describedby="{id}-overhangs-note"
          onCheckedChange={(checked: boolean) => {
            brush.overhangs = checked;
          }}
        />
      </div>
      <p id="{id}-overhangs-note" class="text-xs text-muted-foreground">
        {overhangNote}
      </p>
    </div>
  {/if}

  <p class="text-xs text-muted-foreground">
    {t(brush.cursor === 'fill' ? 'slicer.paint.hintFill' : 'slicer.paint.hint')}
  </p>

  <Button
    variant="secondary"
    size="sm"
    disabled={!canClear}
    data-part="paint-clear"
    onclick={onClear}>{t('slicer.paint.clear')}</Button
  >
</section>
