// The pages of the app this module sends a person to.
import { printerHref } from '@prusa/connect-ui/shell';
import { moduleTabId, type ModuleHost } from '@prusa/connect-ui/slots';

/** The pane with the model, under Settings > Extensions. */
export const settingsHref = ({ namespace }: ModuleHost): string =>
  `/settings/extensions/${namespace}/${moduleTabId(namespace, 'detector')}`;

/** The Cameras tab of a printer, where a camera's pictures are kept. */
export const camerasHref = (printer: string): string =>
  printerHref(printer, 'cameras');

/** The Spaghetti tab of a printer. */
export const tabHref = ({ namespace }: ModuleHost, printer: string): string =>
  printerHref(printer, moduleTabId(namespace, 'spaghetti'));
