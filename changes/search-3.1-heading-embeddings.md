---
npm:
  "@omgbase/core": minor
crates:
  omgbase-search: minor
  omgbase-store: patch
  omgbase: patch
---
Headings embed regardless of length (`spec/search` 3.1, §2.1). A live heading leaf with at least one token now gets its own block vector — its input is the §2.2 context prefix (`doc_title · path · heading_chain · heading`) plus the heading, so even a one-word heading is a meaningful input — while every other leaf keeps the 24-token floor. Short notes (a heading and a one-line paragraph) are no longer invisible to block-level vector search.

- `shouldEmbedBlock(type, text)` (`@omgbase/core`) and `should_embed_block(block_type, text)` / `HEADING_TYPE` (`omgbase-search`) are the §2.1 rule; `shouldEmbed` / `should_embed` stay as the token floor alone.
- Headings join the pooled document vector (§2.5) at the ordinary weight `max(1, estimate_tokens(text))`; the whole-document input (§2.4) is unchanged.
- The embedding queue (`staleBlocks` / `stale_blocks`), `omg status`'s `embedQueue` and `omg embed`'s `embeddable`/`queued` count the new rule (the stale check no longer re-applies a text-only floor to the already-filtered tasks).
- The semantic index identity's `chunking` is now 2 in both engines, so an index built under search 3.0 rescans once and embeds the headings of documents the feed does not name.
