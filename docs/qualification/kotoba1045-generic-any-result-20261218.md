# KOTOBA-1045: a self-recursive generic settles its :any result (2026-12-18)

A generic is a defn with an `:any`-shaped parameter. It is checked once per specialization. Each
specialization settles a declared `:any` collection result to the body's concrete type (amu#1951,
`ck-body-result`). A specialization that called itself met its own result while it was still the poly
code, so it was refused with E2126:

    (defn- grow [s [:set :any] n :i64] [:set :any]
      (if (= n 0) s (grow (conj s n) (- n 1))))

## Change (`21-check`)

A self call of a specialization takes a provisional result type, as R6M does for an inferred result
(`ck-r6m-provcall`):
- `ck-row-call` asks `ck-row-prov` when the specialization's result is still a poly code and the call
  is the specialization calling itself while its body is being checked.
- The provisional type is the concrete type of the specialization's first parameter that the generic
  declares with the same poly code as its result. For `grow` at `[:set :i64]` it is `[:set :i64]`.
- Every self call in the body must agree on it. It is kept in the check state (`ck-s-rprov`, a value
  above 1).
- `ck-body-result` then requires the body's type to be the provisional type, or bottom (every path
  recurses). Anything else is refused: E2104 where a branch disagrees inside the body, E2126 otherwise.
  So a provisional type that turned out wrong never reaches the lowering.

Each specialization is still checked on its own. `keep*` at `[:set :i64]` and at `[:set :string]` gives
two specializations, each with its own provisional type.

## Still refused or unchanged

- E2126 when no parameter has the result's shape. Example: a scalar `:any` result over a
  `[:vector :any]` parameter, as in `(defn- pick [v [:vector :any] i :i64] :any ...)` calling itself.
  Settling it would need the element type of a parameter, which this change does not infer.
- Mutual recursion between generics stays E2126.
- A self-recursive generic cannot be exported from a library. Its self call names a function of its
  own module, so it is refused with E6027 (amu#1959).
- An uncalled generic is still not checked, as for every template. Checking it at a fixed element type
  would refuse valid generics, for example ones that only work for strings or records. Checking it at
  a set of element types would add specializations, which means FN and SIR records against the static
  caps and dead code in the output. That choice is left open.

## Tests

`scripts/seed/amu-wave7-engineering.test.mts`, the KOTOBA-987 any-result case:
- `self_recursive` (was an E2126 negative) runs and gives 1.
- `self_recursive_grows` gives 3.
- `self_recursive_two_types` gives 4, from one generic at `[:set :i64]` and `[:set :string]`.
- New negatives:
  - `self_recursive_wrong_branch` (a `[:set :string]` branch in an `[:set :i64]` specialization) is
    refused.
  - `self_recursive_no_shape` stays E2126.

## Evidence

See the PR body.
