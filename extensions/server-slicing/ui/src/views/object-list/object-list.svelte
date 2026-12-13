<!--
  The objects on the plate, one row each, with the model part and the
  modifiers of each object under it. A row selects its object or modifier, as
  a press in the 3D view does, and the selection shows in both. Each object
  can be renamed, hidden in the view, or deleted. A badge counts the settings
  an object or a modifier changes over the profile, and another says the
  object has support or seam painting.
-->
<script lang="ts">
  import {
    Box,
    Brush,
    Eye,
    EyeOff,
    Pencil,
    SlidersHorizontal,
    Trash,
  } from '@lucide/svelte';
  import {
    Badge,
    Button,
    EmptyState,
    Input,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import { shownSettings } from '../../plate/object-settings';
  import { painted } from '../../plate/paint';
  import type { Modifier, Part } from '../../plate/part';
  import { MAX_NAME, type Plate } from '../../plate/plate.svelte';
  import { SWATCH } from './variants';

  let {
    plate,
    t,
  }: {
    plate: Plate;
    t: Translate;
  } = $props();

  const id = $props.id();
  /** The object or modifier whose name is being typed, as `<part>/<modifier>`. */
  let renaming = $state<string>();
  let draft = $state('');

  const keyOf = (part: Part, modifier?: Modifier): string =>
    modifier ? `${part.id}/${modifier.id}` : part.id;

  const startRename = (part: Part, modifier?: Modifier): void => {
    renaming = keyOf(part, modifier);
    draft = modifier?.name ?? part.name;
  };

  const finishRename = (part: Part, modifier?: Modifier): void => {
    if (renaming !== keyOf(part, modifier)) return;
    renaming = undefined;
    if (modifier)
      plate.renameModifier({ part: part.id, modifier: modifier.id }, draft);
    else plate.rename(part.id, draft);
  };

  const renameKey = (
    event: KeyboardEvent,
    part: Part,
    modifier?: Modifier,
  ): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finishRename(part, modifier);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      renaming = undefined;
    }
  };

  /** Puts focus in the name field as it appears. */
  const focus = (input: HTMLElement): void => {
    input.querySelector('input')?.select();
  };

  /** How many settings the list would show, one per offered setting. */
  const settingsCount = (
    settings: Readonly<Record<string, string>>,
    modifier: boolean,
  ): number => {
    const { known, other } = shownSettings(settings, modifier);
    return known.length + other.length;
  };

  const modifierSelected = (part: Part, modifier: Modifier): boolean =>
    plate.modifier?.part === part.id && plate.modifier.modifier === modifier.id;
</script>

{#snippet nameField(part: Part, modifier?: Modifier)}
  <div class="min-w-0 flex-1" {@attach focus}>
    <Input
      id="{id}-{keyOf(part, modifier)}-name"
      aria-label={t('slicer.objects.name')}
      maxlength={MAX_NAME}
      value={draft}
      oninput={(event: Event) => {
        if (event.currentTarget instanceof HTMLInputElement)
          draft = event.currentTarget.value;
      }}
      onkeydown={(event: KeyboardEvent) => {
        renameKey(event, part, modifier);
      }}
      onblur={() => {
        finishRename(part, modifier);
      }}
    />
  </div>
{/snippet}

{#snippet ownSettings(count: number)}
  {#if count > 0}
    <Badge variant="outline" size="sm"
      ><SlidersHorizontal aria-hidden="true" /><span class="sr-only"
        >{t('slicer.objects.ownSettings', { count })}</span
      ><span aria-hidden="true">{count}</span></Badge
    >
  {/if}
{/snippet}

<section
  class="grid min-h-0 content-start overflow-y-auto"
  aria-labelledby="{id}-title"
  data-part="object-list"
>
  <header
    class="flex items-center justify-between gap-2 border-b border-border px-3 py-2"
  >
    <h2 id="{id}-title" class="text-sm font-semibold">
      {t('slicer.objects.title')}
    </h2>
    <span class="text-xs text-muted-foreground"
      >{t('slicer.plate.parts', { count: plate.parts.length })}</span
    >
  </header>

  {#if plate.parts.length === 0}
    <EmptyState
      size="sm"
      heading={t('slicer.objects.empty')}
      headingLevel="h3"
      description={t('slicer.objects.emptyNote')}
    />
  {:else}
    <ul class="grid" aria-label={t('slicer.objects.title')}>
      {#each plate.parts as part (part.id)}
        {@const selected =
          plate.selected.includes(part.id) && plate.modifier === undefined}
        {@const hidden = plate.hidden.includes(part.id)}
        <li class="grid border-b border-border" data-part="object-row">
          <div
            class="flex min-w-0 items-center gap-1 px-2 py-1 data-selected:bg-accent"
            data-selected={selected || undefined}
          >
            {#if renaming === keyOf(part)}
              {@render nameField(part)}
            {:else}
              <Button
                variant="ghost"
                size="sm"
                class="min-w-0 flex-1 justify-start"
                aria-pressed={selected}
                data-part="object-select"
                onclick={(event: MouseEvent) => {
                  // A row is not dragged, so a plain press selects its
                  // object alone and edits it.
                  if (event.shiftKey) plate.press(part.id, true);
                  else plate.choose(part.id);
                }}
                ondblclick={() => {
                  startRename(part);
                }}
              >
                <span class="truncate" class:opacity-50={hidden}
                  >{part.name}</span
                >
              </Button>
            {/if}
            {@render ownSettings(settingsCount(part.settings, false))}
            {#if painted(part.paint)}
              <Badge variant="outline" size="sm" data-part="object-painted"
                ><Brush aria-hidden="true" /><span class="sr-only"
                  >{t('slicer.objects.painted')}</span
                ></Badge
              >
            {/if}
            <Button
              variant="ghost"
              size="icon-sm"
              label={t(hidden ? 'slicer.objects.show' : 'slicer.objects.hide')}
              aria-pressed={hidden}
              onclick={() => {
                plate.setHidden(part.id, !hidden);
              }}
            >
              {#if hidden}<EyeOff />{:else}<Eye />{/if}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              label={t('slicer.objects.rename')}
              onclick={() => {
                startRename(part);
              }}><Pencil /></Button
            >
            <Button
              variant="ghost"
              size="icon-sm"
              label={t('slicer.objects.delete')}
              onclick={() => {
                plate.removePart(part.id);
              }}><Trash /></Button
            >
          </div>

          <ul class="grid ps-6 pb-1" aria-label={part.name}>
            {#each part.solids ?? [undefined] as solid, at (at)}
              <li
                class="flex min-w-0 items-center gap-2 px-2 py-0.5 text-xs text-muted-foreground"
                data-part="solid-row"
              >
                <Box class="size-3.5 shrink-0" aria-hidden="true" />
                <span class="min-w-0 flex-1 truncate"
                  >{solid && solid.name !== ''
                    ? solid.name
                    : t('slicer.objects.modelPart')}</span
                >
                {#if solid}
                  {@render ownSettings(settingsCount(solid.settings, true))}
                {/if}
              </li>
            {/each}
            {#each part.modifiers as modifier (modifier.id)}
              {@const chosen = modifierSelected(part, modifier)}
              <li
                class="flex min-w-0 items-center gap-1 px-1 data-selected:bg-accent"
                data-part="modifier-row"
                data-selected={chosen || undefined}
              >
                <span
                  class="rounded-badge size-2.5 shrink-0 {SWATCH[
                    modifier.type
                  ]}"
                  aria-hidden="true"
                ></span>
                {#if renaming === keyOf(part, modifier)}
                  {@render nameField(part, modifier)}
                {:else}
                  <Button
                    variant="ghost"
                    size="sm"
                    class="min-w-0 flex-1 justify-start"
                    aria-pressed={chosen}
                    data-part="modifier-select"
                    onclick={() => {
                      plate.pressModifier(part.id, modifier.id);
                    }}
                    ondblclick={() => {
                      startRename(part, modifier);
                    }}
                  >
                    <span class="truncate">{modifier.name}</span>
                    <span class="truncate text-xs text-muted-foreground"
                      >{t(`slicer.objects.type.${modifier.type}`)}</span
                    >
                  </Button>
                {/if}
                {@render ownSettings(settingsCount(modifier.settings, true))}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  label={t('slicer.objects.rename')}
                  onclick={() => {
                    startRename(part, modifier);
                  }}><Pencil /></Button
                >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  label={t('slicer.objects.deleteModifier')}
                  onclick={() => {
                    plate.removeModifier({
                      part: part.id,
                      modifier: modifier.id,
                    });
                  }}><Trash /></Button
                >
              </li>
            {/each}
          </ul>
        </li>
      {/each}
    </ul>
  {/if}
</section>
