<!--
  The settings of the print and the filament preset as PrusaSlicer's tabs
  group them: a heading for each preset, a page that opens and closes, and the
  groups of the page. A search lists the matching settings of both presets
  in place of the pages.
-->
<script lang="ts">
  import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import type { Values } from '../../plate/presets';
  import { SETTINGS } from '../../settings/catalog';
  import {
    type DrawerMode,
    searchSettings,
    visiblePages,
  } from '../../settings/visible';
  import { SettingField } from '../setting-field';

  let {
    mode,
    query,
    values,
    modified,
    extruders,
    t,
    onChange,
  }: {
    mode: Exclude<DrawerMode, 'simple'>;
    /** The search, empty for the pages. */
    query: string;
    values: Values;
    /** The settings whose value differs from the presets'. */
    modified: ReadonlySet<string>;
    /** The printer preset's extruders. */
    extruders: number;
    t: Translate;
    onChange: (key: string, value: string | undefined) => void;
  } = $props();

  const pages = $derived(visiblePages(mode, extruders));
  const found = $derived(
    searchSettings(query, (key) =>
      [
        t(`slicer.ps.setting.${key}.label`),
        SETTINGS[key]?.full ? t(`slicer.ps.setting.${key}.full`) : '',
      ].join(' '),
    ),
  );
</script>

{#snippet field(key: string, named: boolean)}
  {@const definition = SETTINGS[key]}
  {#if definition}
    <li>
      <SettingField
        {key}
        {definition}
        value={values[key] ?? definition.fallback}
        modified={modified.has(key)}
        {named}
        {t}
        onChange={(value: string | undefined) => {
          onChange(key, value);
        }}
      />
    </li>
  {/if}
{/snippet}

{#if query.trim() !== ''}
  <section class="grid gap-2" aria-live="polite" data-part="setting-search">
    {#if found.length === 0}
      <p class="text-sm text-muted-foreground">
        {t('slicer.settings.noMatch', { query })}
      </p>
    {:else}
      <ul class="grid gap-3">
        {#each found as one (one.key)}
          {@render field(one.key, true)}
        {/each}
      </ul>
    {/if}
  </section>
{:else}
  {#each ['print', 'filament'] as const as section (section)}
    <section class="grid gap-1" data-part="setting-section">
      <h3 class="text-xs font-semibold text-muted-foreground uppercase">
        {t(`slicer.settings.section.${section}`)}
      </h3>
      {#each pages.filter((page) => page.section === section) as page (page.key)}
        <Collapsible>
          <CollapsibleTrigger variant="row" data-part="setting-page"
            >{t(page.key)}</CollapsibleTrigger
          >
          <CollapsibleContent>
            <div class="grid gap-3 py-2 ps-3">
              {#each page.groups as group (group.key)}
                <div class="grid gap-2">
                  {#if group.key !== page.key}
                    <h4 class="text-xs font-semibold">{t(group.key)}</h4>
                  {/if}
                  <ul class="grid gap-2">
                    {#each group.settings as key (key)}
                      {@render field(key, false)}
                    {/each}
                  </ul>
                </div>
              {/each}
            </div>
          </CollapsibleContent>
        </Collapsible>
      {/each}
    </section>
  {/each}
{/if}
