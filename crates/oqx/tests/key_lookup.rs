//! The key lookup `x["name"]` (SEMANTICS §27) at the host seam: what the spec
//! fixtures cannot say, because it depends on a `DataContext` rather than on
//! the language — a host identity for rows, a host that says which objects are
//! collections, the identity index a context may answer the collection case
//! from, a `get` of the host's own, the builder and the printer, and the
//! planners declining. The Rust counterpart of
//! `packages/oqx/test/key-lookup.test.ts`.

use std::cell::RefCell;
use std::rc::Rc;

use oqx::{
    DataContext, DefaultContext, Engine, IndexedCollection, Object, OqxResult, PlannedEngine,
    QueryPlanner, Result, RowIndex, Value, build, execute, execute_with, has_lookup, parse_string,
    print, print_query, resolve_aliases,
};

fn s(x: &str) -> Value {
    Value::Str(x.to_owned())
}

fn num(n: f64) -> Value {
    Value::Number(n)
}

fn obj(pairs: &[(&str, Value)]) -> Value {
    Value::Object(
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), v.clone()))
            .collect(),
    )
}

fn roots(pairs: &[(&str, Value)]) -> Object {
    pairs
        .iter()
        .map(|(k, v)| ((*k).to_owned(), v.clone()))
        .collect()
}

fn docs() -> Vec<Value> {
    vec![
        obj(&[("id", s("d_1")), ("title", s("One"))]),
        obj(&[("id", s("d_2")), ("title", s("Two"))]),
        obj(&[("id", s("d_2")), ("title", s("Two again"))]),
    ]
}

/// The marker a store-like context hands out for a table it has not read.
fn table() -> Value {
    obj(&[("__table", s("docs"))])
}

fn is_table(v: &Value) -> bool {
    v.as_object()
        .and_then(|o| o.get("__table"))
        .is_some_and(|t| *t == s("docs"))
}

/// A store-like context: its rows are known by their `id`; `docs` is the plain
/// array, or — `lazy` — a table marker that is a collection; with `indexed` the
/// marker answers the identity index and must never be read whole.
struct Store {
    inner: DefaultContext,
    lazy: bool,
    indexed: bool,
    asked: RefCell<Vec<Value>>,
}

impl Store {
    fn new(lazy: bool, indexed: bool) -> Self {
        Self {
            inner: DefaultContext::new(roots(&[
                ("docs", Value::Array(docs())),
                ("cfg", obj(&[("__table", s("a member"))])),
                ("r", Value::Array(vec![obj(&[])])),
            ])),
            lazy,
            indexed,
            asked: RefCell::new(Vec::new()),
        }
    }
}

struct IdentityIndex<'a>(&'a Store);

impl RowIndex for IdentityIndex<'_> {
    fn lookup(&self, _value: &Value) -> Vec<usize> {
        panic!("the lookup takes rows, not positions")
    }
    fn lookup_rows(&self, value: &Value) -> Option<Result<Vec<Value>>> {
        self.0.asked.borrow_mut().push(value.clone());
        Some(Ok(docs()
            .into_iter()
            .filter(|d| DefaultContext::read(d, "id") == *value)
            .collect()))
    }
}

impl DataContext for Store {
    fn root(&self, name: &str) -> Value {
        if name == "docs" && self.lazy {
            table()
        } else {
            self.inner.root(name)
        }
    }
    fn get(&self, row: &Value, key: &str) -> Result<Value> {
        assert!(!is_table(row), "a collection has no members");
        self.inner.get(row, key)
    }
    fn to_rows(&self, value: &Value) -> Vec<Value> {
        if is_table(value) {
            assert!(!self.indexed, "the table was scanned");
            return docs();
        }
        self.inner.to_rows(value)
    }
    fn is_single(&self, value: &Value) -> bool {
        !is_table(value)
    }
    fn identity(&self, row: &Value) -> Value {
        match row.as_object().and_then(|o| o.get("id")) {
            Some(id) => id.clone(),
            None => row.clone(),
        }
    }
    fn call_function(&self, name: &str, args: &[Value]) -> Option<Result<Value>> {
        self.inner.call_function(name, args)
    }
    fn call_method(&self, name: &str, recv: &Value, args: &[Value]) -> Option<Result<Value>> {
        self.inner.call_method(name, recv, args)
    }
    fn index_for(&self, collection: &Value, path: &[String]) -> Option<Rc<dyn RowIndex + '_>> {
        (self.indexed && is_table(collection) && path == ["$key"])
            .then(|| Rc::new(IdentityIndex(self)) as Rc<dyn RowIndex + '_>)
    }
}

#[test]
fn over_a_collection_the_hosts_identity_is_the_key_and_the_first_row_wins() {
    let out = execute_with(
        r#"r { a: ^docs["d_1"].title, b: ^docs["d_2"].title, c: ^docs["d_9"], same: ^docs["d_2"] is ^docs[id == "d_2"] }"#,
        Store::new(false, false),
    )
    .unwrap();
    assert_eq!(
        out,
        Value::Array(vec![obj(&[
            ("a", s("One")),
            ("b", s("Two")),
            ("c", Value::Undefined),
            ("same", Value::Bool(true)),
        ])])
    );
    // The lookup as the query's collection: one row, so one record.
    assert_eq!(
        execute_with(r#"docs["d_1"] { title }"#, Store::new(false, false)).unwrap(),
        obj(&[("title", s("One"))])
    );
    // Without a host identity the same rows are known structurally: no string equals one.
    let plain = roots(&[
        ("docs", Value::Array(docs())),
        ("r", Value::Array(vec![obj(&[])])),
    ]);
    assert_eq!(
        execute(r#"r { v: ^docs["d_1"] }"#, plain).unwrap(),
        Value::Array(vec![obj(&[("v", Value::Undefined)])])
    );
}

#[test]
fn the_context_says_which_objects_are_collections() {
    // The table marker is an object, but a collection: the key names a row. The
    // same-shaped `cfg` record is one object: the key names its member.
    let out = execute_with(
        r#"r { a: ^docs["d_2"].title, b: ^docs["__table"], c: ^cfg["__table"] }"#,
        Store::new(true, false),
    );
    assert_eq!(
        out.unwrap(),
        Value::Array(vec![obj(&[
            ("a", s("Two")),
            ("b", Value::Undefined),
            ("c", s("a member")),
        ])])
    );
}

#[test]
fn a_contexts_identity_index_answers_the_collection_case_without_a_scan() {
    let query = parse_string(r#"r { a: ^docs["d_2"].title, b: ^docs["d_9"] }"#).unwrap();
    let engine = oqx::InMemoryEngine::new(Store::new(true, true));
    let out = engine.run(&query, &[]).unwrap().into_value();
    assert_eq!(
        out,
        Value::Array(vec![obj(&[("a", s("Two")), ("b", Value::Undefined)])])
    );
    assert_eq!(*engine.context().asked.borrow(), vec![s("d_2"), s("d_9")]);

    // `IndexedCollection` indexes properties, never the identity: asked for
    // `$key` it declines, whatever its fields are called.
    let indexed = IndexedCollection::new("docs", docs(), &["id", "$key"]);
    assert!(
        indexed
            .index_for(&Value::Array(docs()), &["$key".to_owned()])
            .is_none()
    );
    assert!(
        indexed
            .index_for(&Value::Array(docs()), &["id".to_owned()])
            .is_some()
    );
}

#[test]
fn the_builder_and_the_printer() {
    use build::{deref, field, ident, lit, lookup, member, query, required};
    let p = |e: oqx::Expr| -> String {
        let mut q = query(ident("r"));
        q.select = vec![field("x", e)];
        print_query(&q).unwrap()
    };
    assert_eq!(p(lookup(ident("a"), "k")), r#"r { x: a["k"] }"#);
    assert_eq!(
        p(lookup(lookup(ident("a"), "b"), "c-d")),
        r#"r { x: a["b"]["c-d"] }"#
    );
    assert_eq!(
        p(member(lookup(ident("$it"), "my key"), "n")),
        r#"r { x: $it["my key"].n }"#
    );
    assert_eq!(p(lookup(ident("a"), "q\"\n\\")), r#"r { x: a["q\"\n\\"] }"#);
    assert_eq!(p(required(lookup(ident("a"), "k"))), r#"r { x: a["k"]! }"#);
    assert_eq!(
        p(lookup(
            build::binary(oqx::BinaryOp::Add, ident("a"), lit(1.0)),
            "k"
        )),
        r#"r { x: (a + 1)["k"] }"#
    );
    assert_eq!(p(lookup(deref(ident("a")), "k")), r#"r { x: @a["k"] }"#);
    assert_eq!(p(deref(lookup(ident("a"), "k"))), r#"r { x: @(a["k"]) }"#);

    // An item named by a key that is no identifier prints without an alias;
    // when it leads the body the projection keeps its keyword.
    let round =
        |src: &str| -> String { print(oqx::Node::Query(&parse_string(src).unwrap())).unwrap() };
    assert_eq!(
        round(r#"r { $it["my-key"], id }"#),
        r#"r { select $it["my-key"], id: id }"#
    );
    assert_eq!(
        round(r#"r { id, $it["my-key"] }"#),
        r#"r { id: id, $it["my-key"] }"#
    );
    assert_eq!(round(r#"r { $it["from"] }"#), r#"r { select $it["from"] }"#);
    assert_eq!(round("r { $it['theme'] }"), r#"r { theme: $it["theme"] }"#);
    assert_eq!(
        round(r#"r { select jobs[0]["a-b"] }"#),
        r#"r { select jobs first { offset 0 }["a-b"] }"#
    );
    assert_eq!(round(r#"a["k"] { name }"#), r#"a["k"] { name: name }"#);
    assert_eq!(round(r#"a["k"] first"#), r#"a["k"] first"#);
}

#[test]
fn the_planners_decline_a_query_that_holds_a_key_lookup() {
    let emp = vec![
        obj(&[("id", num(1.0)), ("meta", obj(&[("cost-center", s("x"))]))]),
        obj(&[("id", num(2.0)), ("meta", obj(&[("cost-center", s("y"))]))]),
    ];
    let parse = |src: &str| resolve_aliases(&parse_string(src).unwrap()).unwrap();
    let with_lookup = parse(r#"emp { id, cc: meta["cost-center"] where id == 2 }"#);
    assert!(has_lookup(&with_lookup));
    assert!(!has_lookup(&parse("emp { id where id == 2 }")));
    assert!(has_lookup(&parse(
        r#"emp { id, ks: kids { x: ^meta["k"] } }"#
    )));
    assert!(!has_lookup(&parse(r#"emp { x: tags["a" == "a"] }"#)));

    let indexed = IndexedCollection::new("emp", emp.clone(), &["id"]);
    assert!(indexed.plan(&with_lookup, &[]).is_none());
    assert!(
        indexed
            .plan(&parse("emp { id where id == 2 }"), &[])
            .is_some()
    );

    let fallback = DefaultContext::new(roots(&[("emp", Value::Array(emp))]));
    let engine = PlannedEngine::with_fallback(indexed, fallback);
    let OqxResult::Collect(rows) = engine.run(&with_lookup, &[]).unwrap() else {
        panic!("collect expected");
    };
    assert_eq!(rows, vec![obj(&[("id", num(2.0)), ("cc", s("y"))])]);
}
