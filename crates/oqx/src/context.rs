//! The tier-2 seam: a [`DataContext`] binds OQX's query semantics to a concrete
//! data model. The engine never reaches into host data directly — it asks the
//! context to resolve named roots, read properties/relations, coerce a relation
//! result into rows (and say which objects are one row rather than a
//! collection), name a row's identity (`$key`: `follow` dedup, `distinct` over
//! unprojected rows, `is`), and optionally supply custom scalar
//! functions/methods.
//! The same query semantics then run over plain values, a lazy store-backed
//! graph, or a remote API without changing the engine.
//!
//! (Performant execution over a real store is the tier-3 seam — see
//! [`crate::planner`] — which pushes work into the store instead of driving it
//! row by row here.)

use crate::Result;
use std::fmt;
use std::rc::Rc;
use std::sync::Arc;

use crate::optimize::hash_index::RowIndex;
use crate::regex_dialect::RegexDialect;
use crate::semantics::{builtin_function, builtin_method_with, coerce_collection};
use crate::value::{Object, Value};

/// The RESOLVER behind the dereference operator `@` (SEMANTICS §26, since
/// 0.31): what a [`DataContext`] hands out from [`DataContext::resolver`] when
/// it knows what an address refers to.
///
/// [`Resolver::resolve`] is given ONE present, non-list value — an address a
/// query wrote (`@"/sales/x.md"`) or a reference held in data (`@customer`) —
/// and returns what it refers to: `Ok(value)`, `Ok(Value::Undefined)` when it
/// refers to nothing (`Null` is read as nothing too), or `Err` (an eval-stage
/// [`crate::OqxError`]) for a target the host considers ambiguous or malformed
/// — a MISSING target is `Ok(Value::Undefined)`, never an error. The engine
/// owns everything else: it evaluates the operand, never asks for an absent
/// value, and lifts a list pointwise (one call per present member, in order,
/// duplicates included; an inner list arrives here as one value). The
/// contract: a value that is already an object this context would resolve to
/// comes back unchanged (pass-through), and a context with no richer notion
/// returns any non-list object unchanged; the result may be any value, a
/// collection included (in row position it is coerced like any other value, so
/// a lazy handle is fine).
///
/// Any `Fn(&Value) -> Result<Value>` is a resolver.
pub trait Resolver {
    fn resolve(&self, value: &Value) -> Result<Value>;
}

impl<F: Fn(&Value) -> Result<Value>> Resolver for F {
    fn resolve(&self, value: &Value) -> Result<Value> {
        self(value)
    }
}

pub trait DataContext {
    /// Resolve a named root (the `from <name>` source / directive receiver).
    /// Unknown names are `Value::Undefined`.
    fn root(&self, name: &str) -> Value;

    /// The root scope's row — the host's root object: what `$it` is at the
    /// root scope and `^$it` from a top-level row (SEMANTICS §2, since 0.18),
    /// so `^$it.people` navigates it through [`DataContext::get`] and
    /// `entries(^$it)` enumerates it. Bare names at the root still resolve
    /// through [`DataContext::root`], so a host with lazy roots is unaffected.
    /// The default is `Value::Undefined` — the root has no row, `$it` there is
    /// absent (the pre-0.18 behavior); [`DefaultContext`] returns its roots
    /// record.
    fn root_object(&self) -> Value {
        Value::Undefined
    }

    /// Read a property/relation off a row: a bare identifier (`field`), a
    /// `.field` segment, or a `^field` outer reference all come through here,
    /// each against exactly the row of the scope it names. An absent property
    /// is `Ok(Value::Undefined)`; the engine never looks elsewhere for it.
    ///
    /// The error channel is the host's: an `Err` (an eval-stage
    /// [`crate::OqxError`], see [`crate::OqxError::eval`]) aborts the query and
    /// is returned from `run` exactly like a thrown error from the reference's
    /// `get` — a context can reject a reserved name or surface a failed store
    /// read at the point it happens instead of stashing it for after the run.
    /// A context that never fails wraps its value in `Ok`;
    /// [`DefaultContext::read`] is the plain-value read to delegate to.
    fn get(&self, row: &Value, key: &str) -> Result<Value>;

    /// Coerce a relation/source value into rows.
    fn to_rows(&self, value: &Value) -> Vec<Value>;

    /// Optional: whether an object this context handed out in row position is
    /// ONE row — a record, not a collection (SEMANTICS §3, since 0.20) — so a
    /// block over it yields one result rather than a one-element list
    /// (`doc { title }` is a record; `docs { title }` a list). Asked only for
    /// non-array objects; the default says every object is one row (a context
    /// whose collections are objects — lazy handles — answers `false` for them).
    fn is_single(&self, value: &Value) -> bool {
        let _ = value;
        true
    }

    /// Optional: a value this context handed out as a stand-in for a
    /// collection it has not read yet (a lazy table handle), resolved to what
    /// it stands for. The engine calls it on every value it is about to observe
    /// AS A VALUE — an operand of `==`/`in`/arithmetic, a function or method
    /// argument, a projected item, an `order by` or `distinct` key, a `where`
    /// scalar, a lift — and never on a value it reads in ROW POSITION (the
    /// query source, a block receiver, a body-level `from`, a `follow`
    /// destination), which goes to [`DataContext::to_rows`] and
    /// [`DataContext::index_for`] as the context handed it out, so a
    /// store-backed context can answer a probe on the handle without reading the
    /// table and still never lets the stand-in be seen by the language. The
    /// default is the identity (a context whose values are what they are).
    fn materialize(&self, value: Value) -> Value {
        value
    }

    /// The identity a row is known by — `$key` (SEMANTICS §16, since 0.20):
    /// what `follow` cycle detection, the per-step union, `follow distinct`,
    /// `distinct` over unprojected rows and `is` compare, and what reading
    /// `$key` on the row returns. A store-backed context answers its row id.
    /// A context NAMES a row by answering anything other than the row itself;
    /// the default answers the row, as a store does for a value that is not
    /// one of its rows (a record a query projected), and such a row is then
    /// known by its own `$key` member when it carries a present one — a `$key`
    /// a block assigns stays with the record, since 0.34 — and otherwise by
    /// its structural value. A context that names a row always wins over the
    /// member. (An entry's identity is its key either way, before the context
    /// is asked. The reference spells this `identityOf`; the Rust name is kept
    /// for source compatibility.)
    fn identity(&self, row: &Value) -> Value {
        row.clone()
    }

    /// Optional custom free function. `None` = not handled: the engine falls
    /// back to the builtin table, then errors if that has no such function.
    fn call_function(&self, name: &str, args: &[Value]) -> Option<Result<Value>> {
        let _ = (name, args);
        None
    }

    /// Optional custom method (`recv.name(args)`). `None` = not handled, as
    /// for [`DataContext::call_function`].
    fn call_method(&self, name: &str, recv: &Value, args: &[Value]) -> Option<Result<Value>> {
        let _ = (name, recv, args);
        None
    }

    /// The regex dialect `matches()` compiles against. [`RegexDialect::Oqx`]
    /// (the default) is the portable baseline the spec tests;
    /// [`RegexDialect::Native`] hands the pattern to the `regex` crate as is —
    /// implementation-defined, not portable. The engine dispatches `matches`
    /// through [`DataContext::call_method`], so this is read by the context's
    /// own `matches` ([`DefaultContext`] does, via
    /// [`crate::semantics::builtin_method_with`]); plain
    /// [`crate::semantics::builtin_method`] is always the baseline.
    fn regex_dialect(&self) -> RegexDialect {
        RegexDialect::Oqx
    }

    /// Optional: a pre-built equality index over `collection` (a value this
    /// context served as a root or relation) on the property path `path`
    /// (`["customer_id"]`, `["meta", "id"]`; an empty path keys by the row
    /// itself). The engine asks before building its own [`crate::optimize::HashIndex`]
    /// for a correlated equality in a nested block (`where id == ^customer_id`);
    /// `None` (the default) lets it build one. `lookup(value)` must return the
    /// ascending positions, into `to_rows(collection)` in order, of the rows
    /// whose value at `path` equals `value` under OQX equality (SEMANTICS §5).
    /// An index may also implement [`RowIndex::lookup_rows`]: the engine then
    /// probes it for a statically stable receiver BEFORE reading the
    /// collection, which is never materialized when the index answers.
    /// [`crate::adapters::indexed::IndexedContext`] implements the positional
    /// form. The `Rc` lets a context create indexes on demand.
    ///
    /// One path is not a property path: **`["$key"]`** asks for an index on
    /// the rows' IDENTITY — what `$key` reads on each row
    /// ([`DataContext::identity`]), never a property spelled `$key` (SEMANTICS
    /// §2: none is reachable by name). The key lookup `collection["name"]`
    /// (SEMANTICS §27, since 0.32) asks for it, and uses it only when the index
    /// implements [`RowIndex::lookup_rows`]: the first row it yields for the
    /// string is the answer and the collection is never read. A context that
    /// indexes by property path must return `None` for it unless it really
    /// indexes the identity; the lookup then scans.
    fn index_for(&self, collection: &Value, path: &[String]) -> Option<Rc<dyn RowIndex + '_>> {
        let _ = (collection, path);
        None
    }

    /// Optional: the [`Resolver`] the dereference operator `@` asks (SEMANTICS
    /// §26, since 0.31). `None` (the default) means this context OFFERS NO
    /// RESOLVER: every `@` is then an eval error, even over an absent operand,
    /// so a query that depends on resolution never reads strings as objects.
    /// `Some(resolver)` is asked once per present, non-list value; "resolved to
    /// nothing" is the resolver's `Ok(Value::Undefined)`, which is how the two
    /// are told apart, and a failure is its `Err`. A context that resolves
    /// addresses itself implements [`Resolver`] and returns `Some(self)`.
    fn resolver(&self) -> Option<&dyn Resolver> {
        None
    }
}

/// The function a [`DefaultContext`] resolves addresses with
/// ([`DefaultContext::with_resolver`]).
#[derive(Clone)]
struct ResolverFn(Arc<ResolveFn>);

type ResolveFn = dyn Fn(&Value) -> Result<Value> + Send + Sync;

impl fmt::Debug for ResolverFn {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ResolverFn(..)")
    }
}

/// The default context: plain [`Value`]s. Named roots come from an [`Object`]
/// map, which is also the root object (`^$it` from a top-level row);
/// properties are object keys (and array indices spelled as integers); it
/// names no identity of its own, so a row's `$key` is the record's own `$key`
/// member when it carries a present one — a query projected it (`$key: id`),
/// or the data spells it — and otherwise its structural value (SEMANTICS §16).
#[derive(Clone, Debug, Default)]
pub struct DefaultContext {
    roots: Object,
    regex_dialect: RegexDialect,
    /// The resolver behind `@`; `None` = this context offers none.
    resolver: Option<ResolverFn>,
}

impl DefaultContext {
    pub fn new(roots: Object) -> Self {
        Self {
            roots,
            regex_dialect: RegexDialect::Oqx,
            resolver: None,
        }
    }

    /// Install the resolver the dereference operator `@` asks (see
    /// [`DataContext::resolver`], [`Resolver`]): given one present value that is
    /// not a non-list object, return what it refers to, or
    /// `Ok(Value::Undefined)` for nothing. The context applies the pass-through
    /// rule itself — a [`Value::Object`] is returned unchanged without calling
    /// the function — so it sees addresses (strings, numbers, …) and inner
    /// lists only. Without this the context offers no resolver and `@` is an
    /// eval error.
    pub fn with_resolver(
        mut self,
        resolve: impl Fn(&Value) -> Result<Value> + Send + Sync + 'static,
    ) -> Self {
        self.resolver = Some(ResolverFn(Arc::new(resolve)));
        self
    }

    /// Opt `matches()` into a regex dialect (see [`DataContext::regex_dialect`]).
    pub fn with_regex_dialect(mut self, dialect: RegexDialect) -> Self {
        self.regex_dialect = dialect;
        self
    }

    pub fn roots(&self) -> &Object {
        &self.roots
    }

    /// The plain-value property read [`DataContext::get`] performs for
    /// [`DefaultContext`]: an object's own key, an array's element for an
    /// integer-spelled key (`"0"`, `"1"`, …), otherwise `Value::Undefined`
    /// (primitives have no properties). It cannot fail, so a custom context
    /// that only adds computed keys can fall back to it:
    ///
    /// ```
    /// use oqx::{DataContext, DefaultContext, Result, Value};
    ///
    /// struct Computed;
    /// impl DataContext for Computed {
    ///     fn root(&self, _name: &str) -> Value { Value::Undefined }
    ///     fn get(&self, row: &Value, key: &str) -> Result<Value> {
    ///         if key == "shout" {
    ///             return Ok(match DefaultContext::read(row, "name") {
    ///                 Value::Str(s) => Value::Str(s.to_uppercase()),
    ///                 _ => Value::Undefined,
    ///             });
    ///         }
    ///         Ok(DefaultContext::read(row, key))
    ///     }
    ///     fn to_rows(&self, v: &Value) -> Vec<Value> { DefaultContext::default().to_rows(v) }
    /// }
    /// ```
    pub fn read(row: &Value, key: &str) -> Value {
        match row {
            Value::Object(o) => o.get(key).cloned().unwrap_or(Value::Undefined),
            Value::Array(a) => match key.parse::<usize>() {
                Ok(i) if key == i.to_string() => a.get(i).cloned().unwrap_or(Value::Undefined),
                _ => Value::Undefined,
            },
            _ => Value::Undefined,
        }
    }
}

impl DataContext for DefaultContext {
    fn root(&self, name: &str) -> Value {
        self.roots.get(name).cloned().unwrap_or(Value::Undefined)
    }

    fn root_object(&self) -> Value {
        Value::Object(self.roots.clone())
    }

    fn get(&self, row: &Value, key: &str) -> Result<Value> {
        Ok(Self::read(row, key))
    }

    fn to_rows(&self, value: &Value) -> Vec<Value> {
        coerce_collection(value).into_owned()
    }

    fn call_function(&self, name: &str, args: &[Value]) -> Option<Result<Value>> {
        builtin_function(name, args)
    }

    fn call_method(&self, name: &str, recv: &Value, args: &[Value]) -> Option<Result<Value>> {
        builtin_method_with(self.regex_dialect, name, recv, args)
    }

    fn regex_dialect(&self) -> RegexDialect {
        self.regex_dialect
    }

    fn resolver(&self) -> Option<&dyn Resolver> {
        self.resolver.as_ref().map(|r| r as &dyn Resolver)
    }
}

// Pass-through (SEMANTICS §26 rule 6): an object that is not a list is already
// what an address would resolve to; everything else goes to the function.
impl Resolver for ResolverFn {
    fn resolve(&self, value: &Value) -> Result<Value> {
        match value {
            Value::Object(_) => Ok(value.clone()),
            other => (self.0)(other),
        }
    }
}
