// Named fences and views (spec/graph §2.1; spec/surface §1.6): the info
// parser, the node kinds, the one dispatch on a fence's (language, role) pair
// and the source rule. They are pure functions of a block's `attrs` and `raw`
// and live in `core/fences.ts`, where the store's rebuild reaches them too
// (core never imports a sibling module); this module is their name in the
// graph layer.
export * from "../core/fences.js";
