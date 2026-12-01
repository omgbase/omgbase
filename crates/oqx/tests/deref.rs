//! The dereference operator `@` (SEMANTICS §26) at the host seam: what the spec
//! fixtures cannot say, because it depends on a `DataContext` rather than on
//! the language — `DataContext::resolver` itself, the pass-through
//! `DefaultContext` applies, a resolver that raises, a host identity for
//! resolved objects, the entry points and the planners declining. The Rust
//! counterpart of `packages/oqx/test/deref.test.ts`.

use std::sync::{Arc, Mutex};

use oqx::{
    DataContext, DefaultContext, Engine, InMemoryEngine, IndexedCollection, Object, OqxError,
    OqxResult, PlannedEngine, QueryPlanner, Resolver, Result, Stage, Value, build, execute,
    execute_with, has_deref, parse_string, print, resolve_aliases, run_query_with,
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

fn acme() -> Value {
    obj(&[("name", s("Acme")), ("city", s("Paris"))])
}

fn globex() -> Value {
    obj(&[("name", s("Globex")), ("city", s("Oslo"))])
}

fn lookup(v: &Value) -> Result<Value> {
    Ok(match v {
        Value::Str(a) if a == "/co/acme.md" => acme(),
        Value::Str(a) if a == "/co/globex.md" => globex(),
        _ => Value::Undefined,
    })
}

fn people() -> Value {
    Value::Array(vec![
        obj(&[("name", s("ann")), ("employer", s("/co/acme.md"))]),
        obj(&[("name", s("bob")), ("employer", s("/co/nope.md"))]),
    ])
}

fn is_no_resolver(e: &OqxError) -> bool {
    e.stage == Stage::Eval && e.message.contains("`@`") && e.message.contains("no resolver")
}

#[test]
fn execute_with_takes_a_context_that_has_the_resolver() {
    let ctx = DefaultContext::new(roots(&[("people", people())])).with_resolver(lookup);
    let out = execute_with("people { name, co: @employer.name }", ctx).unwrap();
    assert_eq!(
        out,
        Value::Array(vec![
            obj(&[("name", s("ann")), ("co", s("Acme"))]),
            obj(&[("name", s("bob")), ("co", Value::Undefined)]),
        ])
    );
    let ctx =
        DefaultContext::new(roots(&[("r", Value::Array(vec![obj(&[])]))])).with_resolver(lookup);
    let q = parse_string(r#"r { @"/co/globex.md".city values }"#).unwrap();
    assert_eq!(
        run_query_with(&q, &[], ctx).unwrap().into_value(),
        Value::Array(vec![s("Oslo")])
    );
}

#[test]
fn a_context_without_a_resolver_raises_for_every_deref_an_absent_operand_included() {
    let r = roots(&[("people", people())]);
    assert!(is_no_resolver(
        &execute("people { name, co: @employer }", r.clone()).unwrap_err()
    ));
    assert!(is_no_resolver(
        &execute("people { name, co: @nope }", r.clone()).unwrap_err()
    ));
    assert!(DefaultContext::new(r.clone()).resolver().is_none());
    assert!(
        DefaultContext::new(r)
            .with_resolver(lookup)
            .resolver()
            .is_some()
    );
}

#[test]
fn the_host_is_asked_once_per_present_member_in_order_and_never_for_an_absent_value() {
    let asked: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&asked);
    let xs = Value::Array(vec![
        s("/co/acme.md"),
        Value::Null,
        s("/zip"),
        s("/co/acme.md"),
        Value::Array(vec![s("/co/acme.md")]),
        num(7.0),
    ]);
    let ctx = DefaultContext::new(roots(&[(
        "r",
        Value::Array(vec![obj(&[("xs", xs), ("n", Value::Null)])]),
    )]))
    .with_resolver(move |v| {
        log.lock().unwrap().push(v.clone());
        lookup(v)
    });
    let engine = InMemoryEngine::new(ctx);
    let run = |src: &str| -> Value {
        engine
            .run(&resolve_aliases(&parse_string(src).unwrap()).unwrap(), &[])
            .unwrap()
            .into_value()
    };
    assert_eq!(
        run("r { @xs values }"),
        Value::Array(vec![Value::Array(vec![
            acme(),
            Value::Undefined,
            Value::Undefined,
            acme(),
            Value::Undefined,
            Value::Undefined,
        ])])
    );
    assert_eq!(
        *asked.lock().unwrap(),
        vec![
            s("/co/acme.md"),
            s("/zip"),
            s("/co/acme.md"),
            Value::Array(vec![s("/co/acme.md")]),
            num(7.0),
        ]
    );
    asked.lock().unwrap().clear();
    assert_eq!(
        run("r { x: @nope, y: @n }"),
        Value::Array(vec![obj(&[
            ("x", Value::Undefined),
            ("y", Value::Undefined)
        ])])
    );
    assert!(asked.lock().unwrap().is_empty());
}

#[test]
fn default_context_passes_an_object_through_without_calling_the_resolver() {
    let asked: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&asked);
    let ctx = DefaultContext::new(roots(&[(
        "r",
        Value::Array(vec![obj(&[("co", acme()), ("addr", s("/co/acme.md"))])]),
    )]))
    .with_resolver(move |v| {
        log.lock().unwrap().push(v.clone());
        lookup(v)
    });
    let out = execute_with("r { a: @co, b: @@addr }", ctx).unwrap();
    assert_eq!(
        out,
        Value::Array(vec![obj(&[("a", acme()), ("b", acme())])])
    );
    assert_eq!(*asked.lock().unwrap(), vec![s("/co/acme.md")]);
}

#[test]
fn a_resolvers_null_is_nothing() {
    let ctx = DefaultContext::new(roots(&[("r", Value::Array(vec![obj(&[])]))]))
        .with_resolver(|_| Ok(Value::Null));
    assert_eq!(
        execute_with(r#"r { @"/x" values }"#, ctx).unwrap(),
        Value::Array(vec![Value::Undefined])
    );
}

#[test]
fn a_resolver_may_raise_and_the_error_is_the_querys() {
    let ctx = DefaultContext::new(roots(&[("r", Value::Array(vec![obj(&[])]))])).with_resolver(
        |v| match v {
            Value::Str(a) if a == "ambiguous" => Err(OqxError::eval(
                "ambiguous address `ambiguous`: 2 documents match",
            )),
            other => lookup(other),
        },
    );
    let e = execute_with(r#"r { @"ambiguous" values }"#, ctx).unwrap_err();
    assert_eq!(e.stage, Stage::Eval);
    assert!(e.message.contains("ambiguous address"));
}

// Rows are known by `id`; an address is `#<id>`. Two addresses of one row are
// that row. The context is its own resolver.
struct Store {
    inner: DefaultContext,
}

impl Store {
    fn row(id: &str) -> Value {
        obj(&[("id", s(id)), ("title", s(&id.to_uppercase()))])
    }
}

impl Resolver for Store {
    fn resolve(&self, value: &Value) -> Result<Value> {
        Ok(match value {
            Value::Str(a) if a == "#a" || a == "#b" => Store::row(&a[1..]),
            Value::Object(_) => value.clone(),
            _ => Value::Undefined,
        })
    }
}

impl DataContext for Store {
    fn root(&self, name: &str) -> Value {
        self.inner.root(name)
    }
    fn get(&self, row: &Value, key: &str) -> Result<Value> {
        self.inner.get(row, key)
    }
    fn to_rows(&self, value: &Value) -> Vec<Value> {
        self.inner.to_rows(value)
    }
    fn call_function(&self, name: &str, args: &[Value]) -> Option<Result<Value>> {
        self.inner.call_function(name, args)
    }
    fn call_method(&self, name: &str, recv: &Value, args: &[Value]) -> Option<Result<Value>> {
        self.inner.call_method(name, recv, args)
    }
    fn identity(&self, row: &Value) -> Value {
        match row.as_object().and_then(|o| o.get("id")) {
            Some(id) => id.clone(),
            None => row.clone(),
        }
    }
    fn resolver(&self) -> Option<&dyn Resolver> {
        Some(self)
    }
}

#[test]
fn a_custom_context_resolves_to_its_own_rows_and_names_their_identity() {
    let refs = Value::Array(vec![s("#a"), s("#b"), s("#a"), s("#zip")]);
    let engine = InMemoryEngine::new(Store {
        inner: DefaultContext::new(roots(&[("r", Value::Array(vec![obj(&[("refs", refs)])]))])),
    });
    let run = |src: &str| -> Value {
        engine
            .run(&resolve_aliases(&parse_string(src).unwrap()).unwrap(), &[])
            .unwrap()
            .into_value()
    };
    assert_eq!(
        run("r { @refs? distinct { title values } values }"),
        Value::Array(vec![Value::Array(vec![s("A"), s("B")])])
    );
    assert_eq!(
        run(r##"r { same: @"#a" is @"#a", other: @"#a" is @"#b" }"##),
        Value::Array(vec![obj(&[
            ("same", Value::Bool(true)),
            ("other", Value::Bool(false))
        ])])
    );
    assert_eq!(
        run("r { ks: @refs? { $key values } }"),
        Value::Array(vec![obj(&[(
            "ks",
            Value::Array(vec![s("a"), s("b"), s("a")])
        )])])
    );
}

#[test]
fn the_planners_decline_a_query_that_holds_a_dereference() {
    let emp = vec![
        obj(&[("id", num(1.0)), ("co", s("/co/acme.md"))]),
        obj(&[("id", num(2.0)), ("co", s("/co/globex.md"))]),
    ];
    let parse = |src: &str| resolve_aliases(&parse_string(src).unwrap()).unwrap();
    let with_deref = parse("emp { id, city: @co.city where id == 2 }");
    assert!(has_deref(&with_deref));
    assert!(!has_deref(&parse("emp { id where id == 2 }")));
    assert!(has_deref(&parse("emp { id, ks: kids { x: @^co } }")));
    assert!(has_deref(&parse(r#"@"/x".leads { who }"#)));

    let indexed = IndexedCollection::new("emp", emp.clone(), &["id"]);
    assert!(indexed.plan(&with_deref, &[]).is_none());
    assert!(
        indexed
            .plan(&parse("emp { id where id == 2 }"), &[])
            .is_some()
    );

    // Declined, the fallback context — which has the resolver — answers.
    let fallback = DefaultContext::new(roots(&[("emp", Value::Array(emp))])).with_resolver(lookup);
    let engine = PlannedEngine::with_fallback(indexed, fallback);
    let OqxResult::Collect(rows) = engine.run(&with_deref, &[]).unwrap() else {
        panic!("collect expected");
    };
    assert_eq!(rows, vec![obj(&[("id", num(2.0)), ("city", s("Oslo"))])]);
}

#[test]
fn the_builder_and_the_printer_parenthesize_exactly_a_non_primary_operand() {
    use build::{binary, call, deref, field, ident, lit, member, outer, required, tuple};
    let p = |e: oqx::Expr| -> String {
        let mut q = build::query(ident("r"));
        q.select = vec![field("x", e)];
        print(oqx::Node::Query(&q)).unwrap()
    };
    assert_eq!(p(deref(ident("a"))), "r { x: @a }");
    assert_eq!(p(deref(lit("/a.md"))), r#"r { x: @"/a.md" }"#);
    assert_eq!(p(deref(outer(1, "a"))), "r { x: @^a }");
    assert_eq!(p(deref(deref(ident("a")))), "r { x: @@a }");
    assert_eq!(
        p(deref(tuple(vec![ident("a"), ident("b")]))),
        "r { x: @(a, b) }"
    );
    assert_eq!(
        p(deref(build::template(vec![
            build::text("/co/"),
            build::interp(ident("slug")),
            build::text(".md"),
        ]))),
        "r { x: @`/co/${slug}.md` }"
    );
    assert_eq!(p(deref(member(ident("a"), "b"))), "r { x: @(a.b) }");
    assert_eq!(p(member(deref(ident("a")), "b")), "r { x: @a.b }");
    assert_eq!(
        p(deref(call(None, "f", vec![ident("a")]))),
        "r { x: @(f(a)) }"
    );
    assert_eq!(p(deref(required(ident("a")))), "r { x: @(a!) }");
    assert_eq!(p(required(deref(ident("a")))), "r { x: @a! }");
    assert_eq!(
        p(deref(binary(oqx::BinaryOp::Add, ident("a"), lit("b")))),
        r#"r { x: @(a + "b") }"#
    );
    assert_eq!(p(deref(lit(5.0))), "r { x: @(5) }");
    assert_eq!(p(deref(lit(Value::Null))), "r { x: @(null) }");
    for src in [
        "r { x: @(5) }",
        "r { x: @(null) }",
        "r { x: @(a!) }",
        r#"r { x: @(a + "b") }"#,
    ] {
        let q = parse_string(src).unwrap();
        assert_eq!(print(oqx::Node::Query(&q)).unwrap(), src);
    }
}

#[test]
fn order_by_keys_are_evaluated_for_every_row_before_any_comparison() {
    let rows = |xs: &[f64]| -> Object {
        roots(&[(
            "rows",
            Value::Array(xs.iter().map(|a| obj(&[("a", num(*a))])).collect()),
        )])
    };
    let unknown = |r: Result<Value>| -> bool {
        r.is_err_and(|e| e.stage == Stage::Eval && e.message.contains("unknown function"))
    };
    let q = "rows { select a values order by a, boom(a) }";
    assert!(unknown(execute(q, rows(&[2.0, 1.0, 3.0]))));
    assert!(unknown(execute(q, rows(&[1.0, 1.0]))));
    assert!(unknown(execute(
        "rows { select a values order by boom(a) }",
        rows(&[1.0])
    )));
    assert_eq!(
        execute("rows { select a values order by boom(a) }", rows(&[])).unwrap(),
        Value::Array(vec![])
    );
}
