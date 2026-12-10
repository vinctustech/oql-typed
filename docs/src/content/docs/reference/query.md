---
title: Query API
description: Reference for query() and queryBuilder().
---

## `query(db, entityName)`

Returns a `QueryStarter<S, Name>`.

```typescript
query(db, 'user')
  .select(...)         // optional — fields and relations
  .where(filter)       // optional — single filter expression (overwrites)
  .findBy(col, v)      // optional — sugar for where(eq(col, v)); chains AND
  .findIn(col, vs)     // optional — sugar for where(inList(col, vs)); chains AND
  .orderBy(...)        // optional — sort
  .limit(n)            // optional
  .offset(n)           // optional
  .one()               // → T | undefined
  .many()              // → T[]
  .count()             // → number
  .findOneBy(col, v)   // → T | undefined  (terminal — auto-runs .one())
  .findOneById(id)     // → T | undefined  (terminal — auto-runs .one())
  .toOQL()             // → { queryStr, params } — no execution
```

### `.select(...args)`

Variadic. Scalars are strings, relations are objects. Returns a `QueryBuilder` whose result type is inferred from the arguments.

```typescript
.select('id', 'email')
.select('id', { author: ['id', 'firstName'] })
.select('id', {
  posts: ['id', 'title', { tags: ['name'] }],
})
.select('id', {
  posts: {
    fields: ['id', 'title'],
    where: ne(db.post.status, 'ARCHIVED'),
    orderBy: [desc(db.post.createdAt)],
    limit: 10,            // optional — paginate the sub-collection
    offset: 0,            // optional — emitted as |limit, offset| after orderBy
  },
})
```

The sub-collection long form accepts `fields` plus optional `where`, `orderBy`, `limit`, and `offset`. `limit`/`offset` paginate a to-many relation exactly like the top-level builder; the result type stays `T[]`.

If `.select()` is not called, the result includes all scalar fields (`InferDefaultProjection`).

### `.where(filter)`

Accepts either a `FilterExpr` or a bare `FieldRef<boolean>` (short for `eq(field, true)`). On `QueryBuilder`, repeated `.where()` calls **overwrite** the previous filter — use `.findBy()` / `.findIn()` to AND, or build a single `and(...)` expression.

### `.findBy(field, value)`

Sugar for `.where(eq(field, value))`. Chainable: repeated calls AND together. Same overloads as `eq` — accepts a scalar `FieldRef<T>` (typed value) or a `manyToOne` `RelationFieldRef` (FK lookup).

```typescript
db.user.findBy(db.user.email, 'a@b.com').one()
db.post.findBy(db.post.status, 'PUBLISHED').findBy(db.post.author, authorId).many()
```

### `.findIn(field, values)`

Sugar for `.where(inList(field, values))`. Chainable: repeated calls AND together.

```typescript
db.post.findIn(db.post.status, ['PUBLISHED', 'DRAFT']).many()
db.trip.findBy(db.trip.store, storeId).findIn(db.trip.state, ['CONFIRMED']).many()
```

### `.findOneBy(field, value)` — terminal

Sugar for `.where(eq(field, value)).one()`. **Terminates the chain** — returns `Promise<T | undefined>`. Same overloads as `.findBy()` (scalar `FieldRef<T>` or `manyToOne` `RelationFieldRef`).

```typescript
const u = await db.user.findOneBy(db.user.email, 'a@b.com')
const stub = await db.user.select('id', 'firstName').findOneBy(db.user.email, 'a@b.com')
```

Like all single-row terminals it throws if more than one row matches — pre-narrow with `.findBy()` if the column isn't unique.

### `.findOneById(id)` — terminal

Sugar for `.where(eq(<entity>.id, id)).one()`. **Terminates the chain** — returns `Promise<T | undefined>`. The PK column is auto-detected from the schema; the `id` argument is typed via `PKType<S, Name>`.

```typescript
const u = await db.user.findOneById(userId)
const stub = await db.user.select('id', 'firstName').findOneById(userId)
```

The terminal shortcuts (`.findOneBy()`, `.findOneById()`) are not available on `CondQueryBuilder` (use `findBy` + `.one()` if you need to combine with `.cond()`).

## `projection(handle, ...fields)`

Defines a reusable projection. Takes an entity handle (`db.user`) to bind the schema/entity, type-checks `fields` against it, and returns them as a precise tuple to spread into one or more `.select()` calls — with full result-type inference and **no `as const`**.

```typescript
import { projection } from '@vinctus/oql-typed'

const userFields = projection(db.user, 'id', 'firstName', { account: ['id'] })

query(db, 'user').select(...userFields)
query(db, 'user').select(...userFields, 'email') // extra args after the spread are checked too
```

At runtime it just returns `fields`; its only job is the `const` type parameter, which preserves the exact field-name literals that inference needs (a bare array would widen to `string[]` and lose them).

## `queryBuilder(db, entityName)`

Same as `query()`, plus conditional filtering:

### `.cond(value, filter)`

Applies `filter` only when `value` is truthy. Falsy values are skipped without contributing to the generated OQL or params.

```typescript
queryBuilder(db, 'user')
  .select('id', 'firstName')
  .where(eq(db.user.enabled, true))
  .cond(role, eq(db.user.role, role))
  .cond(search, ilike(db.user.firstName, `%${search}%`))
```

`queryBuilder` also supports `.findBy()` and `.findIn()` — both append to the filter list (no overwrite semantics). The terminal shortcuts (`.findOneBy()`, `.findOneById()`) are not available here.

## Mutations

Mutations are methods on every entity handle (`db.<entity>.…`).

### `db.<entity>.insert(input)`

Returns the full row. Required fields (non-nullable, no default) are enforced at the type level; the primary key is optional (OQL auto-generates if omitted).

### `db.<entity>.update(id, patch)`

Returns the primary key plus the patched fields. All patch fields are optional.

### `db.<entity>.delete(id)`

Removes a single row by primary key. Returns `Promise<void>`.

### `db.<entity>.bulkDelete(ids)`

Removes many rows by primary key. Returns `Promise<void>`.

### `db.<entity>.bulkUpdate(updates)`

Patches many rows from `[id, patch]` pairs. Every patch must set the same fields — only the values differ. Returns `Promise<void>`.

### `db.<entity>.updateWhere(filter, patch)`

Patches every row matching `filter` (anything `.where()` accepts) in one `UPDATE` whose `WHERE` is the filter. The filter may compare the entity's own columns and foreign keys or use `exists(...)`; a path through a `manyToOne` relation is rejected. Returns `Promise<number>`, the number of rows updated.

### `db.<entity>.link(id, relation, targetId)`

Adds one row to a `manyToMany` junction table. `relation` is restricted to the entity's `manyToMany` field names. Returns `Promise<void>`.

### `db.<entity>.unlink(id, relation, targetId)`

Removes one row from a `manyToMany` junction table. Returns `Promise<void>`.
