import assert from "node:assert/strict";
import { createWorkInfoCacheFixture } from "./fixtures/work-info-cache-recovery.mjs";

const fixture = createWorkInfoCacheFixture({
  count: 512, nativeWorkRows: true,
  dependencies: { primeWorkInfoFacets: works => fixture.info.primeFacetRows(works) }
});
const { state, person, personDetail, works, info } = fixture;
const reads = [];
const prepare = state.db.prepare;
state.db.prepare = function(sql, ...args) {
  const statement = prepare.call(this, sql, ...args);
  if (sql.includes("w.fields_json") && sql.includes("FROM local_works lw") && !sql.includes("w.title")) {
    const all = statement.all.bind(statement);
    statement.all = (...ids) => {
      const rows = all(...ids);
      reads.push(rows.length);
      return rows;
    };
  }
  return statement;
};
try {
  person.works = works.slice(0, 7).map(work => work.id);
  person.workCount = person.works.length;
  const page = personDetail.detailPayload("1", new URL("http://fixture.test/api/people/1?limit=4&traitScope=person&sort=popularityDesc"));
  assert.equal(page.total, 7);
  assert.equal(page.works.length, 4);
  assert.deepEqual(reads, [7], "a person request reads only their works once, including off-page filter options");

  const projected = info.withReadStatus(() => {
    info.primeFacetRows([works[0], works[0], works[1], { id: "001" }, { id: "900" }, { id: "remote:1" }]);
    return info.withReadStatus(() => {
      info.primeFacetRows(works.slice(1, 4));
      return ["1", "2", "3", "4", "001", "900", "remote:1"].map(info.facetRow);
    }).value;
  });
  assert.equal(projected.cacheable, true);
  assert.deepEqual(reads, [7, 2, 2], "nested requests reuse matching IDs, including misses");
  assert.equal(state.db.isTransaction, false);
  assert.equal(info.facetRow("501").work_id, "501");
  assert.deepEqual(projected.value, ["1", "2", "3", "4", "001", "900", "remote:1"].map(info.facetRow));
  assert.deepEqual(reads, [7, 2, 2, 512], "scoped reads must not populate the global index");
  info.withReadStatus(() => info.primeFacetRows(works.slice(0, 2)));
  assert.equal(reads.length, 4, "a warm global index needs no subset query");
  console.log("work-facet-subset: person scope, nested reads, projection and full index OK");
} finally {
  fixture.close();
}
