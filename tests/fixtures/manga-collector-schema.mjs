import { readFileSync } from "node:fs";

// The Python parser normalizes physical line endings, including those inside
// triple-quoted strings. SQLite preserves the resulting SQL in sqlite_schema.
export function mangaCollectorSchema(source = readFileSync(new URL("../../tools/manga_collector.py", import.meta.url), "utf8")) {
  const schema = /    schema = """([\s\S]*?)    """/u.exec(source.replace(/\r\n?/g, "\n"))?.[1];
  for (const table of ["manga_comics", "manga_chapters", "manga_images"]) {
    if (!schema?.includes("CREATE TABLE IF NOT EXISTS " + table + " (")) {
      throw new Error("Unable to extract the manga collector schema for " + table);
    }
  }
  return schema;
}
