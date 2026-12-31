// How many pictures a camera wall draws side by side where nobody can scroll.

/** The width a picture reads well at, in pixels. */
const WIDTH = 256;
/** The narrowest picture that still shows what the printer does. */
const LEAST_WIDTH = 140;

/**
 * The fewest pictures across, none narrower than `WIDTH` to start with, that
 * put every picture inside the height. Pictures get narrower for that down to
 * `LEAST_WIDTH`. Past it the wall is too small for them, and the last rows
 * are cut off at its edge.
 */
export const picturesAcross = (
  count: number,
  width: number,
  height: number,
  gap: number,
): number => {
  const fitting = (least: number): number =>
    Math.max(1, Math.floor((width + gap) / (least + gap)));
  const tall = (across: number): number => {
    const rows = Math.ceil(count / across);
    const picture = (width - (across - 1) * gap) / across;

    return (rows * picture * 9) / 16 + (rows - 1) * gap;
  };

  const most = fitting(LEAST_WIDTH);
  let across = fitting(WIDTH);
  while (across < most && tall(across) > height) across += 1;

  return across;
};
