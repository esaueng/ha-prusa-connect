<!--
  Asks what to do with a model opened from Storage while the plate still
  holds parts: add it beside them, or start a new plate with it. Closed
  without an answer, the plate stays as it is.
-->
<script lang="ts">
  import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';

  let {
    name,
    parts,
    t,
    onAdd,
    onNew,
    onClose,
  }: {
    /** The file being opened. */
    name: string;
    /** How many parts the plate holds. */
    parts: number;
    t: Translate;
    onAdd: () => void;
    onNew: () => void;
    onClose: () => void;
  } = $props();
</script>

<Dialog
  open
  onOpenChange={(next: boolean) => {
    if (!next) onClose();
  }}
>
  <DialogContent data-module="com.github.aux.prusa3d.server-slicing">
    <DialogHeader>
      <DialogTitle
        ><span class="wrap-anywhere">{t('slicer.open.title', { name })}</span
        ></DialogTitle
      >
      <DialogDescription
        >{t('slicer.open.description', { count: parts })}</DialogDescription
      >
    </DialogHeader>
    <DialogFooter>
      <Button variant="secondary" size="md" onclick={onNew}
        >{t('slicer.open.new')}</Button
      >
      <Button size="md" onclick={onAdd}>{t('slicer.open.add')}</Button>
    </DialogFooter>
  </DialogContent>
</Dialog>
