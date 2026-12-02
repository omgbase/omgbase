// Differential conformance (ADR-013): every query must return the SAME result
// whether run through the tier-3 SQLite pushdown planner or the pure in-memory
// engine. This is the guardrail that lets the planner push work into SQL — any
// divergence (a mistranslated predicate, a params-order bug) fails here.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "../../src/core/store/store.js";
import { ensureRepo } from "../../src/core/attach.js";
import { processCheckpoint } from "../../src/sync/checkpoint.js";
import { ingestFile } from "../../src/core/ingest.js";
import { oqxRun } from "../../src/oqx/run.js";
import { SQLiteQueryPlanner } from "../../src/oqx-js/planner.js";
import { parse } from "@omgbase/oqx";
import "../../src/format/index.js";

const DIR = fileURLToPath(new URL("./fixtures/alchemy/", import.meta.url));
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) { const f = join(dir, e); if (statSync(f).isDirectory()) out.push(...walk(f)); else if (e.endsWith(".md")) out.push(f); }
  return out.sort();
}
let store: Store, repoId: string;
beforeAll(() => { store = new Store({ path: ":memory:" }); repoId = ensureRepo(store, "alchemy", DIR); processCheckpoint(store, repoId, DIR, walk(DIR).map((f) => ({ path: relative(DIR, f) }))); });
afterAll(() => store.close());

// Queries spanning the surface: pushable scalar leaves (path ==/startsWith),
// non-pushable (bare props, nested ops), every consumer, order by, follow,
// distinct, correlation, and each target. Each must agree planned vs in-memory.
const QUERIES: string[] = [
  // pushable path predicates (the planner reduces the scan in SQL)
  'from docs where _path == "index.md"',
  'from docs where _path.startsWith("substances/")',
  'from docs where _path.startsWith("substances/") && _path.endsWith("mercury.md")',
  'from docs where _path != "index.md"',
  'from blocks where _path.startsWith("lab/")',
  'from nodes where _path.startsWith("processes/")',
  'from links where _path.startsWith("index")',
  // pushable composed with a non-pushable residual (mixed)
  'from docs where _path.startsWith("substances/") && "substance" in list(_tags)',
  'from docs where _path.startsWith("processes/") && _nodes exists { where _kind == "md:task" }',
  // non-pushable (falls fully to in-memory)
  'from docs where type == "substance"',
  'from docs where layer == "canon"',
  'from docs where era < 1000',
  // range membership (declined by the planner → in-memory both ways, must agree)
  'from docs where era in 800..1680',
  'from docs where era in 800...1680',
  'from docs where era in 1600..',
  'from docs where era in ..300',
  'from docs where era in 1600..1700 && type == "practitioner"', // mixed: type pushed to SQL, range left residual
  // range-VALUED frontmatter (window: ISO-date range, stage_range: numeric range)
  'from docs where "2026-01-15" in range(window)', // range() coerces → residual, in-memory both ways
  'from docs where 2 in range(stage_range)',
  'from docs where window == "2026-01-01..2026-01-31"', // a bare range-valued prop is a plain string → pushable, agrees
  'from docs where stage_range == "1..4"',
  'from docs where !verified',
  'from docs where _nodes exists { where _kind == "md:task" && !_attrs.checked }',
  'from blocks where _type == "task" && _doc.type == "lab-note"',
  'from nodes where _kind == "md:section"',
  'from docs where _format == "markdown"',          // a docs COLUMN, not a property
  'from nodes where _kind == "md:task" && _attrs.checked == true',   // boolean param → 1/0
  'from nodes where _kind == "md:task" && _attrs.checked == false',
  // flattened attrs: a bare identifier reads attrs.<key> on nodes/blocks; planned
  // (json_extract) must equal in-memory for the SAME queries the attrs.<k> form covers
  'from nodes where _kind == "md:task" && checked == true',
  'from nodes where _kind == "md:task" && checked == false',
  'from nodes where _kind == "md:task" && !checked',
  'from blocks where _type == "task" && checked == false',
  'from nodes where _kind == "md:section" && level == 1',
  'from docs where _nodes exists { where _kind == "md:task" && !checked }',
  'select _path, checked from nodes where _kind == "md:task" && checked == false',
  // consumers
  'docs count { where _path.startsWith("substances/") }',
  'docs exists { where _path == "index.md" }',
  'docs first { where type == "practitioner" order by era desc }',
  'select _path, layer from docs where type == "substance"',
  // order by + pagination surface
  'from docs where type == "practitioner" order by era asc',
  'from docs order by _path',
  // distinct
  'select distinct type from docs',
  'select k: _nodes collect distinct { select _kind } from docs where _path == "processes/magnum-opus.md"',
  'from docs where _nodes count distinct { select _kind } == 3',
  // values / $it (top-level values is shaped by the runner; nested by the engine)
  'select era values from docs where type == "practitioner" order by era asc',
  'select distinct type values from docs',
  'docs first { select _path values where type == "practitioner" order by era desc }',
  'select tags: _tags collect { $it values where $it != "substance" } from docs where type == "substance"',
  'from docs where _tags exists { where $it == "tria-prima" }',
  // none / limit / offset (top-level bounds are applied by the runner, nested by the engine)
  'from docs where type == "substance" && _nodes none { where _kind == "md:task" }',
  'docs none { where type == "nope" }',
  'from docs where type == "practitioner" order by era desc limit 2',
  'from docs where type == "practitioner" order by era desc limit 2 offset 1',
  'select distinct type values from docs limit 2',
  'from docs where _nodes exists { where _kind == "md:task" offset 3 }',
  'docs first { select _path values where type == "practitioner" order by era asc offset 1 }',
  // entries() / $key (a free call → residual; the store context materializes frontmatter/inline)
  'select fm: entries(_frontmatter) collect { k: $key, v: $it } from docs where _path == "substances/salt.md"',
  'from docs where entries(_frontmatter) exists { where $key == "era" && $it > 1600 }',
  'select ks: entries(_inline) collect { $key values } from docs where entries(_inline) exists { }',
  'select _path from nodes where _kind == "md:task" && entries(_attrs) exists { where $key == "checked" && $it }',
  'select h: _nodes collect { select _name values where _kind == "md:section" order by first_ordinal limit 2 } from docs where _path == "processes/magnum-opus.md"',
  // follow (planner declines → in-memory both ways, still must agree)
  'from docs where _path == "substances/philosophers-stone.md" follow distinct _out_links collect { from _dst }',
  'select n: _name, d: $depth from nodes where _kind == "md:section" && _name == "The magnum opus" follow $it._children',
  // correlation / lifts
  'select slug from docs where type == "substance" && ^nodes exists { where _kind == "md:wikilink" && _value == ^slug }',
  'select _path, open from docs where _nodes collect { ^open: _value where _kind == "md:task" && !_attrs.checked }',
  // links target
  'select _doc_id, _dst_path from links where _predicate == "references"',
  // nested blocks over a ROOT SCAN with a correlated / constant equality: the
  // store answers these from SQLite indexes (oqx-js/store-index.ts) instead of
  // materializing `^<target>` — results must not move an inch
  'select _path, cited: ^docs collect { _path where _out_links exists { where _dst_path == ^^_path } } from docs',
  'select name, orders: ^docs collect { _path where type == "order" && customer == ^_path } from docs where type == "customer"',
  'from docs where _path == "index.md" follow _out_links collect { from _dst }, ^docs collect { where after.contains(^_path) }',
  'select _path, same_type: ^docs collect { _path where type == ^type && _path != ^_path } from docs',
  'select _path, same_era: ^docs collect { _path where era == ^era } from docs where type == "practitioner"',
  'select _path, same_layer: ^docs collect { _path values where layer == ^layer } from docs',
  'from docs where ^docs count { where layer == ^layer } > 3',
  'from docs where ^docs exists { where _title == ^_title && _id != ^_id }',
  'select _path, by_title: ^docs collect { _path values where _title == ^_title } from docs where type == "process"',
  'select _path, self: ^docs first { _path values where _path == ^_path } from docs',
  'select _path, by_id: ^docs single { _path values where _id == ^_id } from docs where type == "substance"',
  // mixed value kinds on one property: a number probe against a string property
  // (and the reverse) matches nothing; an absent probe matches the documents
  // lacking the key (the in-memory fallback)
  'select _path, s: ^docs collect { _path where slug == ^era } from docs where type == "practitioner"',
  'select _path, e: ^docs collect { _path where era == ^slug } from docs where type == "substance"',
  'from docs where ^docs none { where era == ^type }',
  'select _path, no_era: ^docs collect { _path values where era == ^nope } from docs where _path == "index.md"',
  'select _path, no_slug: ^docs collect { _path where slug == null } from docs where type == "text"',
  'select _path, l: ^docs collect { _path values where _tags == ^_tags } from docs',
  'select _path, l: ^docs collect { _path values where layer == ^_tags } from docs',
  // the other targets as receivers: a links-target correlated block, blocks by doc_id, nodes by kind
  'select _path, inbound: ^links collect { _doc_id where _dst_id == ^_id } from docs',
  'select _path, outbound: ^links collect { _dst_path values where _path == ^_path } from docs',
  'from docs where ^links count { where _path == ^_path } > 2',
  'select _doc_id, same_dst: ^links collect { _doc_id values where _dst_path == ^_dst_path && _id != ^_id } from links where _predicate == "references"',
  'select _id, paragraphs: ^blocks collect { _ordinal values where _doc_id == ^_doc_id && _type == "paragraph" } from blocks where _type == "heading"',
  'from blocks where _type == "heading" && ^blocks count { where _doc_id == ^_doc_id && _type == "paragraph" } > 3',
  'from nodes where _kind == "md:section" && ^nodes count { where _kind == ^_kind } > 10',
  'select _name, same_kind: ^nodes collect { _name values where _kind == ^_kind && _doc_id == ^_doc_id } from nodes where _kind == "md:section"',
  'select _path, by_name: ^nodes collect { _id where _name == ^_name } from nodes where _kind == "md:section" && _name == "Preparation"',
  'select _path, nameless: ^nodes collect { _kind values where _name == ^nope } from nodes where _kind == "md:section" && _name == "Preparation"',
  // group by (oqx 0.24): the planner declines a grouped query whole (even with a
  // pushable `where`), so both paths run in memory — and must still agree
  'select layer, n: count($rows) from docs group by layer order by count($rows) desc, layer',
  'select layer, n: count($rows), eras: collect(era) from docs where _path.startsWith("practitioners/") group by layer',
  'select type, open: $rows count { where _nodes exists { where _kind == "md:task" and not _attrs.checked } } from docs group by type having count($rows) > 1 order by type',
  'select _path, done: $rows count { where checked }, all: count($rows) from blocks where _type == "task" group by _path order by _path',
  'docs count { group by layer }',
  'select _kind values from nodes group by _kind order by _kind',
  // flatten (oqx 0.25): declined whole as well — the fan-out runs in memory on both paths
  'select _path, _tags from docs where type == "process" flatten _tags order by _path, _tags',
  'select _path, t: b._text from docs where layer == "canon" flatten _blocks { where _type == "task" and not checked } as b order by _path, t',
  'select _tags, n: count($rows) from docs where has(_tags) flatten _tags group by _tags order by count($rows) desc, _tags',
];

describe("OQX differential conformance — planned == in-memory", () => {
  for (const q of QUERIES) {
    it(q, () => {
      const planned = oqxRun(store, repoId, q, { limit: 100 });
      const memory = oqxRun(store, repoId, q, { limit: 100, plan: false });
      expect(planned).toEqual(memory);
    });
  }

  // spec/properties §3.4 (1.2): a yaml/json document's top-level mapping is its
  // frontmatter — the same `properties` rows the planner already pushes down —
  // so a bare-key predicate over a YAML file must plan to the same answer the
  // in-memory engine gives. A separate store: the alchemy corpus is Markdown only.
  describe("yaml/json documents (spec/properties §3.4)", () => {
    let yj: Store, yjRepo: string;
    beforeAll(() => {
      yj = new Store({ path: ":memory:" });
      yjRepo = ensureRepo(yj, "yj", null);
      ingestFile(yj, yjRepo, "attn/focus.yaml", "focused_intent: /notes/plan.md\nsince: 2026-10-17\ntitle: Focus\ntags: [attn, now]\nmeta:\n  owner: bb\nn: 3\n");
      ingestFile(yj, yjRepo, "config.json", "{\"name\": \"attn\", \"version\": 2, \"features\": {\"focus\": true}, \"n\": 3}\n");
      ingestFile(yj, yjRepo, "attn/list.yaml", "- a\n- b\n");
      ingestFile(yj, yjRepo, "notes/plan.md", "---\nn: 3\n---\n\n# Plan\n\nThe plan.\n");
      ingestFile(yj, yjRepo, "notes/other.md", "# Other\n\nNot focused.\n");
    });
    afterAll(() => yj.close());
    const YJ_QUERIES = [
      'from docs where focused_intent == "/notes/plan.md"',
      'select focused_intent, since from docs where _path == "/attn/focus.yaml"',
      'from docs where name == "attn" and version == 2',
      'from docs where n == 3 order by _path',
      'from docs where n == 3 and _format != "markdown" order by _path',
      'select _path, o: _data.meta.owner, f: _frontmatter.title, t: _title, tg: _tags from docs where _format == "yaml" order by _path',
      'select _path from docs where _format == "markdown" and ^docs exists { where _path == "/attn/focus.yaml" and focused_intent == ^_path }',
      'select _path, focused: ^docs count { where _path == "/attn/focus.yaml" and focused_intent == ^_path } from docs where _format == "markdown" order by _path',
      'select e: entries(_frontmatter) collect { k: $key, v: $it } from docs where _path == "/config.json"',
      'from docs where entries(_frontmatter) exists { where $key == "version" && $it > 1 }',
      'select _path from docs where entries(_frontmatter) none { } order by _path',
      'from docs where "attn" in list(_tags)',
    ];
    for (const q of YJ_QUERIES) {
      it(q, () => {
        const planned = oqxRun(yj, yjRepo, q, { limit: 100 });
        const memory = oqxRun(yj, yjRepo, q, { limit: 100, plan: false });
        expect(planned).toEqual(memory);
      });
    }
    it("a bare key over a yaml document is answered (not empty)", () => {
      expect(oqxRun(yj, yjRepo, 'from docs where focused_intent == "/notes/plan.md"', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/attn/focus.yaml"]);
    });
  });

  // spec/surface §1.6 (6.9): a bare docs name some document declares as a view
  // is the view's value merged with the authored one — never the properties
  // table alone — and so is `_data.<name>` (6.13: views are part of `_data`),
  // as is the whole `_data` bag. The planner stands aside for a query that
  // reads such a name and the store index offers none, so planned must equal
  // in-memory, and the answers below are the ones the properties table would
  // get WRONG.
  describe("named views (spec/surface §1.6)", () => {
    let vs: Store, vsRepo: string;
    const fence = (name: string, body: string): string => "```oqx view #" + name + "\n" + body + "\n```\n";
    beforeAll(() => {
      vs = new Store({ path: ":memory:" });
      vsRepo = ensureRepo(vs, "views", null);
      ingestFile(vs, vsRepo, "contacts/ada.md", "---\ntype: contact\nstatus: open\nowner: /team/kim.md\n---\n# Ada\n");
      ingestFile(vs, vsRepo, "contacts/ben.md", "---\ntype: contact\nstatus: closed\nowner: /team/kim.md\n---\n# Ben\n");
      ingestFile(vs, vsRepo, "team/kim.md", "---\ntype: person\n---\n# Kim\n");
      // `status` is authored AND a view here: the bare read is the list `["open", 2]`.
      ingestFile(vs, vsRepo, "board.md", "---\ntype: board\nstatus: open\n---\n# Board\n\n" + fence("status", 'docs count { where type == "contact" }') + "\n" + fence("open", 'docs { where type == "contact" and status == "open" }') + "\n" + fence("total", "docs count"));
    });
    afterAll(() => vs.close());
    const VIEW_QUERIES = [
      'docs { select _path where status == "open" }',
      'docs { select _path where type == "board" and status == "open" }',
      'docs { select _path where _path == "/board.md" and total == 4 }',
      'docs { select _path, total where total == 4 }',
      'docs { select _path, n: open count where type == "board" }',
      'docs { select _path, who: open { select _path, status } where _path == "/board.md" }',
      'docs { select _path, d: _data.status, v: _views.status, s: status where type == "board" }',
      'docs { select _path where _data.status == "open" order by _path }',
      // 6.13: views are part of `_data` — a `_data` read of a view name, the
      // whole bag, and a `_data` read of a name no view carries.
      'docs { select _path where type == "board" and _data.status == "open" }',
      'docs { select _path, t: _data.total where _data.total == 4 }',
      'docs { select _path where type == "board" and _data["total"] == 4 }',
      'docs { select _path, d: _data where type == "board" }',
      'docs { select _path, ks: entries(_data) { $key values } where type == "board" }',
      'docs { select _path where type == "board" and entries(_data) exists { $key == "open" } }',
      'docs { select _path where _data != null and type == "contact" order by _path }',
      'docs { select _path where _data.type == "contact" order by _path }',
      'docs { select _path, hit: ^docs { select _path values where _data.total == 4 } where type == "person" }',
      'blocks { select _path, t: _doc._data.total where _type == "heading" and _doc._data.total == 4 }',
      'docs { select _path, same: ^docs { select _path values where status == ^status } where type == "contact" order by _path }',
      'docs { select _path, hit: ^docs count { where total == 4 } where type == "person" }',
      'blocks { select _path, t: _doc.total where _type == "heading" and _doc.total == 4 }',
      'links { select _path, t: _dst.total where _dst.type == "person" }',
      'docs count { where status == "open" }',
      'docs exists { where total == 4 }',
      'docs { select _path where type == "contact" order by status, _path }',
      'nodes { select _path, _name where _kind == "md:view" order by _name }',
    ];
    for (const q of VIEW_QUERIES) {
      it(q, () => {
        const planned = oqxRun(vs, vsRepo, q, { limit: 100 });
        const memory = oqxRun(vs, vsRepo, q, { limit: 100, plan: false });
        expect(planned).toEqual(memory);
      });
    }
    it("a name that is authored and a view is not answered from the properties table", () => {
      // /board.md authors `status: open`, but its bare `status` is `["open", 2]`.
      expect(oqxRun(vs, vsRepo, 'docs { select _path where status == "open" }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/contacts/ada.md"]);
      // …and so is its `_data.status` (6.13: views are part of `_data`); `_frontmatter.status` is the authored value.
      expect(oqxRun(vs, vsRepo, 'docs { select _path where _data.status == "open" order by _path }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/contacts/ada.md"]);
      expect(oqxRun(vs, vsRepo, 'docs { select _path where _frontmatter.status == "open" order by _path }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/board.md", "/contacts/ada.md"]);
      expect(oqxRun(vs, vsRepo, 'docs { select _path where _data.total == 4 }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/board.md"]);
      expect(oqxRun(vs, vsRepo, 'docs { select d: _data where type == "board" }', { limit: 10 }).hits.map((h) => Object.keys(h.d as object))).toEqual([["open", "status", "total", "type"]]);
      expect(oqxRun(vs, vsRepo, 'docs { select _path where total == 4 }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/board.md"]);
    });
  });

  // spec/surface §1.6: a bare docs name some document declares as a named
  // fence is that fence's node (a view's value) merged with the authored
  // value — never the properties table alone — and `_data.<name>` reads the
  // same. The planner stands aside for a query that reads such a name (or
  // `_fences`) and the store index offers none;
  // the block attributes `_name` / `_source` stay residual beside a pushed
  // conjunct. Planned must equal in-memory, and the answers below are the
  // ones the properties table would get WRONG.
  describe("named fences (spec/surface §1.6)", () => {
    let ns: Store, nsRepo: string;
    const fence = (info: string, body: string): string => "```" + info + "\n" + body + "\n```\n";
    beforeAll(() => {
      ns = new Store({ path: ":memory:" });
      nsRepo = ensureRepo(ns, "named", null);
      ingestFile(ns, nsRepo, "notes/plain.md", "---\ntype: note\ncard: plain\n---\n# Plain\n");
      ingestFile(ns, nsRepo, "package.md", "---\ntype: package\n---\n# Package\n\n" + fence("liquid #packages", "{% for p in packages %}{{ p.title }}{% endfor %}") + "\n" + fence("liquid template #card", "<card>{{ title }}</card>"));
      // `packages` is authored AND a fence here: the bare read is `["gold", "silver", <node>]`;
      // `card` is authored `plain` AND a fence: `["plain", <node>]`.
      ingestFile(ns, nsRepo, "mixed.md", "---\ntype: mixed\npackages: [gold, silver]\ncard: plain\n---\n# Mixed\n\n" + fence("sql #packages", "select 1") + "\n" + fence("liquid #card", "{{ title }}"));
    });
    afterAll(() => ns.close());
    const FENCE_QUERIES = [
      'docs { select _path where card == "plain" }',
      'docs { select _path where type == "note" and card == "plain" }',
      'docs { select _path, n: packages count where type == "package" }',
      'docs { select _path, src: packages._value where type == "package" }',
      'docs { select _path, d: _data.packages, b: _fences.packages._id, p: packages where type == "mixed" }',
      'docs { select _path where _data.card == "plain" order by _path }',
      'docs { select _path where packages count == 3 }',
      'docs { select _path, hit: ^docs count { where card == "plain" } where type == "note" }',
      'docs { select _path, same: ^docs { select _path values where card == ^card } where type == "note" }',
      'blocks { select _path, src: _doc.card._value where _type == "heading" and _doc.type == "package" }',
      'blocks { select _path, _name where _type == "code_fence" and _name == "card" order by _path }',
      'blocks { select _path, _name where _type == "code_fence" and _source.contains("title") order by _path }',
      'docs count { where has(packages) }',
      'docs exists { where _fences.card._name == "card" }',
      'docs { select _path where _data.packages count == 3 }',
      'docs { select _path where type == "mixed" and _data["packages"] count == 3 }',
      'docs { select _path where type != "nope" order by card._value, _path }',
      'nodes { select _path, _name where _kind == "md:named_fence" order by _path, _name }',
      'docs { select _path where $it["card"] == "plain" }',
      'docs { select _path where type == "mixed" and $it["packages"] count == 3 }',
      'docs { select _path, b: _fences["card"]._id where type == "package" }',
    ];
    for (const q of FENCE_QUERIES) {
      it(q, () => {
        const planned = oqxRun(ns, nsRepo, q, { limit: 100 });
        const memory = oqxRun(ns, nsRepo, q, { limit: 100, plan: false });
        expect(planned).toEqual(memory);
      });
    }
    it("a name that is authored and a named fence is not answered from the properties table", () => {
      // /mixed.md authors `card: plain`, but its bare `card` is `["plain", <node>]`.
      expect(oqxRun(ns, nsRepo, 'docs { select _path where card == "plain" }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/notes/plain.md"]);
      // `_data.card` reads what the bare `card` reads
      expect(oqxRun(ns, nsRepo, 'docs { select _path where _data.card == "plain" order by _path }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/notes/plain.md"]);
      expect(oqxRun(ns, nsRepo, 'docs { select _path where _data.packages count == 3 }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/mixed.md"]);
      expect(oqxRun(ns, nsRepo, 'docs { select _path where packages count == 3 }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/mixed.md"]);
      // the string key reads the same member as the bare name (oqx 0.32) and is no more a property probe than it is
      expect(oqxRun(ns, nsRepo, 'docs { select _path where $it["card"] == "plain" }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/notes/plain.md"]);
      expect(oqxRun(ns, nsRepo, 'blocks { select _path, _name where _type == "code_fence" and _name == "card" order by _path }', { limit: 10 }).hits.map((h) => h._path)).toEqual(["/mixed.md", "/package.md"]);
    });
  });

  // spec/surface §1.6 "Data fences" (6.16): a `yaml data` / `json data`
  // fence's contents are `inline` property rows, written at ingest — so a
  // query on them is an ordinary property query. A name ONLY data fences
  // declare does not make the planner stand aside (the properties table
  // answers it); a name a data fence declares in one document and a view or a
  // plain named fence declares in another still does.
  describe("data fences (spec/surface §1.6)", () => {
    let fs: Store, fsRepo: string;
    const fence = (info: string, body: string): string => "```" + info + "\n" + body + "\n```\n";
    beforeAll(() => {
      fs = new Store({ path: ":memory:" });
      fsRepo = ensureRepo(fs, "data", null);
      ingestFile(fs, fsRepo, "people/ann.md", "---\ntype: person\n---\n# Ann\n\n" + fence("yaml data #employee_record", "company: abc corp\nstart: 2021") + "\n" + fence("json data", '{ "team": "platform", "tags": ["a", "b"] }'));
      ingestFile(fs, fsRepo, "people/bob.md", "---\ntype: person\nteam: platform\n---\n# Bob\n\n" + fence("json data #employee_record", '{ "company": "xyz ltd", "start": 2019 }'));
      // `summary` is a data fence here and a plain named fence in /plain.md;
      // `leads` a data fence here and a view in /plain.md.
      ingestFile(fs, fsRepo, "mixed.md", "---\ntype: mixed\n---\n# Mixed\n\n" + fence("yaml data #summary", "total: 3") + "\n" + fence("yaml data #leads", "count: 2"));
      ingestFile(fs, fsRepo, "plain.md", "---\ntype: mixed\n---\n# Plain\n\n" + fence("liquid #summary", "{{ total }}") + "\n" + fence("oqx view #leads", 'docs { where type == "person" }'));
    });
    afterAll(() => fs.close());
    const DATA_QUERIES = [
      'docs { select _path where team == "platform" order by _path }',
      'docs { select _path where type == "person" and team == "platform" order by _path }',
      'docs { select _path where employee_record.company == "abc corp" }',
      'docs { select _path where type == "person" and employee_record.start > 2020 }',
      'docs { select _path, c: employee_record.company, e: employee_record, t: team where type == "person" order by _path }',
      'docs { select _path where _inline.team == "platform" }',
      'docs { select _path where _data.team == "platform" order by _path }',
      'docs { select _path where "a" in tags }',
      'docs { select _path where has(employee_record) order by _path }',
      'docs { select _path, d: _data, i: _inline where type == "person" order by _path }',
      'docs { select _path, n: _fences.employee_record._kind where type == "person" order by _path }',
      'docs { select _path where summary.total == 3 }',
      'docs { select _path, k: summary._kind, t: summary.total where type == "mixed" order by _path }',
      'docs { select _path, n: leads count, c: leads.count where type == "mixed" order by _path }',
      'docs { select _path where type != "nope" order by employee_record.start, _path }',
      'blocks { select _path where _type == "heading" and _doc.team == "platform" order by _path }',
      'nodes { select _path, _name where _kind == "md:data" order by _path }',
      'nodes { select _path, _name where _attrs.role == "data" order by _path, _name }',
    ];
    for (const q of DATA_QUERIES) {
      it(q, () => {
        const planned = oqxRun(fs, fsRepo, q, { limit: 100 });
        const memory = oqxRun(fs, fsRepo, q, { limit: 100, plan: false });
        expect(planned).toEqual(memory);
      });
    }
    it("a data fence's values are answered as properties", () => {
      const paths = (q: string): unknown[] => oqxRun(fs, fsRepo, q, { limit: 10 }).hits.map((h) => h._path);
      expect(paths('docs { select _path where team == "platform" order by _path }')).toEqual(["/people/ann.md", "/people/bob.md"]);
      expect(paths('docs { select _path where employee_record.company == "abc corp" }')).toEqual(["/people/ann.md"]);
      expect(paths('docs { select _path where summary.total == 3 }')).toEqual(["/mixed.md"]);
    });
    it("a name only data fences declare is planned; a name a view or a plain fence also declares is declined", () => {
      const planner = new SQLiteQueryPlanner(fs, fsRepo);
      const planned = (q: string): boolean => planner.plan(parse(q), []) !== null;
      // the baseline: a property filter is planned
      expect(planned('docs { where type == "person" }')).toBe(true);
      // `team` comes from an unnamed data fence (no name at all); `employee_record` is declared by data fences alone
      expect(planned('docs { where team == "platform" }')).toBe(true);
      expect(planned('docs { where type == "person" and employee_record.company == "abc corp" }')).toBe(true);
      expect(planned('docs { select e: employee_record where type == "person" }')).toBe(true);
      expect(planned('docs { select d: _data where type == "person" }')).toBe(false); // the whole `_data` still holds the repository's other fences
      // `summary` is ALSO a plain named fence, `leads` ALSO a view: declined whole
      expect(planned('docs { where type == "mixed" and summary.total == 3 }')).toBe(false);
      expect(planned('docs { select n: leads where type == "mixed" }')).toBe(false);
      // the fences handle is never planned
      expect(planned('docs { select n: _fences.employee_record where type == "person" }')).toBe(false);
    });
    it("a repository whose only fences are data fences plans the whole `_data` too", () => {
      const only = new Store({ path: ":memory:" });
      try {
        const repo = ensureRepo(only, "only", null);
        ingestFile(only, repo, "a.md", "---\ntype: person\n---\n# A\n\n" + fence("yaml data #rec", "k: v") + "\n" + fence("json data", '{ "team": "platform" }'));
        const planner = new SQLiteQueryPlanner(only, repo);
        expect(planner.plan(parse('docs { select d: _data where type == "person" }'), [])).not.toBeNull();
        const q = 'docs { select d: _data, r: rec, t: team where type == "person" }';
        expect(oqxRun(only, repo, q, { limit: 10 })).toEqual(oqxRun(only, repo, q, { limit: 10, plan: false }));
        expect(oqxRun(only, repo, q, { limit: 10 }).hits[0]).toMatchObject({ d: { rec: { k: "v" }, team: "platform", type: "person" }, r: { k: "v" }, t: "platform" });
      } finally {
        only.close();
      }
    });
  });

  // spec/surface §1.7 (6.10): `@x` asks the store context's resolver. A
  // dereference in a `where` is never pushed down (it may raise); one in a
  // `select` or `order by` beside a pushed conjunct is evaluated by the
  // residual context, which carries the same resolver — so planned must equal
  // in-memory either way.
  describe("dereference (spec/surface §1.7)", () => {
    let ds: Store, dsRepo: string, otherRepo: string;
    const fence = (name: string, body: string): string => "```oqx view #" + name + "\n" + body + "\n```\n";
    beforeAll(() => {
      ds = new Store({ path: ":memory:" });
      dsRepo = ensureRepo(ds, "deref", null);
      otherRepo = ensureRepo(ds, "other", null);
      ingestFile(ds, dsRepo, "co/acme.md", "---\ntype: company\ntitle: Acme\ncity: Paris\n---\n# Acme\n\n## Offices\n\nParis. ^hq\n\n" + fence("staff", 'docs { where type == "person" and @customer is @"/co/acme.md" }'));
      ingestFile(ds, dsRepo, "co/globex.md", "---\ntype: company\ntitle: Globex\ncity: Berlin\n---\n# Globex\n");
      ingestFile(ds, dsRepo, "jobs/j1.md", "---\ntype: job\ntitle: Engineer\nemployer: /co/acme.md\n---\n# Engineer\n");
      ingestFile(ds, dsRepo, "people/ada.md", "---\ntype: person\nname: Ada\ncustomer: /co/acme.md\njobs: [/jobs/j1.md, /jobs/nope.md]\n---\n# Ada\n");
      ingestFile(ds, dsRepo, "people/ben.md", "---\ntype: person\nname: Ben\ncustomer: co/globex.md\n---\n# Ben\n");
      ingestFile(ds, dsRepo, "people/cy.md", "---\ntype: person\nname: Cy\ncustomer: /co/nope.md\n---\n# Cy\n");
      ingestFile(ds, otherRepo, "co/elsewhere.md", "---\ntype: company\ntitle: Elsewhere\n---\n# Elsewhere\n");
    });
    afterAll(() => ds.close());
    const DEREF_QUERIES = [
      '@"/co/acme.md" { select _title, city }',
      '@"/co/acme.md".staff { select name }',
      '@"/co/acme.md#Offices" { select _text }',
      '@"/co/acme.md#^hq" { select _text }',
      'docs { select name, who: @customer._title where type == "person" }',
      'docs { select name, who: @customer._title where _path.startsWith("people/") }',
      'docs { select name, who: @customer._title where _path == "/people/ada.md" }',
      'docs { select name where _path.startsWith("people/") and @customer.city == "Paris" }',
      'docs { select name where _path.startsWith("people/") and @customer! }',
      'docs { select name where @customer.city == "Berlin" }',
      'docs { select name, employers: @jobs { @employer._title values } where _path.startsWith("people/") }',
      'docs { select name values where _path.startsWith("people/") order by @customer._title desc, name }',
      'docs { select name, n: @customer.staff count where _path.startsWith("people/") }',
      'docs { select _path, same: @_path is $it where _path.startsWith("co/") }',
      'blocks { select _text, d: @_doc_id._title where _path == "/co/acme.md" and _type == "heading" }',
      'nodes { select _name, t: @_block_id._text where _path.startsWith("co/") and _kind == "md:anchor" }',
      'links { select _dst_path, t: @_dst_path._title where _path.startsWith("jobs/") }',
      'docs count { where _path.startsWith("people/") and @customer }',
      'docs exists { where @customer.city == "Paris" }',
    ];
    for (const q of DEREF_QUERIES) {
      it(q, () => {
        const run = (plan: boolean): unknown => {
          try { return oqxRun(ds, dsRepo, q, { limit: 100, ...(plan ? {} : { plan: false }) }); } catch (e) { return { error: (e as Error).message }; }
        };
        expect(run(true)).toEqual(run(false));
      });
    }
    it("resolves what the scans would find, and nothing of another repository", () => {
      const who = (q: string): unknown[] => oqxRun(ds, dsRepo, q, { limit: 10 }).values ?? [];
      expect(who('docs { select @customer._title values where _path.startsWith("people/") }')).toEqual(["Acme", "Globex", undefined]);
      expect(oqxRun(ds, dsRepo, '@"/co/elsewhere.md" count').count).toBe(0);
      expect(oqxRun(ds, otherRepo, '@"/co/elsewhere.md" count').count).toBe(1);
      const elsewhere = oqxRun(ds, otherRepo, '@"/co/elsewhere.md" { select _title }').hits[0]!._id;
      expect(oqxRun(ds, dsRepo, `@"${elsewhere}" count`).count).toBe(0);
      expect(oqxRun(ds, otherRepo, `@"${elsewhere}" count`).count).toBe(1);
    });
    it("looks each distinct address up once per run, misses included", () => {
      const prepare = ds.db.prepare.bind(ds.db);
      let lookups = 0;
      const spy = (sql: string): unknown => {
        const stmt = prepare(sql);
        if (!/d\.path = \?/.test(sql)) return stmt;
        return new Proxy(stmt, { get(t, p) { const v = Reflect.get(t, p, t); return typeof v !== "function" ? v : (...a: unknown[]) => { if (p === "all") lookups++; return (v as (...x: unknown[]) => unknown).apply(t, a); }; } });
      };
      (ds.db as unknown as { prepare: unknown }).prepare = spy;
      try {
        // Six document rows read two distinct addresses (one of them dangling).
        const res = oqxRun(ds, dsRepo, 'docs { select a: @"/co/acme.md"._title, b: @"/co/nope.md"._title, c: @"/co/acme.md".city }', { limit: 100, plan: false });
        expect(res.hits.length).toBe(6);
        expect(lookups).toBe(2);
      } finally {
        (ds.db as unknown as { prepare: unknown }).prepare = prepare;
      }
    });
  });

  it("agrees across a paginated sweep (cursor continuity)", () => {
    // walk the whole docs set in pages of 5, both ways, comparing each page.
    let curP: string | null = null, curM: string | null = null;
    for (let i = 0; i < 6; i++) {
      const p = oqxRun(store, repoId, "from docs", { limit: 5, ...(curP ? { cursor: curP } : {}) });
      const m = oqxRun(store, repoId, "from docs", { limit: 5, plan: false, ...(curM ? { cursor: curM } : {}) });
      expect(p).toEqual(m);
      curP = p.cursor; curM = m.cursor;
      if (!curP) break;
    }
  });
});
