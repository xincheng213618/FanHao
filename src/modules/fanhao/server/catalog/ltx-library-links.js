import { createCanonicalPersonReader, hasIdentityTable } from "../people/person-identity.js";

export function resolveLtxLibraryWorkIds(db, keys, hasLibraryWork) {
  const byCode = new Map();
  if (!db || !keys.size || !hasLibraryWork) return byCode;
  const rows = db.prepare(`
    SELECT wanted.value AS key, CAST(MIN(w.id) AS TEXT) AS id
    FROM json_each(?) wanted
    CROSS JOIN works w ON w.code_search = wanted.value
    GROUP BY wanted.value
    HAVING COUNT(*) = 1
  `).all(JSON.stringify([...keys]));
  for (const { key, id } of rows) {
    if (hasLibraryWork(id)) byCode.set(key, id);
  }
  return byCode;
}

export function resolveLtxActorPersonIds(db, actors, normalizePersonName, createPersonLinkCheck) {
  if (!db || !actors.size || !normalizePersonName || !hasIdentityTable(db, "people")) return {};
  const matching = new Map();
  for (const actor of actors) {
    const key = normalizePersonName(actor);
    if (key && !matching.has(key)) matching.set(key, new Set());
  }
  const people = db.prepare("SELECT id, name, display_name FROM people").all();
  const knownPersonIds = new Set(people.map(({ id }) => String(id)));
  const canonicalPerson = createCanonicalPersonReader(db);
  const resolved = new Map();
  function add(value, personId) {
    const matches = matching.get(normalizePersonName(value));
    if (!matches) return;
    if (!resolved.has(personId)) {
      try { resolved.set(personId, canonicalPerson(personId)); }
      catch { resolved.set(personId, ""); }
    }
    const id = resolved.get(personId);
    if (id && knownPersonIds.has(id)) matches.add(id);
  }
  for (const { id, name, display_name: displayName } of people) {
    add(name, id);
    add(displayName, id);
  }
  if (hasIdentityTable(db, "person_aliases")) {
    const aliases = db.prepare("SELECT person_id AS id, alias FROM person_aliases").all();
    for (const { id, alias } of aliases) add(alias, id);
  }
  const canLinkPerson = createPersonLinkCheck?.();
  const allowed = new Map();
  return Object.fromEntries([...actors].flatMap((actor) => {
    const matches = matching.get(normalizePersonName(actor));
    if (matches?.size !== 1) return [];
    const id = matches.values().next().value;
    if (!allowed.has(id)) allowed.set(id, canLinkPerson ? canLinkPerson(id) : true);
    return allowed.get(id) ? [[actor, id]] : [];
  }));
}
