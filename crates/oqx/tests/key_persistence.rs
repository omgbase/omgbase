//! A `$key` a block assigns stays with the record (SEMANTICS §16, since 0.34)
//! at the host seam: what the spec fixtures cannot say, because it depends on a
//! `DataContext` rather than on the language — a host that names its rows wins
//! over a `$key` member, the rows it does not name fall to the record's own
//! `$key` and then to the structural value, and the trait's default `identity`
//! (which answers the row) names nothing. The Rust counterpart of
//! `packages/oqx/test/key-persistence.test.ts`.

use oqx::{
    DataContext, DefaultContext, Engine, InMemoryEngine, Object, Result, Value, execute,
    execute_with, parse_string, resolve_aliases,
};
use serde_json::{Value as Json, json};

fn roots(j: Json) -> Object {
    match Value::from_json(j) {
        Value::Object(o) => o,
        _ => panic!("roots are an object"),
    }
}

/// Store rows: each is known by its `id`, and two of them carry a `$key`
/// member of their own (a host's rows may hold any property).
fn docs() -> Json {
    json!([
        { "id": "d_1", "title": "One", "$key": "mine" },
        { "id": "d_2", "title": "Two", "$key": "mine" },
        { "id": "d_3", "title": "Three" },
    ])
}

/// A store-like context: an object with an `id` is one of its rows, known by
/// it; of anything else it answers the value itself — it does not name it.
struct Store(DefaultContext);

impl Store {
    fn new(j: Json) -> Self {
        Self(DefaultContext::new(roots(j)))
    }
}

impl DataContext for Store {
    fn root(&self, name: &str) -> Value {
        self.0.root(name)
    }
    fn root_object(&self) -> Value {
        self.0.root_object()
    }
    fn get(&self, row: &Value, key: &str) -> Result<Value> {
        self.0.get(row, key)
    }
    fn to_rows(&self, value: &Value) -> Vec<Value> {
        self.0.to_rows(value)
    }
    fn identity(&self, row: &Value) -> Value {
        match row.as_object().and_then(|o| o.get("id")) {
            Some(id) => id.clone(),
            None => row.clone(),
        }
    }
    fn call_function(&self, name: &str, args: &[Value]) -> Option<Result<Value>> {
        self.0.call_function(name, args)
    }
    fn call_method(&self, name: &str, recv: &Value, args: &[Value]) -> Option<Result<Value>> {
        self.0.call_method(name, recv, args)
    }
}

fn store(src: &str) -> Json {
    execute_with(src, Store::new(json!({ "s": { "docs": docs() } })))
        .unwrap()
        .to_canonical_json()
}

#[test]
fn a_row_the_host_names_keeps_its_id_whatever_key_it_carries() {
    assert_eq!(
        store(
            "s { ks: docs { $key values }, n: docs count distinct { }, same: docs[0] is docs[1] }"
        ),
        json!({ "ks": ["d_1", "d_2", "d_3"], "n": 3, "same": false })
    );
    // The lookup is by the host's id; the `$key` member names nothing here.
    assert_eq!(
        store(r#"s { a: docs["d_2"].title, b: docs["mine"] }"#),
        json!({ "a": "Two" })
    );
    // A record a query derives that the host still names (it kept `id`) is the
    // host's row, though the block projected a `$key` onto it.
    assert_eq!(
        store(
            r#"s { rs: docs { $key: title, id }, ks: rs { $key values }, byId: rs["d_2"].id, byKey: rs["Two"] }"#
        ),
        json!({
            "rs": [
                { "$key": "One", "id": "d_1" },
                { "$key": "Two", "id": "d_2" },
                { "$key": "Three", "id": "d_3" },
            ],
            "ks": ["d_1", "d_2", "d_3"],
            "byId": "d_2",
        })
    );
}

#[test]
fn a_record_the_host_does_not_name_is_known_by_its_own_key_then_structurally() {
    // No `id` in the projection: the host answers the record itself.
    assert_eq!(
        store(
            r#"s { rs: docs { $key: title, t: title }, ks: rs { $key values }, v: rs["Two"].t, n: rs count distinct { } }"#
        ),
        json!({
            "rs": [
                { "$key": "One", "t": "One" },
                { "$key": "Two", "t": "Two" },
                { "$key": "Three", "t": "Three" },
            ],
            "ks": ["One", "Two", "Three"],
            "v": "Two",
            "n": 3,
        })
    );
    // The store rows' own `$key` member, carried into a record the host does
    // not name: two records with one key are the same thing.
    assert_eq!(
        store(
            r#"s { rs: docs { $key: $it["$key"], t: title }, n: rs count distinct { }, kept: rs distinct { t values }, same: rs[0] is rs[1], v: rs["mine"].t }"#
        ),
        json!({
            "rs": [
                { "$key": "mine", "t": "One" },
                { "$key": "mine", "t": "Two" },
                { "t": "Three" },
            ],
            "n": 2,
            "kept": ["One", "Two", "Three"],
            "same": true,
            "v": "One",
        })
    );
    // No `$key` at all: structural.
    assert_eq!(
        store("s { rs: docs { t: title }, ks: rs { $key values } }"),
        json!({
            "rs": [{ "t": "One" }, { "t": "Two" }, { "t": "Three" }],
            "ks": [{ "t": "One" }, { "t": "Two" }, { "t": "Three" }],
        })
    );
}

#[test]
fn a_walk_over_host_rows_and_keyed_records_tells_them_apart() {
    // `a` is a host row (known by id); its successors are records the host does
    // not name, recognised by the `$key` they carry: the second `k` is a cycle.
    let tree = json!({ "tree": [
        { "id": "a", "next": [
            { "$key": "k", "n": 1, "next": [
                { "$key": "k", "n": 2, "next": [{ "$key": "z" }] },
            ] },
        ] },
    ] });
    assert_eq!(
        execute_with(
            "tree { k: $key, n, s: $stop follow next order by $ordinal }",
            Store::new(tree)
        )
        .unwrap()
        .to_canonical_json(),
        json!([
            { "k": "a", "s": "interior" },
            { "k": "k", "n": 1, "s": "interior" },
            { "k": "k", "n": 2, "s": "cycle" },
        ])
    );
}

#[test]
fn default_context_names_nothing_a_records_own_key_else_its_structural_value() {
    assert_eq!(
        execute(
            r#"s { ks: docs { $key values }, n: docs count distinct { }, same: docs[0] is docs[1], v: docs["mine"].title }"#,
            roots(json!({ "s": { "docs": docs() } }))
        )
        .unwrap()
        .to_canonical_json(),
        json!({
            "ks": ["mine", "mine", { "id": "d_3", "title": "Three" }],
            "n": 2,
            "same": true,
            "v": "One",
        })
    );
}

#[test]
fn a_context_that_answers_an_absent_identity_names_the_row_by_it_as_before() {
    // `identity` is asked first and anything but the row itself is its answer
    // — an absent one included: the rule of a `$key` member is for rows the
    // host hands back unnamed.
    struct Lax(DefaultContext);
    impl DataContext for Lax {
        fn root(&self, name: &str) -> Value {
            self.0.root(name)
        }
        fn get(&self, row: &Value, key: &str) -> Result<Value> {
            self.0.get(row, key)
        }
        fn to_rows(&self, value: &Value) -> Vec<Value> {
            self.0.to_rows(value)
        }
        fn identity(&self, row: &Value) -> Value {
            DefaultContext::read(row, "id")
        }
        fn call_function(&self, name: &str, args: &[Value]) -> Option<Result<Value>> {
            self.0.call_function(name, args)
        }
    }
    let ctx = Lax(DefaultContext::new(roots(
        json!({ "s": { "xs": [{ "$key": "a" }, { "$key": "b" }] } }),
    )));
    assert_eq!(
        execute_with("s { ks: xs { k: $key }, n: xs count distinct { } }", ctx)
            .unwrap()
            .to_canonical_json(),
        json!({ "ks": [{}, {}], "n": 1 })
    );
}

#[test]
fn a_record_holding_nan_is_still_known_by_its_key() {
    // The default `identity` answers a clone of the row; "the row itself" is
    // exact sameness, so a member that is not equal to itself does not make
    // the record look named.
    assert_eq!(
        execute(
            "s { rs: xs { $key: id, r: n / 0 }, ks: rs { $key values } }",
            roots(json!({ "s": { "xs": [{ "id": "a", "n": 0 }] } }))
        )
        .unwrap()
        .to_canonical_json()["ks"],
        json!(["a"])
    );
}

#[test]
fn planned_and_naive_agree_on_keyed_records() {
    let data = json!({ "s": { "docs": docs() }, "r": [{ "want": "Two" }, { "want": "Nope" }] });
    let src = r#"r { want, hit: ^s.docs { $key: title, t: title }[t == ^want] { k: $key }, n: ^s.docs { $key: $it["$key"], t: title } count distinct { } }"#;
    let q = resolve_aliases(&parse_string(src).unwrap()).unwrap();
    let planned = InMemoryEngine::new(DefaultContext::new(roots(data.clone())))
        .run(&q, &[])
        .unwrap()
        .into_value()
        .to_canonical_json();
    let naive = InMemoryEngine::new(DefaultContext::new(roots(data.clone())))
        .with_rules(&[])
        .run(&q, &[])
        .unwrap()
        .into_value()
        .to_canonical_json();
    assert_eq!(planned, naive);
    assert_eq!(
        planned,
        json!([
            { "want": "Two", "hit": { "k": "Two" }, "n": 2 },
            { "want": "Nope", "hit": null, "n": 2 },
        ])
    );
    let store_planned = InMemoryEngine::new(Store::new(data.clone()))
        .run(&q, &[])
        .unwrap()
        .into_value()
        .to_canonical_json();
    let store_naive = InMemoryEngine::new(Store::new(data))
        .with_rules(&[])
        .run(&q, &[])
        .unwrap()
        .into_value()
        .to_canonical_json();
    assert_eq!(store_planned, store_naive);
    assert_eq!(store_planned, planned);
}
