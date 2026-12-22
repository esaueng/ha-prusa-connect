import type { Snippet } from 'svelte';

import type { NavGroup } from '../../slots';
import type { ConnectionState } from '../connection-status';
import type { RailNavItem } from '../rail';

export interface PhoneBarProps {
  productName: string;
  items: readonly RailNavItem[];
  groups?: readonly NavGroup[] | undefined;
  /**
   * The ids of the items the bar itself shows, in this order, beside the menu
   * that holds every item. An id with no item is left out. Without any, the
   * bar shows the product's mark and the menu.
   */
  tabs?: readonly string[] | undefined;
  settings?: RailNavItem | undefined;
  currentPath: string;
  connection: ConnectionState;
  principal?: string | undefined;
  /** A second line under the name in the account menu. */
  principalDetail?: string | undefined;
  onSignOut?: (() => void) | undefined;
  bell?: Snippet | undefined;
}
