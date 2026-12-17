# The omgbase search specification

Search is how a repository is *found in*: full-text search over block text
(SQLite FTS5, bm25), semantic search over block and document embeddings
(brute-force cosine), and their fusion with explainable boosts. The engine
owns the index maintenance, the exact text that is embedded, the cache keys
that make an embedding reusable, the pooling that builds a document vector
out of block vectors, and the ranking arithmetic; the embedding model itself
is an external process or endpoint. This directory specifies all of that so
two engines produce the same indexes, ask a provider for the same strings,
store the same vectors and rank the same way. It is owned by neither
implementation.

| Implementation | Where | Role |
| --- | --- | --- |
| `@omgbase/core` (TypeScript, npm) | `packages/core/src/search/{fts-query,text,embeddings,tasks,vector,rrf,external,provider}.ts`, `core/store/fts.ts`, `core/vec.ts` | **Reference.** Search decisions land here first. |
| `omgbase-search` (Rust, crates.io) | `crates/omgbase-search` | Conformance-first port: the pure pieces (sanitizer, embed inputs, pooling, cosine, fusion) plus the provider protocol; `omgbase-store` owns the FTS maintenance and the queries. |

The spec is two artifacts, versioned together by `VERSION`: this `README.md`
and `cases/*.json`. **When prose and fixtures disagree, the fixtures win**,
and the prose gets fixed. Rationale: `docs/graph-and-query.md` §5–§6.

## Versioning

`VERSION` is `<major>.<minor>`; the `omgbase-search` crate is
`<major>.<minor>.<patch>`. A change to what is indexed, embedded or how a
score is computed bumps the minor; a change to a stored shape (cache keys,
vector encoding, `doc_embeddings.method`) bumps the major.

## The rule for changing search

**Fixture first, TypeScript (reference) second, Rust third.** §8 records the
reference oddities surfaced and the decisions taken.

## 1. Full-text search

### 1.1 The index

`blocks_fts` is an FTS5 **external-content** table over `blocks(text)`
(`content='blocks'`, `content_rowid='rowid'`, tokenizer `porter unicode61`);
`nodes_fts` the same over `nodes(name, value)` (`spec/store` `schema.sql`).
Only **live leaf** blocks are indexed (1.2): a block with no live child
row (`spec/format` §3: `paragraph`, `heading`, `code_fence`, `table_row`, a
childless `list_item`/`task`, …). A container (`list`, `blockquote`,
`table`, an item with children) has no row of its own: its `text` is its
children's text joined (`spec/format` §4.1), so indexing it would count
every word once per enclosing level — a paragraph in a nested list was
four hits, and bm25's document statistics were skewed by the duplicates
(§8). The **own text** of a container — its raw with the children's spans
blanked — is syntax only (markers, `>` prefixes, the delimiter row), so
"index the block's own text" and "index leaf blocks" are the same rule and
the leaf test needs no re-parse: a row is a leaf iff no live row in the
document names it as `parent_block`. Before a document's rows change the
engine issues `INSERT INTO blocks_fts(blocks_fts, rowid, text)
VALUES('delete', rowid, text)` for each live leaf row (with the text as
stored), and after the new rows are inserted it inserts `(rowid, text)` for
each live leaf. A tombstoned block has no index row. A **rebuild** is
`INSERT INTO blocks_fts(blocks_fts) VALUES('delete-all')` followed by the
insert of every live leaf of every live document (the FTS5 `'rebuild'`
command would index the content table wholesale, containers included, and
is no longer used). Both engines link a SQLite with FTS5 and the same
tokenizer, so identical `blocks` content gives identical indexes. A
`text_search` hit still carries the block's stored `text`.

### 1.2 The query sanitizer

User input is a search box, not the FTS5 query language. `sanitize(input)`
compiles it to a grammar-free MATCH expression:

- split on whitespace (the JavaScript `\s` set) into tokens; a run enclosed
  in double quotes is one **phrase** token (the closing quote may be missing:
  the phrase runs to the end); quotes never nest;
- a bareword ending in `*` is a **prefix** token (one `*` is stripped and
  re-appended outside the quotes; `foo**` → `"foo*"*`);
- a token with no letter or digit (Unicode `L`/`N` categories) is dropped;
- each surviving token is emitted as `"…"`, joined by single spaces (FTS5's
  implicit AND); a prefix token as `"…"*`. A `"` always ends a bareword and
  starts a phrase, so no token ever contains one (`a"b` → `"a" "b"`).

`guides/onboarding` → `"guides/onboarding"` (the tokenizer splits on `/`,
so this is an AND of two terms); `"exact phrase" other*` → `"exact phrase"
"other"*`; `---` → `""` (empty result: the caller skips the MATCH and
returns no hits).

### 1.3 `text_search(repo, query, limit = 50)`

The MCP tool rendering this operation is `blocks_search` (surface 3.0; the
tool was named `text_search` before) — `text_search` stays this layer's name.

If the sanitized query is empty → no hits. Otherwise the live blocks of the
repo whose FTS row matches, ordered by `bm25(blocks_fts)` ascending (best
first), ties in SQLite's order — the fixtures pin only cases without ties —
limited to `limit`, `truncated` = more than `limit` matched. A hit is
`{ _id, _doc_id, _path, _type, _text, score = −bm25 }` (higher is better) —
the block row's engine names (`spec/surface` §1.2, 5.0: on every record a
bare name is the user's and an underscore-prefixed name the engine's; `_id`
the block id, `_path` its document's path in this spec's storage form, which
the surface roots; `score` names a role — the hit's rank, no row carries it —
and stays bare). Through 2.x the hit spelled the same names bare
(`id`/`doc_id`/`path`/`type`/`text`), before 2.0 `block_id`/`path`, and for
a few days of the 2.0 line `$id`/`$path` — Decisions. bm25 is SQLite's; a
runner compares scores within 1e-6.

## 2. Embeddings

### 2.1 Which blocks embed

A live **leaf** block (§1.1: no live child row) embeds on its own when
(`should_embed_block(type, text)`, 3.1):

- its `type` is **`heading`** and its `text` has at least **one token** —
  regardless of length. A heading's input is never just its few words: §2.2
  prefixes the context `doc_title · path · heading_chain · heading`, and a
  heading's own chain contains the heading itself, so even a one-word heading
  embeds as a meaningful string. A heading with no token (`#` alone, `##`
  and spaces) does not embed;
- any other `type`, and its `text` has at least **8 tokens**
  (`should_embed`, the token floor; 24 through 3.2). A one-sentence
  definition is the atomic knowledge record this index most needs to find,
  and it is typically 8 to 23 tokens long; a fragment under 8 tokens (`See
  also`, a bare link, a label) carries too little meaning of its own beyond
  the context prefix and stays unembedded. The price is block vectors: on a
  measured repository of 42k blocks the floor of 24 embedded 15.9k
  non-heading blocks and the floor of 8 embeds 28.0k (beside 7.9k headings)
  — roughly half again as many vectors.

Tokens are the non-empty pieces of the text split on `\s+`. Frontmatter is
not a block and never embeds. Containers never embed (1.2): a container's
text is its children's text, so before 1.2 a long single-item list yielded
two tasks (the `list` and the `list_item`, same `content_hash`, different
ctx) and both pooled into the document vector — the same words twice (§8). Shorter non-heading
blocks are never embedded, and since pooling (§2.5) reads only *cached*
block vectors they contribute nothing to the document vector either (§8).
Which blocks embed is the whole of the rule: the document input (§2.4) is
the reconstructed file and does not depend on it, the queue (§2.3 "stale")
counts exactly these blocks, and pooling (§2.5) weighs exactly these.
`estimate_tokens(text) = ceil(words × 1.3)` is the budget estimate used for
documents (§2.4) and the pooling weights.

### 2.2 Context and input

For a block *b* in document *d*:

```text
doc_title      the doc's frontmatter `title` when it is a scalar string
               property (spec/properties: source frontmatter, card scalar,
               type string) and non-blank; else the text of the doc's first
               section heading (sections ordered by `(doc_id, first_ordinal,
               rowid)`);
               else the path
heading_chain  the texts of the sections whose [first_ordinal, last_ordinal]
               contains b.ordinal, ordered by level ascending (shallowest first)
ctx            doc_title + " · " + path + " · " + heading_chain.join(" › ") + " · " + b.type
input          ctx + "\n" + b.text
ctx_hash       sha256(ctx)
content_hash   b.raw_hash
```

The three separators are ` · ` (U+00B7 with spaces) and ` › ` (U+203A).
An empty chain leaves an empty segment (`title · path ·  · paragraph`).
Only top-level ordinals are in `sections`, so a nested block's chain uses its
own `ordinal` against the top-level ranges — a nested block at ordinal 0
inherits the chain of top-level ordinal 0 (§8).

### 2.3 The block cache

`embeddings(content_hash, ctx_hash, model) → (dim, vec)`; `vec` is the
vector as **little-endian float32** bytes, `dim` its length. The key is pure
content addressing: identical text under an identical context re-uses the
vector regardless of block identity — and since `ctx` contains the path,
that sharing happens within one document (two identical blocks in one doc:
one row; the same block in two docs: two rows). A heading rename changes
every descendant's `ctx_hash` and so misses the cache; the old rows stay.
Two identical misses in one drain are both sent to the provider. A block is **stale** when
its current `(content_hash, ctx_hash)` has no row for the current model.
`process(tasks)`: partition into cached and misses; embed the misses' inputs
in batches of 32 (a request size, never a semantic boundary); `INSERT OR
REPLACE` each vector with the provider's `model` and `dim`.

### 2.4 The document input

For a live document with reconstructable content:

```text
title   $title (computed) if a non-blank string; else frontmatter `title` if a
        non-blank string; else the path
header  [title, path, "type: " + type?, "layer: " + layer?].join(" · ")
        (type/layer only when the merged property is a non-blank string)
input   header + "\n" + reconstruct(doc)        (spec/store §6.1: the whole file)
```

Documents whose `input` is blank are skipped. `input_hash = sha256(input)`
is the freshness key: a `doc_embeddings` row whose `input_hash` differs from
the current input is stale. The token budget is
`max(1, (provider.max_input_tokens ?? 512) − 16)`; a document whose
`estimate_tokens(input)` is **within** the budget embeds **whole**
(`method = whole`, the input sent to the provider); one **over** budget is
**pooled** (§2.5) from its blocks' cached vectors with no provider call.

### 2.5 Pooling

Over the document's embeddable blocks (§2.1) in `(path, ordinal, block_id
bytewise)` order (3.3: nested blocks share ordinals with top-level ones, and
the sum below is order-sensitive in its last bits, so the tie is pinned) —
headings included since 3.1, at their own weight like any other block (a
one-word heading weighs 2, a three-word heading 4, against 11 for an 8-token
sentence and 32 for a 24-token paragraph, so a heading or a short sentence
tilts a pooled vector without dominating it) — each
with its `(content_hash, ctx)` and weight `w = max(1,
estimate_tokens(text))`: skip blocks with no cached vector; accumulate
`acc[i] += w × v[i]` over `min(dim, |v|)` components in **f64**; if no
block contributed, the document stays queued (no row). Else `acc[i] /=
Σw`, compute `norm = sqrt(Σ acc[i]²)`, and emit `out[i] = acc[i] / norm` as
float32 (all zeros when `norm = 0`). Stored as `method = pooled` with the
provider's `dim`.

### 2.6 Draining

The block pass runs before the document pass in one drain, so a large
document can pool from vectors cached moments earlier. A drain never blocks a
mutation; hosts debounce (500 ms) and single-flight. Vectors under another
`model` are never read or overwritten; `prune_foreign_vectors` deletes them
on request.

**The index identity (3.3).** A host's drain records, per repository, the
feed position it is current to and the **identity** the vectors were
produced under: `{ model, dims, chunking }` — the provider's model and
vector length, and `chunking`, the version of the rule that decides what is
embedded and with which input (§2.1–§2.4). `chunking` is **3** (2 under
search 3.1–3.2, when the non-heading floor was 24 tokens; 1 before headings
embedded). An index is **fresh** when its recorded identity is the engine's
and its position is the feed head. A drain that finds another identity
recorded is a **full pass** — every embeddable block and every document,
whatever the feed says — and restamps the identity. When only `chunking`
differs (the same model and dims: an eligibility change), nothing that has
a vector is embedded again: the block cache is content-addressed (§2.3), so
a row is still the vector of its key, and the pass embeds exactly the
blocks that became eligible. The **pooled** document vectors of the
repository under the model are deleted before the pass and re-pooled by it:
their freshness key is the document input (§2.4), which an eligibility
change leaves alone, while the set of blocks they average moved; `whole`
vectors are a function of the input and stay. The result is the index a
fresh build gives (`embed::upgrade-backfills-newly-eligible-blocks` against
`embed::upgrade-twin-fresh-build`).

**The host's drain.** A host that drains (`omg mcp`, `omg watch`) owes a
stale index a drain, and owes it to **every repository it serves** (3.5),
not only the one it was started on — an MCP server takes a `repo` on every
tool.

- **At open**: each repository of the workspace whose index is not fresh —
  no recorded drain, another identity, or a position behind the head — is
  scheduled then, in the background, without waiting for a write: an
  upgraded engine backfills existing repositories by itself.
- **After a write**: the repository **written** is scheduled (the tool's
  `repo`, or the default one), and after a watcher checkpoint that ingested
  or deleted something, the watched repository.
- **One at a time**: the schedules are debounced (500 ms) and the pass is
  single-flight — the dirty repositories are drained one after another, in
  the order they were marked, never concurrently (they share the host's one
  provider); a repository dirtied during the pass is drained once more
  after it.
- **Skipped silently**: a repository whose semantic capability is switched
  off, or whose effective `embedding.provider` is unset or names another
  provider than the host's. Its vectors are another configuration's to
  keep; the host drains only what it can also query.
- **A changing set**: the list is read at open. A repository that appears
  while the host runs is not looked for; it is drained from its first write
  through the host on, since the write names it.
- **Retry**: a drain that fails (the provider is down or refuses) leaves the
  repository dirty and its watermark where it was, and is retried by the
  host itself — after **30 s**, then doubling per further failure up to a
  cap of **10 min** (30, 60, 120, 240, 480, 600, 600, … s) — until one
  succeeds. A success resets the delay, and so does the next write, which
  drains after the debounce as any write does. The failure is logged
  **once per streak** (the first failure, with the delay), not per attempt,
  and the recovery once.

`omg embed status` reports a stale index as not fresh until the pass
completes, and `omg embed drain` runs the same pass on demand.

## 3. Vectors and similarity

`cosine(a, b)` over two float32 vectors: with `n = min(|a|, |b|)`,
accumulate `dot`, `‖a‖²`, `‖b‖²` over `i < n` left to right in **f64** from
the float32 values; `0` when either norm is 0; else `dot / (sqrt(‖a‖²) ×
sqrt(‖b‖²))`. The SQL function `cosine(blob, blob)` (`spec/store` §1) is the
same over blobs, `NULL` when either operand is `NULL`; a blob's length is
floored to a multiple of 4.

`vector_search(repo, model, q, limit = 50)`: over every live embeddable
block of the repo (leaves, §2.1), the block's vector is the `embeddings` row for `model`
whose key is the block's **current** `(content_hash = raw_hash, ctx_hash =
sha256(ctx))` (§2.2); a block without that row is stale (§2.3) and has no
vector — it is not a hit until the next drain — so there is exactly one
candidate per block by construction (§8: before 1.1 the join was on
`content_hash` alone and a stale context row could outscore the current
one). Score `cosine(q, vec)`; sort by score descending then `block_id`
bytewise ascending, take `limit`. Two identical
blocks are two hits. Hit: `{ block_id, doc_id, path, cosine }`.
`doc_vector_search` is the same over `doc_embeddings` joined to live docs,
ties by `doc_id`.

## 4. Fusion and boosts

The MCP tool rendering `resolve` (below) is `blocks_resolve` (surface 3.0; the
tool was named `resolve` before) — `resolve` stays this layer's name; the
tool rendering `resolve_docs` is `docs_resolve` (surface 6.19).

`hybrid(repo, text?, vector?, terms?, limit = 50, within?)`:

0. **Scope** (3.4): `within`, when given, is a set of documents — the
   documents in scope. Each of the three rankers of step 1 then takes its
   top 200 **among the blocks and documents of those documents**: the
   constraint is applied before a ranker truncates, never to the 200 it
   kept, so a document in scope is found however many better-ranked hits
   lie outside it (`rank::resolve-within-applies-before-truncation`). A
   document outside the scope is no candidate of anything; an empty scope
   gives no hits. The scores are not rescaled: an FTS hit keeps its bm25 (a
   row's score does not depend on the scope) and a vector its cosine; only
   the ranks are those of the scope. Absent, the scope is the repository.
   The layer takes a set of documents and no filter language; the surface
   computes the set from an OQX predicate (`spec/surface` §4 "Scope").
1. FTS ranks: `text_search(text, limit 200)`, rank = 1-based position of the
   first occurrence of each `block_id`. Vector ranks: `vector_search(…, limit
   200)`, rank likewise (first occurrence), remembering each cosine.
   **Document ranks** (3.1): `doc_vector_search(…, limit 200)` with the same
   query vector, each document's 1-based position and cosine.
2. Candidates = the union of the FTS and vector block ids (the document ranks
   add none); a candidate whose block no longer exists is dropped. A
   candidate with **no vector rank of its own** takes its **document's**
   rank and cosine as its `vector_rank` and `cosine` when its document is in
   the document ranks, and its evidence records `vector_from = "document"`.
   That is a candidate with no vector at all — no `embeddings` row for its
   current `(content_hash, ctx_hash)` under the query's model (§3: it is not
   embeddable, §2.1, or it is stale; 3.1) — and, since 3.5, a candidate
   that has a vector which is **not among the 200 vector hits**: being a
   weak passage must not score worse than being an unembeddable one. The
   cosine it then carries is the document's, not its own. A candidate
   **inside** the 200 keeps its own rank and cosine and never takes the
   document's, even when the document's rank is the better one — the
   passage's own similarity is the more specific signal, and no minimum is
   taken. A document outside the 200 document ranks (or with no
   `doc_embeddings` row under the model) gives no rank. With no query vector
   there are no vector or document ranks and nothing falls back
   (`rank::hybrid-own-vector-beyond-ranks-falls-back`).
3. `rrf = (fts_rank ? 1 / (60 + fts_rank) : 0) + (vec_rank ? 1 / (60 +
   vec_rank) : 0)`, `vec_rank` being the block's own or its document's.
4. `terms` default to `text` split on `\s+`; lower-cased for matching.
   Boosts (each present only when it applies): **title** ×1.25 when either of
   the document's two titles, lower-cased, contains any term — the merged
   `title` property stringified as JavaScript `String(v)` (an array joins
   with commas; fixtures use strings only), and (3.1) the computed `_title`
   (`spec/properties` §3.3: the visible text of the first non-blank
   level-1 heading; absent when there is none) — the boost applies once
   whichever matched; **heading** ×1.15 when any section heading text whose range contains
   the block (any level) contains a term; **path** ×1.10 when the lower-cased
   path contains a term; **layer** from the merged `layer` property: `canon`
   ×1.30, `working` ×1.15, `draft` ×0.85 (`proposed` is ×1.0 and not
   recorded); `recency` is a reserved slot, never set; **exact** ×2.0 (3.1)
   when `normalize(b.text) == normalize(text)` and that is non-empty, where
   `normalize(s)` lower-cases `s` and joins its non-empty `\s+`-separated
   pieces with single spaces (so leading/trailing whitespace is trimmed and
   every internal whitespace run becomes one space); `b.text` is the block's
   stored `text` (`spec/format` §4.1: a heading's text has no `#` marker).
   It is the raw query `text` that is compared, not `terms`; with no `text`
   there is no `exact`.
5. `score = rrf × title × heading × path × layer × recency × exact`,
   multiplied left to right in that order (an absent boost is 1; association
   matters in the last bit — `exact` is a power of two and last, so it never
   changes the rounding of the others); sort by score descending then
   `block_id` bytewise; take `limit`. Each hit carries `evidence = {
   fts_rank?, vector_rank?, cosine?, vector_from?, rrf, boosts }` —
   `vector_from` is present (as `"document"`) exactly when `vector_rank` and
   `cosine` are the document's; `boosts` holds only the applied keys, among
   `title`, `heading`, `path`, `layer`, `recency`, `exact`. On the wire
   (`blocks_resolve`) the evidence keys are camel-cased: `{ rrf, boosts,
   ftsRank?, vectorRank?, cosine?, vectorFrom? }`, in that order.

`resolve(repo, query, vector?, limit = 10, within?)` is `hybrid` reshaped
(`text = query`, the same `vector` and `within`): `{ _id
(the block), locator = path + "#" + type + "[" + ordinal + "]", preview = the
first 12 whitespace-separated words of the text (+ "…" when cut), evidence }`
(3.0 — `_id` is the block row's engine name, `spec/surface` §1.2; `id`
through 2.x; `locator`, `preview` and `evidence` name roles, not row
attributes, and keep their names). The `hybrid` and `vector_search` hits
above (`{ block_id, doc_id, path, cosine }`, the `evidence`) are this layer's
internal shapes — no tool returns them, and the fixtures (§7) pin them under
the layer's names, which do not move with the surface's.
`ordinal` is the sibling ordinal, so a nested block's locator is ambiguous
(§8).

`resolve_docs(repo, query, vector?, limit = 10, within?)` (3.2; documents
first-class since 3.4) ranks **documents** — `resolve` ranks passages, so
one document with several moderately matching blocks takes most of the
result slots, and a document none of whose blocks is a candidate cannot be
found at all. Run `hybrid` exactly as `resolve` does (`text = query`, the
same `vector` and `within`, every rule above) over the **whole candidate
set**: no `limit` on the hybrid pass, so every candidate of step 2 is scored
and sorted.

- **Candidates** are the documents owning a hybrid candidate block **and**
  the documents of the document ranks (step 1: `doc_vector_search`, limit
  200, within the scope). Through 3.3 the document ranks only rescored
  blocks; a short note whose blocks match neither ranker — no single block
  holds every query term, its body has no vector or a poorly ranked one —
  was absent however near its document vector was to the query.
- **A document's score** is the **larger** of two:
  1. its **passage score** — the `hybrid` score of its best block: walk the
     sorted hits and group them by `doc_id`; a document's best block is its
     first hit. None when it owns no candidate block;
  2. its **document-only score** — `1 / (60 + doc_rank)` × the
     **document-level boosts** of step 4, multiplied in step 5's order:
     `title`, `path`, `layer` (not `heading`, not `exact`: those are facts
     of a block). None when it is not in the document ranks.

  The maximum, **never the sum**: a block with no vector of its own already
  takes its document's rank as its vector term (step 2), and the document
  rank and that borrowed term are one vector — adding the document-only
  score to such a passage would count it twice
  (`rank::resolve-docs-max-of-passage-and-document-not-sum`). It is not a
  sum over passages either: a document with many moderately matching blocks
  scores as its best one. On a tie the passage score is the one reported.
- **Order**: score descending, then the document `_id` bytewise. Take the
  first `limit` documents (`limit` counts documents).
- A **hit** is `{ _id (the document), _path (the document's path), _title,
  layer?, best, more, by, document? }`:
  - `_title` the document's computed `_title` (`spec/properties` §3.3;
    `null` when it has none — the frontmatter `title` is not substituted),
    `layer` the merged `layer` property's value as typed, **absent** when
    the document has none (or it is `null`);
  - `best` a passage of the document as a `resolve` hit `{ _id, locator,
    preview, evidence }` (above). When the document owns a candidate block
    it is its best block, with that block's evidence. When the document
    entered **only through its vector**, `best` is a **representative
    passage**: its block with the highest own-vector cosine to the query
    (ties by `block_id`) when any of its blocks has a vector; else its first
    non-heading leaf whose text has a token, in document order (a
    depth-first walk, siblings by `order_key`); else its first block. A
    representative passage earned nothing in the fusion, and its evidence
    says so: `{ rrf: 0, boosts: {} }`, plus its own `cosine` when it has a
    vector — no rank, no `vector_from`. A document with no live block has
    no passage to show and is not a hit;
  - `more` the number of the document's other hits in the block candidate
    set (0 for a document that entered only through its vector);
  - `by` — which score ranked the document: `"passage"` (the passage score;
    `best.evidence` explains it) or `"document"` (the document-only score;
    `document` explains it, and `best` is then the passage shown for it,
    not the reason it ranked);
  - `document` — `{ rank, cosine, boosts }`, the document's signal in the
    document ranks and the boosts of its document-only score (applied keys
    only, among `title`, `path`, `layer`); present whenever the document is
    in the ranks, whichever score won, and absent otherwise (always absent
    without a query vector).

  So a reader tells three things apart
  (`rank::resolve-docs-evidence-tells-passage-from-document`): *this
  passage itself is similar* — `by: "passage"`, `best.evidence` has a
  `vector_rank` and no `vector_from`; *this passage matched the words and
  borrowed its document's similarity* — `by: "passage"`,
  `best.evidence.vector_from: "document"`; *the document is similar and
  this is merely its representative passage* — `by: "document"`.
- `_id`, `_path` and `_title` are the document row's engine names
  (`spec/surface` §1.2); `layer` is an authored key and keeps its bare
  name; `best`, `more`, `by` and `document` name roles, and so do the
  members of `document` (they are the same words on the wire).

`resolve` has **no** document-only candidates: it returns passages, and a
document none of whose blocks is a candidate has no passage that earned a
place — showing a representative one there would put an unranked block
among ranked ones. What finds a short note at block level is §2.1's floor
(its body has a vector of its own since 3.3) and step 2's fallback.

## 5. The provider protocol

The provider is named by the repo setting `embedding.provider`: a **command**
(spawned; the settings `embedding.model`/`dim`/`maxInputTokens`, when set,
are exported as `OMGBASE_EMBEDDER_MODEL`/`_DIM`/`_MAX_TOKENS`) or an
**http(s) URL**. No provider → `semantic_unavailable`; a provider that
cannot be spawned or fails its handshake → `embedder_failed`.

- **stdio**, newline-delimited JSON: the process writes one handshake line
  `{"model": "…", "dim": N, "maxInputTokens"?: N}`; the engine writes
  `{"id": n, "texts": ["…"]}` per request and reads `{"id": n, "vectors":
  [[…], …]}`; stderr is logging only.
- **http**: `GET url` → the same metadata object (best-effort; a failure
  leaves the configured `model`/`dim`); `POST url {"texts": [...], "model":
  "…"}` → `{"vectors": [[…], …]}`; a non-2xx or a body without `vectors`
  is an error.

Vectors arrive as JSON numbers and are stored as float32 (§2.3).

## 6. The fixture embedder

Real models are not deterministic across hosts; the fixtures use a
**hash embedder** every runner implements identically: `model =
"fixture-hash-8"`, `dim = 8`, `max_input_tokens = 64`. For an input string
*s*, let `h = sha256(utf8(s))`; for `i` in `0..8`, `u = h[2i] × 256 +
h[2i+1]` and `raw[i] = u / 65535 × 2 − 1` (in f64); L2-normalize `raw` in
f64; store each component as float32. This gives realistic-looking unit
vectors, exercises every code path (cache hits, whole vs pooled, cosine
ordering, fusion) and is exactly reproducible.

## 7. Fixtures

`cases/<suite>.json`. Three case shapes:

- **`sanitize.json`** — `{ name, input, expect: "<match expression>" }`;
  pure string → string.
- **`cosine.json`** — `{ name, a: [floats], b: [floats], expect: <number> }`
  with the vectors given as float32-representable decimals; compared within
  1e-9.
- **Observation scripts** (as `spec/store` §9.4: `steps` of
  `observe`/`sweep`/`exec`, plus three new steps `{ "drain": true }` — run
  the block pass then the document pass with the fixture embedder; its second
  form `{ "drain": { "indexed_under": { "chunking": N } } }` (3.3) is §2.6's
  identity change: the runner records the fixture identity with `chunking: N`
  at the feed head, then runs the drain a host runs — `{ "search":
  { "text"?, "semantic"?, "limit"? } }` whose outcome is recorded in
  `expect.steps`, and `{ "rebuild": "fts" }` — the §1.1 rebuild,
  `'delete-all'` plus every live leaf, outcome `{ "rebuilt": "fts" }`).
  `expect` after the last step:
  - `steps`: per step as in `spec/store`, plus for `drain` `{ embedded,
    cached, doc_embedded, doc_cached, doc_pooled }` — the `indexed_under`
    form adds `chunking` (the recorded identity's after the pass) and `fresh`
    (§2.6, under the engine's identity); for `search` the hits:
    text-only → `text_search` hits (`score` within 1e-6); semantic-only →
    the query embedded with the fixture embedder **and rounded to float32**
    like a stored vector, `vector_search` hits (`cosine` within 1e-9); both
    → `hybrid` hits with evidence (`boosts` holds only the applied keys) —
    the vector and hybrid hits under the layer's internal names
    (`block_id`, `doc_id`, `path`, `cosine`), which no tool returns;
    for `{ "resolve": { query, semantic?, limit?, within? } }` → `{ hits: [{
    _id, locator, preview, evidence }] }` (3.0); for `{ "resolve_docs": {
    query, semantic?, limit?, within? } }` → `{ hits: [{ _id, _path, _title,
    layer?, best: { _id, locator, preview, evidence }, more, by, document?:
    { rank, cosine, boosts } }] }` (3.2; `by`/`document` 3.4), `_path` and
    the locator in the storage form like every layer path. `within` (3.4)
    is §4's scope as a list of document **paths** (each must name a live
    document; `[]` is the empty scope); `semantic` is the phrase embedded as
    the query vector, independently of `query` — the hash embedder can only
    express identity, so a case that needs "this block (or document) is the
    nearest" passes that block's (or document's) own embedding input as the
    phrase and gets cosine 1.
  - `embed_tasks`: every embeddable block's `{ block_id, content_hash, ctx }`
    in `(path, ordinal, block_id bytewise)` order (nested blocks share
    ordinals with top-level ones; leaves only since 1.2); `doc_tasks`: every document's `{ doc_id,
    header, input_hash, method_if_embedded: "whole" | "pooled", blocks: [{
    content_hash, tokens }] }`.
  - `embeddings`: rows sorted by (`content_hash`, `ctx_hash`) as `{
    content_hash, ctx_hash, model, dim, vec: [8 floats] }` (each float32
    value printed as a JSON number — the reference prints the f64 repr of
    the f32, a port may print the f32 shortest repr; both sides are rounded
    to float32 before the 1e-9 comparison); `doc_embeddings` sorted by `doc_id` as `{ doc_id, model,
    input_hash, method, dim, vec }`.

Suites: `sanitize.json`, `cosine.json`, `fts.json` (index maintenance across
edits and tombstones, ranking without ties, truncation, prefix and phrase
queries), `embed.json` (should-embed threshold, a short definition against
the fragments under the floor, headings at any length and
the empty heading, a heading's pooling weight, the backfill of an index
built under an older chunking, context prefix incl. title
fallbacks and heading chains, cache hits across identical blocks and across
revisions, ctx invalidation on heading rename, whole vs pooled by budget,
pooling math, foreign-model isolation), `rank.json` (vector ordering and
ties, hybrid fusion, the document-vector fallback and where it does not
apply (a vector of its own inside the 200) and where it now does (one beyond
them), each boost incl. the computed title and `exact`, resolve locators,
and `resolve_docs`: best-passage scoring, grouping, `more`, `limit` counting
documents, the vector leg's candidates, a document found through its vector
alone and its representative passage, the maximum of the two scores, the
evidence that tells them apart, and `within`: a scope that excludes a
stronger match and that applies before truncation).

**The four compositions** (`spec/store` §9.6; modular-core Phase 5a). The
history module plays no part in this suite (no step reaches a history table;
`history` compares as `full`). WITHOUT the semantic module
(`OMGBASE_CAPABILITIES=core|history`): the pure cases (`sanitize`, `cosine`)
run unchanged; an observation script with a `drain`, a `resolve`, a
`resolve_docs` or a `search`
carrying `semantic` needs the provider and is skipped (61 of the reference's
76 scripts); the text-only scripts run and are compared with the four
semantic projections — `embed_tasks`, `doc_tasks`, `embeddings`,
`doc_embeddings` — EMPTIED on both sides (no vector table exists; the runner
computes none of them). The runner prints `[search spec] composition=<name>:
compared=<n> mapped=<n> skipped=<n>` for `pnpm conformance` and refuses
`SEARCH_SPEC_UPDATE` under a reduced composition.

**Generation.** `packages/core/corpus/search/spec.test.ts`,
`SEARCH_SPEC_UPDATE=1`; the reference installs the fixture embedder as its
provider. **Allowlist (Rust).** `crates/omgbase-search/tests/spec-passing.txt`
(or wherever the runner that drives `omgbase-store` lives),
`SEARCH_SPEC_UPDATE=1`.

## 8. Reference oddities surfaced while specifying, and decisions

- **Fixed — a block with a stale context row was two vector hits.** After a
  heading rename the old `(content_hash, old ctx_hash)` row stays, and the
  reference's join on `content_hash` alone listed the block twice with two
  cosines; `hybrid` then recorded the *last* seen (worse) vector rank because
  only the FTS pass kept first occurrences. (1.0) §3 deduped per block
  keeping the best cosine and §4 took first occurrences in both rankers.
  "Highest cosine" could keep the *stale* row's vector when it scored
  higher. **Fixed (1.1) — current context only**: a block's vector is the
  row for its current `(content_hash, ctx_hash)` and nothing else, so a
  renamed heading makes its descendants invisible to vector search until
  the drain re-embeds them (least surprising: search reflects the document
  as it is now, and the auto-drain closes the window in seconds;
  `rank::vector-renamed-heading-absent-until-drain`,
  `rank::hybrid-stale-ctx-row-ignored` — the latter is the case where the
  stale row scored higher). The same rule serves `semantic()` in
  `spec/surface` §1.3.
- **Fixed (1.2) — containers were indexed and embedded with their children's
  words.** `blocks.text` of a `list`, `blockquote`, `table` or an item with
  children is its children's text joined (`spec/format` §4.1), and both the
  FTS index and the embed tasks took every live block: a paragraph nested
  two lists deep was four FTS hits for one occurrence (skewing bm25's
  averages for every query), and a long single-item list was two embed
  tasks and two pooled vectors of the same words. Properties and graph
  moved to a block's own text in 1.1; search follows: only leaf blocks are
  indexed and embedded (§1.1, §2.1). Own text and leaf text coincide because
  a container's own bytes are syntax (least surprising: one hit per
  occurrence, at the innermost block — the block a `text_search` result
  should name anyway). The FTS rebuild is `'delete-all'` + leaf inserts,
  since FTS5's `'rebuild'` reads the whole content table
  (`fts::containers-have-no-row`, `fts::rebuild-indexes-leaves-only`,
  `embed::single-item-list-is-one-task`).
- **Fixed (3.3) — an index built under an older eligibility rule waited for
  a write, and its pooled document vectors never caught up.** `omg mcp`
  scheduled a drain only after a write or a watcher checkpoint that ingested
  something, so a server upgraded across an eligibility change (3.1's
  headings) served queries with no vector for the newly eligible blocks
  until some unrelated write arrived, and then for as long as the pass took.
  Both hosts now schedule a drain when they open a repository whose index is
  not fresh (§2.6). The pass itself differed between the engines and was
  wrong in one of two ways: the reference deleted every vector of the model
  and embedded the whole repository again — an empty index for the length
  of the pass — and the port kept everything, including the pooled document
  vectors, which are keyed by the document input and so stayed pooled from
  the *old* set of blocks for good. One rule now (§2.6 "The index
  identity"): keep the content-addressed block vectors, embed only what
  became eligible, drop and re-pool the pooled document vectors
  (`embed::upgrade-backfills-newly-eligible-blocks`).
- **Fixed (3.3) — the order of a document's blocks was unpinned between
  equal ordinals.** Nested blocks share ordinals with top-level ones; the
  reference left the tie to SQLite and the port broke it by `block_id`. The
  pooling sum is order-sensitive in its last bits and `doc_tasks.blocks`
  lists them, so the tie is `block_id` bytewise in both
  (`embed::short-definition-embeds-fragments-do-not`, the first case where a
  nested and a top-level block of one ordinal both embed).
- **Fixed (3.5) — a weak passage scored worse than an unembeddable one.**
  Step 2's fallback was for a block with no vector; a block WITH a vector
  that was not among the 200 nearest got no vector term at all, where the
  same block without a vector would have borrowed its document's rank.
  Lowering the floor to 8 tokens (3.3) made that common: a one-sentence
  definition matched by the query's words, inside a note that is itself
  near the query, lost the rank it used to borrow. It now falls back like
  any block without a rank (`rank::hybrid-own-vector-beyond-ranks-falls-back`).
- **Fixed (3.5) — the host drained one repository and gave up on a
  failure.** `omg mcp` scheduled drains for the repository it was started
  on only, whatever `repo` a write named, so the other repositories of a
  multi-repository server were never embedded or backfilled by it; and a
  drain that failed because the provider was down was not tried again until
  the next write. §2.6 "The host's drain" pins both.
- **Open — the rest of the host's drain policy is unpinned**: both hosts
  flush at shutdown, log `embedded N block(s)`, and never fail a tool call
  on a drain error; both share one provider instance between the query path
  and the drain (the port's drain thread locks it per batch, so a query
  waits for one batch at most). `omg watch` schedules its repository at
  startup whether or not its index is fresh.
- **Pinned — bm25 needs non-matching rows.** When every indexed row matches
  a query, FTS5 clamps idf and all scores collapse to about 1e-6; fixtures
  include filler blocks so scores differ, and any added block anywhere in
  the repo changes every score (avgdl and row count).
- **Pinned — vectors of tombstoned documents linger.** Neither cache is
  pruned on deletion; the joins to live rows hide them.
- **Fixed (3.1) — the title boost read the frontmatter `title` only.** A
  document whose only title is an H1 got no title boost (the code's comment
  claimed a heading fallback). Since 3.1 the computed `_title` counts as
  well (§4 step 4; `rank::boost-title-computed`).
- **Fixed (3.1) — a document of short blocks could only earn half the
  fusion.** Through 3.0 no block under 24 tokens had a vector (§2.1; since 3.1 a heading always has one), so its best score
  was the FTS half, `1/61` times its boosts, while any long passage that
  both rankers listed scored about twice that: a short note whose heading
  is exactly the query lost to longer notes that merely mention its words.
  Such a block now takes its document's vector rank (§4 step 2), the
  computed title boosts it, and `exact` rewards the literal match
  (`rank::resolve-short-document-heading-first`).
- **Pinned — blocks under the floor never reach the document vector.**
  The pooled fallback averages *cached block vectors*, and only headings and
  blocks of ≥ 8 tokens are embedded (≥ 24 through 3.2, when a long document
  of one-sentence paragraphs pooled from its headings alone), so a document
  over the budget made only of fragments under 8 tokens pools from its
  headings — and one with no heading either stays queued forever (no row;
  `embed::pooled-doc-with-no-embeddable-blocks-stays-queued`).
- **Fixed (3.1) — short feature notes were invisible to vector search.** A
  note made of a heading and a one-line paragraph had no embeddable block:
  no heading is 24 tokens long, so neither block had a vector and the note
  was found only by its document vector. Headings now embed whenever they
  have a token (§2.1), with their context prefix as the meaningful part of
  the input (least surprising: a heading is the best-labelled text a
  document has). Every case with a heading gained its heading's task and
  vector, and every pooled document vector over a heading moved
  (`embed::heading-embeds-regardless-of-length`,
  `embed::empty-heading-does-not-embed`,
  `embed::pooled-doc-includes-heading-at-its-weight`).
- **Pinned — an empty first heading is an empty `doc_title`.** §2.2 takes
  the text of the first section heading, and an empty heading (`#` alone)
  still opens a section, so the blocks of a document that starts with one
  carry the context ` · path ·  ›  › … · type` (the empty heading does not
  embed itself, §2.1; `embed::empty-heading-does-not-embed`). The document
  header (§2.4) falls back to the path. Recorded for a decision.
- **Pinned — the heading chain of nested blocks uses their own sibling
  ordinal** against top-level section ranges, so a list item at index 0
  inherits the first section's chain whatever list it is in.
- **Pinned — the block cache is repo-blind.** `embeddings` has no `repo_id`;
  identical text under an identical context shares a vector across repos of
  the workspace (by design: content addressing).
- **Pinned — `doc_title` for the block context prefers the frontmatter
  `title`, while the document header prefers `$title`.** Two different
  precedence orders for "the title", as built.
- **Pinned — ties in `text_search` are SQLite's order** (undefined by this
  spec); fixtures avoid them. `hybrid`'s FTS pass caps at 200 hits, so a
  block ranked beyond 200 by FTS has no `fts_rank`.
- **Pinned — two identical live blocks are two hits** with equal cosine,
  ordered by id (the join is by content hash, one hit per live block).
- **Pinned — `layer` boost only records non-1.0 values**, so `proposed` and
  unknown layers leave `boosts.layer` absent.
- **Fixed (3.4) — a document was a candidate only through its blocks.**
  `resolve_docs` grouped the block candidates, and the document ranks could
  only rescore a block that was already one. A document whose `semantic()`
  score was the highest of the repository for a descriptive query was absent
  from `resolve_docs` for the same query when no block of it held every
  query term and none was among the 200 nearest block vectors. The document
  ranks now add candidates, scored `1 / (60 + doc_rank)` × the document
  boosts, and a document takes the larger of that and its best passage
  (§4; `rank::resolve-docs-document-vector-only-candidate`,
  `rank::resolve-docs-short-document-by-description`).
- **Pinned — with a query vector `resolve_docs` rarely returns fewer than
  `limit` documents.** Every document among the 200 nearest document vectors
  is a candidate, as every block among the 200 nearest block vectors always
  was for `resolve`: the result is a ranking, not a filter, and its tail is
  documents that are merely the least far. `by` and the evidence say why
  each is there; a caller that wants a cut-off reads `document.cosine`.
- **Pinned — a document with no live block is never a `resolve_docs` hit**,
  even when its document vector is the nearest: a hit carries a passage
  (`best`), and there is none to show. Recorded for a decision.
- **Pinned — the hash embedder cannot express a paraphrase.** Its vectors
  are a function of the exact string, so two inputs are either identical
  (cosine 1) or unrelated. The cases that stand for "a real model would
  find this near" pass the block's or document's own embedding input as the
  `semantic` phrase; what they pin is the candidate set, the arithmetic and
  the evidence, not the quality of any model.

## Decisions

- 2026-12-17, search 3.5: (1) §4 step 2 — a candidate that has a vector of
  its own but is not among the 200 vector hits takes its document's rank and
  cosine, with `vector_from = "document"`, exactly as a candidate with no
  vector does; a candidate inside the 200 keeps its own rank even when its
  document's is better (own passage similarity is the more specific signal;
  no minimum). Being a weak passage must not score worse than being an
  unembeddable one — which is what 3.3's floor of 8 had made of every short
  block that used to borrow. (2) §2.6 "The host's drain" pins three things
  the hosts did not do: the drain serves every repository of the host
  (each stale one at open, the one written after a write, one after
  another), a repository with semantic off or another provider is skipped
  silently, and a failed drain is retried with a backoff of 30 s doubling
  to 10 min, reset by a success or the next write and logged once per
  streak. No stored shape changed. Fixtures: one new `rank.json` case, which
  needs more than 200 embedded blocks to put a vector outside the hits (241
  headings); nothing else moved.
- 2026-12-17, search 3.4: two changes to §4, no stored shape. (1)
  **Documents are first-class candidates of `resolve_docs`**: the document
  ranks add candidates, a document's score is the larger of its best
  passage's fused score and a document-only score `1 / (60 + doc_rank)` ×
  the title, path and layer boosts, and the hit says which won (`by`) and
  carries the document's signal (`document { rank, cosine, boosts }`). The
  maximum rather than the sum because a block with no vector of its own
  already borrows the document's rank (3.1): the two are one vector and a
  sum would count it twice; and never a sum over passages, so many moderate
  passages still earn a document nothing over its best one. `best` for a
  document that entered only through its vector is a representative passage
  whose evidence says it earned nothing (`rrf: 0`). The tie rule between
  documents is the document `_id` (it was the best block's id; no fixture
  moved). `resolve` is unchanged and gets no document-only candidates: it
  returns passages, and a block that no ranker listed has no place among
  ranked ones. (2) **`within`**: `hybrid`, `resolve` and `resolve_docs` take
  a set of documents and every ranker takes its top 200 among them — the
  scope is applied before truncation. The layer takes the set, not a
  predicate: evaluating one is the surface's (`spec/surface` §4 "Scope"),
  with the query language it already has. Names: `by`, `document` and its
  `rank`/`cosine`/`boosts` are role names, single words that read the same
  in this layer's snake case and the wire's camel case; `within` is the
  layer's word for the scope (the surface argument is `where`, since there
  it is a predicate). Fixtures: six new `rank.json` cases; the four
  existing `resolve_docs` cases gained `by` (and `document` where the query
  has a vector), no hit changed place.
- 2026-12-17, search 3.3: the non-heading token floor is **8** (24 before);
  headings stay at one token (§2.1). A short note's one-sentence body — a
  definition, a decision, a rule — is 8 to 23 tokens and had no vector, so
  `semantic()` was null for it and `vector_search` could not return it
  however exactly the query described it; fragments under 8 tokens stay
  out, since their embedding would be their context prefix. Measured on a
  42k-block repository: 15.9k non-heading blocks reach 24 tokens, 24.4k
  reach 12, 28.0k reach 8, beside 7.9k headings — 8 costs about half again
  as many block vectors as 24. `semantic()` on a block stays pure passage
  similarity: null still means the block has no vector of its own, and it
  does not fall back to the document's. The index identity moves to
  `chunking: 3` and §2.6 now says what an identity change does and that a
  host drains a stale index when it opens the repository, so an existing
  repository backfills by itself and embeds only the newly eligible blocks.
  The pooling order is pinned to `(path, ordinal, block_id)`. No stored
  shape changed (a minor). Fixtures: `embed::should-embed-threshold` moved
  to 7/8/9 tokens; five new `embed.json` cases and
  `rank::vector-short-definition-is-a-hit`; the cases whose documents hold
  a block of 8 to 23 tokens gained its task, vector and pooling weight
  (`embed::heading-embeds-regardless-of-length`, `fts::edit-changes-results`,
  `rank::resolve-locator-and-preview`,
  `rank::resolve-short-document-heading-first`,
  `rank::resolve-docs-one-hit-per-document`,
  `rank::resolve-docs-best-passage-not-sum`). One ranking consequence, in
  `rank::resolve-short-document-heading-first`: a short paragraph that used
  to borrow its document's vector rank (§4 step 2) now has a vector of its
  own and ranks by it — no hit changed place.
- 2026-12-16, search 3.2: a new layer operation, `resolve_docs` (§4) —
  `hybrid` over the whole candidate set, grouped by document, a document
  scored by its best passage, `limit` counting documents, each hit `{ _id,
  _path, _title, layer?, best, more }`. Motivated by `blocks_resolve` on a
  real repository returning the same note three times in six hits: a
  document with several moderately matching paragraphs crowds out the
  others, and "which notes are about X" (or "does a note for X exist
  already") wants one hit per document. Best passage rather than a sum or a
  mean so that a long document is not favored for its length and the
  score stays the `hybrid` score of a real block (its evidence explains it);
  the grouping runs over every candidate, not the top `limit` blocks, so a
  document whose best block ranks 40th is still found when `limit` is 10.
  `_title` is the computed title only (the document row's engine name; a
  frontmatter `title` is not substituted). Nothing `hybrid` or `resolve`
  computes changed (a minor). Fixtures: four new `rank.json` cases with the
  new `resolve_docs` step.
- 2026-12-16, search 3.1: a live heading leaf embeds whenever its text has a
  token, regardless of length; every other leaf keeps the 24-token floor
  (§2.1). A heading's embedding input is its §2.2 context prefix plus its
  text, so a three-word heading is a meaningful input; without the change a
  short note (a heading and a one-line paragraph) had no block vector at all.
  Headings join the pooled document vector (§2.5) at the ordinary weight
  `max(1, estimate_tokens(text))` — small, so a heading tilts the pool
  without outweighing the paragraphs it labels; the whole-document input
  (§2.4) is unaffected. The embedding queue (`stale`, §2.3), `omg status`'s
  `embedQueue` and `omg embed`'s `embeddable`/`queued` count the same rule.
  Both engines' index identity moves to `chunking: 2`, so a repository
  indexed under 3.0 rescans once and embeds the headings of documents no
  feed entry names. No stored shape changed (a minor): every fixture with a
  heading gained its heading's `embed_tasks`/`doc_tasks.blocks` entry and
  vector, drain counts rose, pooled vectors over a heading moved, and the
  vector/hybrid hits of `rank.json` now include headings.
- 2026-12-16, search 3.1 (fusion for short documents): three ranking rules
  in §4, no stored shape changed. (1) **Document-vector fallback** — a
  candidate block with no vector of its own (not embeddable, or stale) takes
  its document's rank in a `doc_vector_search` of the same query vector
  (limit 200) and that document's cosine, recorded as `evidence.vector_from
  = "document"` (`vectorFrom` on the wire); it adds no candidates, and a
  block that has its own vector never falls back. (2) The **title** boost
  tests the computed `_title` as well as the frontmatter `title`. (3) A new
  **`exact`** boost ×2.0 when the block's normalized text equals the
  normalized query, multiplied last. Motivated by a short feature document
  whose H1 was exactly the query and which never surfaced: none of its blocks
  reach 24 tokens, so they could only earn the FTS half of RRF (≈ 1/61 ×
  1.15 × 1.10) against long passages in both lists (≈ 0.03), and its title
  was an H1, which the title boost did not read. The fallback borrows the
  document's rank rather than adding a fixed bonus, so the score stays inside
  RRF's arithmetic and a block still earns at most one vector term. The title boost reads both titles (rather than
  §2.4's "computed first" precedence) so no document that matched before
  loses its boost. Fixtures: six new `rank.json` cases; the hybrid/resolve
  expectations of `hybrid-stale-ctx-row-ignored`, `hybrid-fusion-both-rankers`,
  `boost-title`, `boost-heading` and `resolve-locator-and-preview` moved by
  these rules (their short blocks and H1s), nothing else.
- 2026-10-20, search 3.0 (`spec/surface` 5.0 "underscore = engine"): the
  two tool-facing hit shapes take the block row's engine names —
  `text_search` `{ _id, _doc_id, _path, _type, _text, score }` (§1.3),
  `resolve` `{ _id, locator, preview, evidence }` (§4). The surface's rule
  became one rule for every record kind: a bare name is user-authored, an
  underscore-prefixed name is engine-provided, and a result key carrying a
  row attribute is spelled as that attribute — so `id`, `doc_id`, `path`,
  `type` and `text` move and the role keys `score`, `locator`, `preview`,
  `evidence` stay. The `vector_search` and `hybrid` hits (`{ block_id,
  doc_id, path, cosine }`, the `evidence` record) are the layer's internal
  shapes, pinned by the fixtures under the layer's own names and returned
  by no tool: unchanged. Only the two surfaced shapes moved — a result key
  renamed is a major, as 2.0 was. Fixtures: every `text_search`/`resolve`
  expectation of `fts.json`/`rank.json` re-keyed, nothing else. The Rust
  `omgbase-search` follows in a separate round; until it lands its spec
  runner is red by design.
- 2026-10-11, search 2.0 (surface 3.0 batch 3): the renamed hit keys are
  bare — `text_search` `{ id, doc_id, path, … }`, `resolve` `{ id, locator,
  … }` — because `spec/surface` §1.2's final rule gives omgbase no `$` names
  (`$` is OQX's); the entry below described the `$id`/`$path` interim spelling
  of the same unshipped 2.0 line. Fixtures: the two hit shapes re-keyed again,
  nothing else.
- 2026-10-11, search 2.0: the `text_search` and `resolve` hits name the
  block row the way the surface's row rule does (`spec/surface` §1.2, 3.0:
  `$` marks the engine-provided names that contend with user names, every
  other engine-provided name is a plain field, and a result key carrying a
  row attribute is spelled as that attribute) — `block_id` → `$id`, `path`
  → `$path` on a text hit, `id` → `$id` on a resolve hit; `doc_id`, `type`,
  `text`, `score`, `locator`, `preview`, `evidence` are unchanged, as is the
  `vector_search` hit (`{ block_id, doc_id, path, cosine }`), an internal
  shape no tool returns. Only the two tool-facing hit shapes changed — a
  result key renamed is a major. Fixtures: every `text_search`/`resolve`
  expectation of `fts.json`/`rank.json` re-keyed, nothing else.
- 2026-09-26, search 1.0 specified as built. The fixture embedder is a runner
  device, like the fixture id minter: it never ships in a product path.
- 2026-09-26, search 1.1: a block's vector is the row for its current
  `(content_hash, ctx_hash)` only; stale rows are cache, never candidates.
- 2026-09-26, search 1.2: only leaf blocks are indexed and embedded; the
  FTS rebuild is `'delete-all'` plus leaf inserts. No stored shape changed.
