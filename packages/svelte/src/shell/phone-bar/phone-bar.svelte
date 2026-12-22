<script lang="ts">
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import MenuIcon from '@lucide/svelte/icons/menu';
  import XIcon from '@lucide/svelte/icons/x';

  import { SvelteSet } from 'svelte/reactivity';

  import { t } from '../../i18n';
  import {
    Button,
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
    ConnectLogo,
    Sheet,
    SheetClose,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetTrigger,
  } from '../../primitives';
  import { ConnectionStatus } from '../connection-status';
  import {
    isCurrent,
    isCurrentRow,
    type RailNavItem,
    sectionEntries,
  } from '../rail';
  import { ThemeToggle } from '../theme-toggle';
  import { UserMenu } from '../user-menu';
  import type { PhoneBarProps } from './types';

  let {
    productName,
    items,
    tabs = [],
    settings,
    currentPath,
    connection,
    principal,
    principalDetail,
    onSignOut,
    bell,
  }: PhoneBarProps = $props();

  const shown = $derived(
    tabs.flatMap((id) => items.find((item) => item.id === id) ?? []),
  );

  let open = $state(false);
  const expandedSections = new SvelteSet<string>();

  // `--app-phone-bar-height` is set at runtime by a ResizeObserver, so it
  // cannot be a design token; that forces these two arbitrary values.
  const sheetContentClass =
    // eslint-disable-next-line no-restricted-syntax -- see the comment above.
    'bottom-[calc(var(--app-phone-bar-height)-1px)] max-h-[calc(100svh-var(--app-phone-bar-height)-3rem)] overflow-hidden rounded-b-none bg-popover p-0';
  const sheetOverlayClass =
    // eslint-disable-next-line no-restricted-syntax -- see the comment above.
    'inset-x-0 top-0 bottom-[var(--app-phone-bar-height)]';

  /** A cell of the bar with its name under its icon, as wide as the others. */
  const tabClass =
    'relative flex min-h-touch-target min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-sm py-1 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset';
</script>

{#snippet label(item: RailNavItem)}
  {@const Icon = item.icon}
  <span class="flex min-w-0 items-center gap-2.5">
    {#if Icon}
      <Icon aria-hidden="true" class="size-6 shrink-0" />
    {/if}
    <span class="truncate">{item.label}</span>
  </span>
{/snippet}

{#snippet row(item: RailNavItem, group = false)}
  {@const current = isCurrentRow(item, currentPath)}
  <li>
    {#if group && item.children?.length}
      {@const holdsCurrent =
        isCurrent(item.href, currentPath) ||
        item.children.some((child) => isCurrent(child.href, currentPath))}
      <Collapsible
        open={expandedSections.has(item.id)}
        onOpenChange={(value) => {
          if (value) expandedSections.add(item.id);
          else expandedSections.delete(item.id);
        }}
      >
        <CollapsibleTrigger
          data-current={holdsCurrent ? '' : undefined}
          class="min-h-touch-target gap-2.5 rounded-sm border border-transparent px-2.5 py-1.5 text-start hover:bg-accent not-aria-expanded:data-current:border-selected not-aria-expanded:data-current:bg-selected not-aria-expanded:data-current:text-selected-foreground"
        >
          {@render label(item)}
          <ChevronRightIcon
            aria-hidden="true"
            class="size-4 shrink-0 rotate-0 transition-transform group-aria-expanded/collapsible-trigger:rotate-90 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul
            class={[
              'ms-5 mt-1 flex flex-col gap-1 border-border ps-2',
              item === settings ? 'border-s-0' : 'border-s',
            ]}
          >
            {#each sectionEntries(item) as child (child.id)}
              {@render row(child)}
            {/each}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    {:else}
      <a
        href={item.href}
        onclick={() => {
          open = false;
        }}
        aria-current={current ? 'page' : undefined}
        class={[
          'flex min-h-touch-target items-center gap-2.5 rounded-sm border px-2.5 py-1.5 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
          current
            ? 'border-selected bg-selected text-selected-foreground'
            : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
        ]}
      >
        {@render label(item)}
      </a>
    {/if}
  </li>
{/snippet}

{#snippet offlineDot(place: string)}
  {#if connection === 'offline'}
    <ConnectionStatus
      state="offline"
      presentation="dot"
      class={['absolute ring-2 ring-background', place]}
    />
  {/if}
{/snippet}

{#snippet menuButton(
  props: Record<string, unknown>,
  Glyph: typeof MenuIcon,
  name: string,
)}
  {#if shown.length > 0}
    <Button
      {...props}
      variant="ghost"
      aria-expanded={open}
      aria-label={connection === 'offline'
        ? `${name}, ${t('shell.offline')}`
        : name}
      class={[tabClass, 'h-auto! gap-0.5! px-0! py-1! text-xs!']}
    >
      <Glyph aria-hidden="true" class="size-6!" />
      <span class="max-w-full truncate">{t('shell.menu')}</span>
      {@render offlineDot('top-1 right-1/4')}
    </Button>
  {:else}
    <Button
      {...props}
      variant="ghost"
      size="icon-lg"
      aria-expanded={open}
      label={name}
    >
      <Glyph aria-hidden="true" class="size-6" />
    </Button>
  {/if}
{/snippet}

<nav
  aria-label={t('shell.nav')}
  data-slot="phone-bar"
  class={[
    'min-h-16 items-center border-t border-border bg-background pb-safe-bottom-2',
    shown.length > 0
      ? 'flex gap-0.5 px-1 pt-1'
      : 'grid grid-cols-bar gap-1 px-2 pt-2',
  ]}
>
  {#each shown as item (item.id)}
    {@const Icon = item.icon}
    {@const current =
      isCurrent(item.href, currentPath) ||
      item.children?.some((child) => isCurrent(child.href, currentPath))}
    <a
      href={item.href}
      onclick={() => {
        open = false;
      }}
      aria-current={current ? 'page' : undefined}
      class={[
        tabClass,
        current
          ? 'bg-selected text-selected-foreground'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      ]}
    >
      {#if Icon}
        <Icon aria-hidden="true" class="size-6 shrink-0" />
      {/if}
      <span class="max-w-full truncate">{item.label}</span>
    </a>
  {:else}
    <span
      class="relative flex w-fit min-w-0 items-center self-center px-2"
      title={connection === 'offline' ? t('shell.offlineDetail') : undefined}
    >
      <ConnectLogo size="sm" label={productName} />
      {@render offlineDot('top-0 right-1')}
    </span>
  {/each}

  <Sheet
    bind:open
    onOpenChange={(value) => {
      if (value) expandedSections.clear();
    }}
  >
    {#if open}
      <!-- SheetClose, not the trigger again: bits-ui's trigger only opens. -->
      <SheetClose>
        {#snippet child({ props })}
          {@render menuButton(
            props as Record<string, unknown>,
            XIcon,
            t('shell.closeMenu'),
          )}
        {/snippet}
      </SheetClose>
    {:else}
      <SheetTrigger>
        {#snippet child({ props })}
          {@render menuButton(
            props as Record<string, unknown>,
            MenuIcon,
            t('shell.menu'),
          )}
        {/snippet}
      </SheetTrigger>
    {/if}

    <!-- preventScroll/trapFocus false: bits-ui has no non-modal option, so
         this skips its scroll lock and focus trap to keep the bar reachable. -->
    <SheetContent
      side="bottom"
      showCloseButton={false}
      preventScroll={false}
      trapFocus={false}
      onOpenAutoFocus={(event: Event) => {
        // Default focus moves to the connection glyph, opening its tooltip over the list.
        event.preventDefault();
      }}
      class={sheetContentClass}
      overlayClass={sheetOverlayClass}
    >
      <!-- One flex child: SheetContent's own gap-4 always wins the Tailwind
           cascade over a caller class, so a lone child avoids a gap. -->
      <div class="flex min-h-0 flex-1 flex-col">
        <SheetHeader
          class="flex-row items-center justify-between border-b border-border py-2"
        >
          <!-- A nested span, not a class on SheetTitle: Tailwind always
               orders text-base before its own text-lg, so a class here would lose. -->
          <SheetTitle
            ><span class="text-base">{t('shell.menu')}</span></SheetTitle
          >
          <span class="flex items-center gap-1">
            <ConnectionStatus state={connection} />
            <ThemeToggle />
            <UserMenu {principal} {principalDetail} {onSignOut} />
          </span>
        </SheetHeader>
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ul class="flex flex-col gap-1 p-4">
            {#each items as item (item.id)}
              {@render row(item, true)}
            {/each}
            {#if settings !== undefined}
              {@render row(settings, true)}
            {/if}
          </ul>
        </div>
      </div>
    </SheetContent>
  </Sheet>

  <span class="flex shrink-0 items-center justify-end gap-1">
    {@render bell?.()}
  </span>
</nav>
