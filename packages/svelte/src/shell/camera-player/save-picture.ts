// A camera's picture as a file.

const EXTENSION: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

const two = (value: number): string => String(value).padStart(2, '0');

/**
 * The file's name: the printer and when the picture was taken, in this
 * browser's time zone. The parts sort by time, and no letter needs escaping on
 * any file system.
 */
export const pictureName = (
  printer: string,
  taken: number,
  type: string,
): string => {
  const at = new Date(taken);
  const day = [at.getFullYear(), two(at.getMonth() + 1), two(at.getDate())];
  const time = [at.getHours(), at.getMinutes(), at.getSeconds()].map(two);
  const name = printer
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  return `${name === '' ? 'camera' : name}_${day.join('-')}_${time.join('-')}.${EXTENSION[type] ?? 'jpg'}`;
};

/** Hands the picture to the browser as a download. */
export const savePicture = (
  picture: Blob,
  printer: string,
  taken: number,
): void => {
  const url = URL.createObjectURL(picture);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = pictureName(printer, taken, picture.type);
  anchor.click();
  // Some browsers start to read the file after the click returns.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
};
