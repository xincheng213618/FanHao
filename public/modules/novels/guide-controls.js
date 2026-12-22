export function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function button(text, action, className = "") {
  const control = element("button", className, text);
  control.type = "button";
  control.addEventListener("click", action);
  return control;
}

export function searchField(label) {
  const input = element("input", "guide-search");
  input.type = "search";
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  return input;
}


// A named group is an index into the original records. Anything the
// classifier did not resolve stays accessible in its original order.
export function groupRecords(records, sections, key, field, rest) {
  const pending = new Map(records.map(item => [item[key], item]));
  const groups = [];
  for (const group of sections || []) {
    if (!group?.title || !Array.isArray(group[field])) continue;
    const rows = [];
    for (const label of group[field]) {
      if (!pending.has(label)) continue;
      rows.push(pending.get(label));
      pending.delete(label);
    }
    if (rows.length) groups.push({ title: group.title, rows });
  }
  if (!groups.length) return [{ title: "", rows: records }];
  if (pending.size) groups.push({ title: rest, rows: [...pending.values()] });
  return groups;
}

export function goTo(node) {
  node.tabIndex = -1;
  node.focus({ preventScroll: true });
  node.scrollIntoView({ block: "start", behavior: "instant" });
}
