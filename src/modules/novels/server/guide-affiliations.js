// Keep a full local index and a bounded prompt. A long biography must not
// crowd the remaining cast out of the model's one grouping request.
const text = s => typeof s === "string" ? s.trim() : "";
const linked = /(?:任职|就职|入职|加入|任教|任命|任为|担任|创办|创立|供职|受雇|效力|成员|老板|掌柜|总监|记者|编辑|摄影师|员工|弟子|门人|案件|风波|事件|行动|之战|之旅)/u;
const outsider = /(?:采访|拜访|访问|参观|调查|前往|造访|对抗|潜入|敌对|袭击|举报|追查|监视|路过|离开|抵达|拒绝|假冒|试图|打算|希望|可能|据称|传言|误以为|误传|并未|并不|尚未|没有|不是|无意|不曾|欲加入|想要加入)/u;
const incident = /(?:案件?|风波|事件|行动|调查|往事|聚会|之战|之旅)$/u;
const employment = /(?:加入|供职于?|就职于?|入职|任职于?|任教于?|创办|创立|掌管|效力于?|受雇于?|出任|担任|成为|调入)(?:了|过)?$/u;
const position = /^(?:的|担任|任职为?)?(?:任职|工作|供职|任教|成员|董事|员工|经理|老板|总监|主任|记者|编辑|摄影师|教授|老师|教师|研究员|负责人|职员|弟子|门人|掌门|队长|队员|社长|主编|创始人|设计师|同事|学生)/u;

export function membershipEvidence(person, theme) {
  return person.support.some(line => {
    const at = line.indexOf(theme);
    if (at < 0) return false;
    const before = line.slice(0, at), after = line.slice(at + theme.length);
    if (incident.test(theme)) return !/否认|没有|未参与|无关/u.test(line);
    if (outsider.test(before) || /^(?:的)?(?:访客|采访对象|对手|敌人|客户|顾客|参观|采访|调查|办事)/u.test(after)) return false;
    return employment.test(before) || position.test(after);
  });
}

export function buildRoster(characters, facts, relationships, clauses, relationKind) {
  const roster = new Map(), cast = [];
  const names = new Set(characters.map(c => text(c?.name)).filter(Boolean));
  for (const card of characters) {
    const name = text(card?.name), role = text(card?.role), bio = text(card?.bio);
    if (!name || roster.has(name) || !(role || bio)) continue;
    const intro = clauses(role + "。" + bio.split(/[。！？\n]/u)[0]);
    const owned = part => ![...names].some(other => other !== name && part.includes(other) && !name.includes(other));
    // Short quotes can describe a third party. Use only attributable clauses.
    const quotes = (Array.isArray(card.sources) ? card.sources : [])
      .flatMap(row => clauses(text(row?.evidence))).filter(line => line.includes(name));
    const details = (facts?.get(name) || []).flatMap(clauses);
    const support = [...new Set([...clauses(bio), ...details, ...quotes].filter(owned))];
    const leads = [...new Set([...intro, ...support.filter(line => linked.test(line) && !outsider.test(line))])];
    roster.set(name, { name, rank: roster.size, intro, clauses: intro, support, leads, bio, links: new Map() });
    if (roster.size >= 140) break;
  }
  for (const edge of relationships || []) {
    if (edge?.status !== "confirmed" || !text(edge.evidence) || edge.from === edge.to) continue;
    const a = roster.get(edge.from), b = roster.get(edge.to), kind = relationKind(edge.type);
    if (!a || !b || !kind) continue;
    for (const [person, other] of [[a, b], [b, a]]) {
      if (!person.links.has(other.name)) person.links.set(other.name, new Set());
      person.links.get(other.name).add(kind);
      person.leads.unshift(edge.to + "是" + edge.from + "的" + edge.type);
    }
  }

  let remaining = 15400;
  for (const p of roster.values()) {
    const budget = Math.floor(remaining / (roster.size - cast.length));
    const item = { name: p.name, description: "" };
    const room = budget - JSON.stringify(item).length - 1;
    if (room <= 0) break;
    const full = [...new Set([...p.leads, p.bio])].filter(Boolean).join("。");
    let description = full.slice(0, room);
    while (description && JSON.stringify(description).length > room + 2) description = description.slice(0, -1);
    if (!description) break;
    item.description = description;
    remaining -= JSON.stringify(item).length + 1;
    cast.push(item);
  }
  for (const p of [...roster.values()].slice(cast.length)) roster.delete(p.name);
  return { roster, cast };
}

// An abbreviated company name is useful only when the two people are also
// linked and there is just one longer form. Do not merge by shared suffix.
export function companyAlias(person, theme, peers) {
  if (!/^.{2,}公司$/u.test(theme)) return false;
  const stem = theme.replace(/(?:连锁|有限责任|有限)?公司$/u, "");
  if (stem.length < 2) return false;
  const short = stem + "公司";
  const forms = ["连锁", "有限责任", "有限"].map(part => stem + part + "公司")
    .filter(word => peers.some(p => p.intro.some(line => line.includes(word))));
  if (forms.length !== 1 || ![short, forms[0]].includes(theme)) return false;
  const has = (p, word) => p.intro.some(line => line.includes(word) && !outsider.test(line) &&
    position.test(line.slice(line.indexOf(word) + word.length)));
  if (!has(person, theme === short ? forms[0] : short)) return false;
  return peers.some(p => p !== person && has(p, theme) && (person.links.has(p.name) ||
    p.intro.some(line => line.includes(person.name)) || person.intro.some(line => line.includes(p.name))));
}

// No new relationship inference. Only use explicit, reviewed immediate family
// ties when the model supplied no usable heading. Keep isolated people visible.
export function familyGroups(roster) {
  const options = [];
  for (const p of roster.values()) {
    const close = [...p.links].filter(([, kinds]) => kinds.has("family")).map(([name]) => roster.get(name)).filter(Boolean);
    if (!close.length || close.length + 1 === roster.size || p.name.length > 24) continue;
    options.push({ title: p.name + "一家", accepted: [p, ...close].sort((a, b) => a.rank - b.rank) });
  }
  return options.sort((a, b) => b.accepted.length - a.accepted.length);
}
