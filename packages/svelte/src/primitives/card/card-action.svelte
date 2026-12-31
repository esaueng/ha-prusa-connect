<!--
  A control or a status mark in the header: a badge, a menu button.

  It sits on its own row under the title while the header is narrow, and moves
  to the right of the title once the header clears 20rem.
-->
<script lang="ts">
  import type { CardActionProps } from './types';

  let { class: className, children, ...rest }: CardActionProps = $props();
</script>

<div
  data-slot="card-action"
  class={[
    'col-start-1 row-start-3 self-start justify-self-start @xs/card-header:col-start-2 @xs/card-header:row-span-2 @xs/card-header:row-start-1 @xs/card-header:justify-self-end',
    className,
  ]}
  {...rest}
>
  {@render children?.()}
</div>
