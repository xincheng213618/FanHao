export const isATag = value => value === "[A]" || value === "A";
export const hasATag = book => Array.isArray(book?.localMarkers) ? book.localMarkers.includes("A")
  : isATag(book?.category) || Boolean(book?.tags?.some?.(isATag));
