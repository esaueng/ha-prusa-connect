import { ModelLimitError, ModelReadError } from './import-limits';
import { ThreeMFRoleError } from './three-mf-roles';

/**
 * The catalogue key of the text the page shows for a file it could not read.
 * `reading` is true while the file itself was still being fetched.
 */
export const importFaultKey = (error: unknown, reading: boolean): string => {
  if (error instanceof ModelReadError) return `slicer.prepare.${error.reason}`;
  if (error instanceof ModelLimitError)
    return error.limit
      ? `slicer.prepare.limit.${error.limit}`
      : 'slicer.prepare.modelLimit';
  if (error instanceof ThreeMFRoleError) return 'slicer.prepare.partRoles';
  return reading
    ? 'slicer.prepare.storageReadFailed'
    : 'slicer.prepare.badModel';
};
