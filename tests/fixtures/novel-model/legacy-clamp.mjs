// Frozen verbatim from src/modules/novels/server/store.js, 2026-08-30.

function clampReadingProgress(database, bookId, chapterCount) {
  const progress = database
    .prepare("SELECT chapter_index, scroll_ratio, updated_at FROM novel_reading_state WHERE book_id = ?")
    .get(bookId);
  if (!progress) return;
  if (chapterCount <= 0) {
    database.prepare("DELETE FROM novel_reading_state WHERE book_id = ?").run(bookId);
    return;
  }
  const previousIndex = Math.max(1, Number(progress.chapter_index || 1));
  const chapterIndex = Math.min(previousIndex, chapterCount);
  database
    .prepare(
      `
      UPDATE novel_reading_state
      SET chapter_id = ?, chapter_index = ?, scroll_ratio = ?, updated_at = ?
      WHERE book_id = ?
    `
    )
    .run(
      chapterId(bookId, chapterIndex),
      chapterIndex,
      chapterIndex === previousIndex ? Number(progress.scroll_ratio || 0) : 0,
      progress.updated_at || new Date().toISOString(),
      bookId
    );
}

function chapterId(bookId, index) {
  return `${bookId}-${String(index).padStart(5, "0")}`;
}

export { clampReadingProgress, chapterId };
