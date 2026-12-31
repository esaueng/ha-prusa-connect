import { formatNumber } from '@prusa/connect-ui/i18n';

/** A score from 0 to 1, as a person reads it. */
export const percent = (score: number): string =>
  formatNumber(score, { style: 'percent', maximumFractionDigits: 0 });
