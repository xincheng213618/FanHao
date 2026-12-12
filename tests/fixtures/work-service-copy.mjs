import { registerHooks } from "node:module";

let copyId = 0;

// Only the requested fixture URL receives the alternate service body. Node
// resolves its imports relative to the real file, including aliases and any
// dependencies introduced after the legacy algorithm was captured.
export async function importWorkServiceCopy(url, source) {
  const copy = new URL(url);
  copy.searchParams.set("work-service-fixture", String(++copyId));
  const hooks = registerHooks({
    load(id, context, nextLoad) {
      if (id !== copy.href) return nextLoad(id, context);
      return { format: "module", source, shortCircuit: true };
    }
  });
  try {
    return await import(copy.href);
  } finally {
    hooks.deregister();
  }
}
