// Where a name over several lines may break. A browser breaks after a hyphen of
// its own accord and never after an underscore, which is what most print files
// are named with, so it would cut the last word that fits in two.

/** The text cut after each run of `_` and `-`. Joined, the parts are the text. */
export const nameParts = (text: string): string[] =>
  text.match(/[^_-]+[_-]*|[_-]+/gu) ?? [];

/** The same for the end of a name, whose extension stays in one part. */
export const extensionParts = (text: string): string[] => {
  const dot = text.lastIndexOf('.');
  if (dot < 0) return nameParts(text);

  return [...nameParts(text.slice(0, dot)), text.slice(dot)];
};
