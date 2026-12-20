import { BROWSE_FILTERS } from "../../../../js/work-browse.js?v=assets-afc67189f320";
import { openFanhaoSheet } from "../../sheet.js?v=assets-afc67189f320";

export function openBrowseFilters({ trigger, selected, search, apply }) {
  const { panel, close } = openFanhaoSheet({ title: "筛选作品", trigger });
  panel.classList.add("fanhao-filter-sheet");
  const list = document.createElement("div");
  list.className = "fanhao-filter-groups";
  const hint = document.createElement("p");
  hint.textContent = search ? "点选包含，再点排除，第三次取消。多项同时生效。" : "可多选，作品需同时满足所选条件。";
  list.append(hint);
  const draft = new Set(selected);
  const controls = new Map();
  for (const [group, entries] of BROWSE_FILTERS) {
    const section = document.createElement("section");
    const heading = document.createElement("strong");
    heading.textContent = group;
    section.append(heading);
    for (const [key, label] of Object.entries(entries)) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => {
        if (draft.delete(key)) {
          if (search) draft.add("not:" + key);
        } else if (!draft.delete("not:" + key)) {
          if (key === "localOnly") draft.delete("missingLocal");
          if (key === "missingLocal") draft.delete("localOnly");
          draft.add(key);
        }
        sync();
      });
      controls.set(key, button);
      section.append(button);
    }
    list.append(section);
  }
  const actions = document.createElement("footer");
  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = "重置";
  reset.addEventListener("click", () => { draft.clear(); sync(); });
  const submit = document.createElement("button");
  submit.type = "button";
  submit.addEventListener("click", () => {
    const changed = selected.length !== draft.size || selected.some(key => !draft.has(key));
    if (close(!changed) && changed) apply([...draft].join(","));
  });
  function sync() {
    for (const [key, button] of controls) {
      const excluded = draft.has("not:" + key);
      button.classList.toggle("excluded", excluded);
      button.setAttribute("aria-pressed", String(excluded || draft.has(key)));
      button.setAttribute("aria-label", (excluded ? "排除" : "") + button.textContent);
    }
    submit.textContent = draft.size ? "应用筛选（" + draft.size + "）" : "显示全部";
  }
  sync();
  actions.append(reset, submit);
  panel.append(list, actions);
}
