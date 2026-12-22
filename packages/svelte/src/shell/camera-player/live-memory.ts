// The cameras this browser was left watching live, so a page starts them live
// again. A camera nobody chose starts on its still, because some cameras serve
// one viewer.
import {
  browserStorage,
  readRemembered,
  type RememberedStorage,
  writeRemembered,
} from '../../remembered';

const KEY = 'cameras.live';

const read = (storage: RememberedStorage | null): string[] => {
  try {
    const held: unknown = JSON.parse(readRemembered(storage, KEY) ?? '[]');

    return Array.isArray(held)
      ? held.filter((name) => typeof name === 'string')
      : [];
  } catch {
    return [];
  }
};

/** Whether the camera was left on its live view. */
export const wasLive = (
  camera: string,
  storage: RememberedStorage | null = browserStorage(),
): boolean => read(storage).includes(camera);

export const rememberLive = (
  camera: string,
  on: boolean,
  storage: RememberedStorage | null = browserStorage(),
): void => {
  const others = read(storage).filter((name) => name !== camera);
  writeRemembered(
    storage,
    KEY,
    JSON.stringify(on ? [...others, camera] : others),
  );
};
