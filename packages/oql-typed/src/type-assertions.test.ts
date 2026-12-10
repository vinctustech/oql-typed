/**
 * COMPILE-TIME TYPE ASSERTIONS.
 *
 * These tests verify that TypeScript infers the correct types for every
 * pattern identified in the shuttlecontrol-api audit. They have minimal
 * runtime (just a single dummy test) — the real verification happens during
 * `tsc --project tsconfig.typecheck.json` (run before the runtime tests).
 *
 * Negative assertions use `@ts-expect-error` — if the directive is "unused",
 * that means the bad code compiled and the type system has a gap.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { typedOQL } from './db.js'
import { query, projection } from './query.js'
import { queryBuilder } from './query-builder.js'
import { eq, ne, gt, gte, lt, lte, and, or, ilike, inList, isNull, isNotNull, between, exists, desc, asc, arrayContains } from './operators.js'
import { add, alias, aliasedRelation, currentTimestamp, fn, multiply, ref, outer, subquery, subtract, caseWhen } from './expressions.js'
import { makeInterval } from './functions.js'
import { defineSchema, entity, text, uuid } from './schema.js'
import type { Interval, IntervalObject, IntervalString } from './interval.js'
import type { FieldRef, Prettify } from './types.js'

import { schema, ID, type Role, type TripState } from './test-schema.js'

// These tests are evaluated at TYPE-CHECK time, not runtime.
// We still need a runtime `db` value because the assertion helper types
// use `typeof db.x` — TypeScript evaluates those lazily, but to be safe
// we give it a dummy OQLInstance that's never called.
const oql: import('./db.js').OQLInstance = {
  queryOne: () => Promise.resolve(undefined),
  queryMany: () => Promise.resolve([]),
  count: () => Promise.resolve(0),
  queryOneAST: () => Promise.resolve(undefined),
  queryManyAST: () => Promise.resolve([]),
  countAST: () => Promise.resolve(0),
  entity: () => ({
    insert: () => Promise.resolve({}) as any,
    update: () => Promise.resolve({}) as any,
    delete: () => Promise.resolve(),
    bulkDelete: () => Promise.resolve(),
    bulkUpdate: () => Promise.resolve(),
    updateWhere: () => Promise.resolve(0),
    updateWhereAST: () => Promise.resolve(0),
    link: () => Promise.resolve(),
    unlink: () => Promise.resolve(),
  }),
}
const db = typedOQL(oql, schema)

type AssertEqual<T, U> = [T] extends [U] ? ([U] extends [T] ? true : false) : false
type AssertTrue<T extends true> = T

// ═══════════════════════════════════════════════════════════════════
// FIELD REF INFERENCE
// ═══════════════════════════════════════════════════════════════════

describe('type: field ref inference', () => {
  it('placeholder (real assertions at type level)', () => assert.ok(true))

  // --- Direct scalar access ---
  type T1 = AssertTrue<AssertEqual<typeof db.user.id, FieldRef<string>>>
  type T2 = AssertTrue<AssertEqual<typeof db.user.firstName, FieldRef<string>>>
  type T3 = AssertTrue<AssertEqual<typeof db.user.enabled, FieldRef<boolean>>>
  type T4 = AssertTrue<AssertEqual<typeof db.user.role, FieldRef<Role>>>
  type T5 = AssertTrue<AssertEqual<typeof db.user.lastLoginAt, FieldRef<Date | null>>>

  // --- Dotted path: manyToOne through schema index ---
  type T6 = AssertTrue<AssertEqual<typeof db.user.account.id, FieldRef<string>>>
  type T7 = AssertTrue<AssertEqual<typeof db.user.account.name, FieldRef<string>>>
  type T8 = AssertTrue<AssertEqual<typeof db.user.account.enabled, FieldRef<boolean>>>

  // --- Multi-level dotted path ---
  type T9 = AssertTrue<AssertEqual<typeof db.trip.store.account.id, FieldRef<string>>>
  type T10 = AssertTrue<AssertEqual<typeof db.trip.store.account.name, FieldRef<string>>>

  // --- Self-referential manyToOne (trip.returnTripFor → trip) ---
  // returnTripFor is a nullable manyToOne: any field reached through it is
  // nullable regardless of the column's own nullability.
  type T11 = AssertTrue<AssertEqual<typeof db.trip.returnTripFor.id, FieldRef<string | null>>>
  type T12 = AssertTrue<
    AssertEqual<typeof db.trip.returnTripFor.state, FieldRef<TripState | null>>
  >
  // Chained through a nullable hop stays nullable even if subsequent hops are non-null
  type T11a = AssertTrue<
    AssertEqual<typeof db.trip.returnTripFor.store.id, FieldRef<string | null>>
  >

  // --- Enum type narrows to literal union ---
  type T13 = AssertTrue<AssertEqual<typeof db.trip.state, FieldRef<TripState>>>
})

// ═══════════════════════════════════════════════════════════════════
// NEGATIVE FIELD REF TESTS
// ═══════════════════════════════════════════════════════════════════

describe('type: field ref negatives', () => {
  it('placeholder', () => assert.ok(true))

  // @ts-expect-error — typo: firstName spelled wrong
  type N1 = typeof db.user.fistName

  // @ts-expect-error — oneToMany RelationRef has no scalar fields to dot into
  type N2 = typeof db.account.users.firstName

  // @ts-expect-error — manyToMany RelationRef has no scalar fields to dot into
  type N3 = typeof db.user.stores.name
})

// ═══════════════════════════════════════════════════════════════════
// PROJECTION RESULT TYPES
// ═══════════════════════════════════════════════════════════════════

describe('type: projection inference', () => {
  it('placeholder', () => assert.ok(true))

  // --- No selection — all scalars, no relations ---
  async function _all() {
    const r = await query(db, 'account').many()
    type _ = AssertTrue<
      AssertEqual<
        (typeof r)[number],
        { id: string; name: string; enabled: boolean; plan: string; createdAt: Date }
      >
    >
  }

  // --- Explicit scalar selection ---
  async function _scalars() {
    const r = await query(db, 'user').select('id', 'firstName', 'email').one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; firstName: string; email: string } | undefined>
    >
  }

  // --- Nullable scalar preserves null ---
  async function _nullable() {
    const r = await query(db, 'user').select('id', 'lastLoginAt').one()
    type _ = AssertTrue<AssertEqual<typeof r, { id: string; lastLoginAt: Date | null } | undefined>>
  }

  // --- Nested manyToOne: non-nullable relation ---
  async function _m2oReq() {
    const r = await query(db, 'user')
      .select('id', { account: ['id', 'name'] })
      .one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; account: { id: string; name: string } } | undefined>
    >
  }

  // --- Single-field shorthand: { account: 'name' } ≡ { account: ['name'] } ---
  async function _m2oShorthand() {
    const r = await query(db, 'user')
      .select('id', { account: 'name' })
      .one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; account: { name: string } } | undefined>
    >
  }

  // --- Single-field shorthand on nullable manyToOne preserves null ---
  async function _m2oShorthandNullable() {
    const r = await query(db, 'trip')
      .select('id', { vehicle: 'make' })
      .one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; vehicle: { make: string } | null } | undefined>
    >
  }

  // --- Single-field shorthand on oneToMany returns array ---
  async function _o2mShorthand() {
    const r = await query(db, 'store')
      .select('id', { trips: 'id' })
      .one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; trips: { id: string }[] } | undefined>
    >
  }

  // --- Nested manyToOne: nullable relation ---
  async function _m2oNull() {
    const r = await query(db, 'trip')
      .select('id', { vehicle: ['id', 'make'] })
      .one()
    type _ = AssertTrue<
      AssertEqual<
        typeof r,
        { id: string; vehicle: { id: string; make: string } | null } | undefined
      >
    >
  }

  // Narrowing a nullable manyToOne in a projection result preserves the
  // fields' non-nullable types (regression test for a false-alarm bug
  // report that was actually caused by an entity class with `id: string |
  // undefined` being mixed into the inferred type via an `as Entity` cast
  // on a caller side).
  async function _m2oNullNarrowing() {
    const r = await query(db, 'trip')
      .select('id', { vehicle: ['id', 'make'] })
      .one()
    if (r && r.vehicle) {
      const vehicleId: string = r.vehicle.id
      type _V = AssertTrue<AssertEqual<typeof vehicleId, string>>
    }
  }

  // --- Nested oneToMany: array ---
  async function _o2m() {
    const r = await query(db, 'store')
      .select('id', { trips: ['id', 'state'] })
      .one()
    type _ = AssertTrue<
      AssertEqual<
        typeof r,
        { id: string; trips: { id: string; state: TripState }[] } | undefined
      >
    >
  }

  // --- Nested manyToMany: array ---
  async function _m2m() {
    const r = await query(db, 'user')
      .select('id', { stores: ['id', 'name'] })
      .one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; stores: { id: string; name: string }[] } | undefined>
    >
  }

  // --- Deep nesting: trip → vehicle → driver (mixed nullables) ---
  async function _deep() {
    const r = await query(db, 'trip')
      .select('id', 'state', {
        vehicle: ['make', { driver: ['firstName', 'lastName'] }],
      })
      .one()
    type _ = AssertTrue<
      AssertEqual<
        typeof r,
        {
          id: string
          state: TripState
          vehicle: {
            make: string
            driver: { firstName: string; lastName: string } | null
          } | null
        } | undefined
      >
    >
  }

  // --- Filtered sub-collection ---
  async function _filtered() {
    const r = await query(db, 'store')
      .select('id', {
        trips: {
          fields: ['id', 'seats'],
          where: ne(db.trip.state, 'CANCELLED'),
          orderBy: [desc(db.trip.createdAt)],
        },
      })
      .one()
    type _ = AssertTrue<
      AssertEqual<
        typeof r,
        { id: string; trips: { id: string; seats: number }[] } | undefined
      >
    >
  }

  // --- Paginated sub-collection: limit/offset leave the result type as T[] ---
  async function _paginated() {
    const r = await query(db, 'store')
      .select('id', {
        trips: {
          fields: ['id', 'seats'],
          orderBy: [desc(db.trip.createdAt)],
          limit: 1,
          offset: 1,
        },
      })
      .one()
    type _ = AssertTrue<
      AssertEqual<
        typeof r,
        { id: string; trips: { id: string; seats: number }[] } | undefined
      >
    >
  }

  // --- Filtered sub-collection: fields shorthand (single string) ---
  async function _filteredShorthand() {
    const r = await query(db, 'store')
      .select('id', {
        trips: {
          fields: 'id',
          where: ne(db.trip.state, 'CANCELLED'),
        },
      })
      .one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; trips: { id: string }[] } | undefined>
    >
  }

  // --- Aliased projection: contributes typed key to result ---
  async function _alias() {
    const r = await query(db, 'trip')
      .select('id', alias('returnTripId', db.trip.returnTripFor.id))
      .one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; returnTripId: string | null } | undefined>
    >
  }

  // --- Aliased relation: plain scalar field-name strings are typed against the
  //     target entity, and the row shape is inferred with no explicit Shape ---
  async function _aliasedRelation() {
    const r = await query(db, 'vehicle')
      .select(
        'id',
        'make',
        aliasedRelation('passengers', db.vehicle.trips, {
          fields: ['id', 'state'],
          where: ne(db.trip.state, 'COMPLETED'),
        }),
      )
      .one()
    type _Row = NonNullable<typeof r>['passengers'][number]
    type _ = AssertTrue<AssertEqual<_Row['id'], string>>
    type __ = AssertTrue<AssertEqual<_Row['state'], TripState>>
    type _Id = NonNullable<typeof r>['id']
    type ___ = AssertTrue<AssertEqual<_Id, string>>
  }

  // --- Aliased relation: shape fully inferred from typed expression fields ---
  async function _aliasedRelationInferred() {
    const { sum } = await import('./functions.js')
    const r = await query(db, 'vehicle')
      .select(
        'id',
        aliasedRelation('passengers', db.vehicle.trips, {
          fields: [alias('total', sum(db.trip.seats))],
        }),
      )
      .one()
    // Field-access style: typed fields produce typed row shape
    type _Total = NonNullable<typeof r>['passengers'][number]['total']
    type _ = AssertTrue<AssertEqual<_Total, number | null>>
  }
})

// ═══════════════════════════════════════════════════════════════════
// NEGATIVE PROJECTION TESTS
// ═══════════════════════════════════════════════════════════════════

describe('type: projection negatives', () => {
  it('placeholder', () => assert.ok(true))

  async function _typo() {
    // @ts-expect-error — 'fistName' isn't a field
    await query(db, 'user').select('fistName').one()
  }

  async function _wrongRelation() {
    // @ts-expect-error — 'bogus' isn't a relation on user
    await query(db, 'user').select({ bogus: ['id'] }).one()
  }

  async function _resultOutOfScope() {
    const r = await query(db, 'user').select('id').one()
    // @ts-expect-error — firstName wasn't selected
    r?.firstName
  }

  async function _paginationWrongType() {
    await query(db, 'store')
      // @ts-expect-error — limit must be a number, not a string
      .select('id', { trips: { fields: ['id'], limit: '1' } })
      .one()
    await query(db, 'store')
      // @ts-expect-error — offset must be a number, not a string
      .select('id', { trips: { fields: ['id'], offset: '1' } })
      .one()
  }
})

// ═══════════════════════════════════════════════════════════════════
// FILTER OPERATORS
// ═══════════════════════════════════════════════════════════════════

describe('type: filter operators', () => {
  it('placeholder', () => assert.ok(true))

  // --- eq on scalar ---
  async function _eq() {
    await query(db, 'user').where(eq(db.user.enabled, true)).many()
  }

  // --- eq on manyToOne FK (auto-resolves to store.id) ---
  async function _eqFK() {
    await query(db, 'trip').where(eq(db.trip.store, ID.s1)).many()
  }

  // --- eq on dotted path (store.account.id = :accountId) ---
  async function _eqDotted() {
    await query(db, 'trip').where(eq(db.trip.store.account.id, ID.a1)).many()
  }

  // --- inList with parameter array ---
  async function _in() {
    await query(db, 'trip').where(inList(db.trip.state, ['CONFIRMED', 'REQUESTED'])).many()
  }

  // --- AND / OR / NOT combinations ---
  async function _compound() {
    await query(db, 'trip')
      .where(
        and(
          eq(db.trip.store, ID.s1),
          or(eq(db.trip.state, 'CONFIRMED'), eq(db.trip.state, 'REQUESTED')),
        ),
      )
      .many()
  }

  // --- EXISTS with inner filter ---
  async function _exists() {
    await query(db, 'user').where(exists(db.user.stores, eq(db.store.id, ID.s1))).many()
  }

  // --- IS NULL / IS NOT NULL on scalar ---
  async function _nulls() {
    await query(db, 'user').where(isNull(db.user.lastLoginAt)).many()
    await query(db, 'user').where(isNotNull(db.user.lastLoginAt)).many()
  }

  // --- & reference operator: &returnTripFor IS NULL ---
  async function _ref() {
    await query(db, 'trip').where(isNull(ref(db.trip.returnTripFor))).many()
    // ref infers the target entity's primary-key type (trip's uuid -> string)
    const r = ref(db.trip.returnTripFor)
    type _T = (typeof r)['_type']
    type _ = AssertTrue<AssertEqual<_T, string>>
  }

  // --- BETWEEN on timestamp ---
  async function _between() {
    await query(db, 'trip')
      .where(between(db.trip.createdAt, new Date('2024-01-01'), new Date('2024-12-31')))
      .many()
  }

  // --- ILIKE via function call: concat(first, ' ', last) ILIKE :search ---
  async function _concatIlike() {
    await query(db, 'customer')
      .where(
        ilike(fn<string>('concat', db.customer.firstName, ' ', db.customer.lastName), '%john%'),
      )
      .many()
  }

  // --- count(*) subquery: (trips {value: (count(*))}) = 0 ---
  async function _subquery() {
    const { count } = await import('./functions.js')
    await query(db, 'vehicle').where(eq(subquery(db.vehicle.trips, count('*')), 0)).many()
  }

  // --- caseWhen: result type inferred from then/else; nullable without ELSE ---
  async function _caseWhen() {
    const withElse = await query(db, 'trip')
      .select('id', alias('priority', caseWhen([{ when: eq(db.trip.state, 'COMPLETED'), then: 2 }], 0)))
      .one()
    type _P = NonNullable<typeof withElse>['priority']
    type _ = AssertTrue<AssertEqual<_P, number>>

    const noElse = await query(db, 'trip')
      .select('id', alias('flag', caseWhen([{ when: eq(db.trip.state, 'COMPLETED'), then: 1 }])))
      .one()
    type _F = NonNullable<typeof noElse>['flag']
    type __ = AssertTrue<AssertEqual<_F, number | null>>
  }

  // --- column references as comparison / CASE operands ---
  async function _columnOperands() {
    // column-to-column comparison type-checks (same element type)
    await query(db, 'vehicle').where(ne(db.vehicle.make, db.vehicle.model)).many()
    // CASE whose then/else are columns -> result type is the column's type
    const r = await query(db, 'vehicle')
      .select('id', alias('label', caseWhen([{ when: db.vehicle.active, then: db.vehicle.make }], db.vehicle.model)))
      .one()
    type _L = NonNullable<typeof r>['label']
    type _ = AssertTrue<AssertEqual<_L, string>>
  }

  // --- outer(): correlated reference; a m2o FK resolves to the outer PK type ---
  async function _outer() {
    await query(db, 'vehicle')
      .select('id')
      .where(exists(db.vehicle.trips, ne(db.trip.store, outer(db.vehicle.store))))
      .many()
    const o = outer(db.vehicle.store)
    type _T = (typeof o)['_type']
    type _ = AssertTrue<AssertEqual<_T, string>>
  }

  // --- outer(): multi-hop correlated reference type-checks and infers the leaf type ---
  async function _outerMultiHop() {
    await query(db, 'trip')
      .select('id')
      .where(exists(db.trip.steps, ne(db.tripStep.place, outer(db.trip.store.place))))
      .many()
    // a column leaf two hops out infers its own scalar type; store.place is a
    // nullable relation, so the chained id is `string | null`.
    const o = outer(db.trip.store.place.id)
    type _T = (typeof o)['_type']
    type _ = AssertTrue<AssertEqual<_T, string | null>>
  }

  // --- arrayContains: value must match the array column's element type ---
  async function _arrayContains() {
    await query(db, 'zone').where(arrayContains(db.zone.tags, 'vip')).many() // text[] <- string
    await query(db, 'zone').where(arrayContains(db.zone.sectors, 3)).many() // integer[] <- number
  }

  // --- projection(): a reusable field list spreads into select with full inference ---
  async function _projection() {
    const fields = projection(db.trip, 'id', 'state', { customer: ['firstName'] })

    const viaProjection = await query(db, 'trip').select(...fields).many()
    const inline = await query(db, 'trip').select('id', 'state', { customer: ['firstName'] }).many()
    // a spread projection() infers exactly like the equivalent inline select
    type _Eq = AssertTrue<AssertEqual<typeof viaProjection, typeof inline>>

    // the spread also composes with extra inline args appended after it
    const extended = await query(db, 'trip').select(...fields, 'seats').many()
    const inlineExtended = await query(db, 'trip')
      .select('id', 'state', { customer: ['firstName'] }, 'seats')
      .many()
    type _EqExt = AssertTrue<AssertEqual<typeof extended, typeof inlineExtended>>
  }
})

// ═══════════════════════════════════════════════════════════════════
// NEGATIVE FILTER TESTS
// ═══════════════════════════════════════════════════════════════════

describe('type: filter operator negatives', () => {
  it('placeholder', () => assert.ok(true))

  async function _wrongValueType() {
    // @ts-expect-error — enabled is boolean, not string
    eq(db.user.enabled, 'yes')
  }

  async function _wrongEnumValue() {
    // @ts-expect-error — 'SUPERADMIN' isn't in Role union
    eq(db.user.role, 'SUPERADMIN')
  }

  async function _ilikeOnNonString() {
    // @ts-expect-error — ilike requires FieldRef<string>, seats is number
    ilike(db.trip.seats, '%2%')
  }

  async function _arrayContainsWrongElement() {
    // @ts-expect-error — tags is text[], so the value must be a string, not a number
    arrayContains(db.zone.tags, 123)
    // @ts-expect-error — sectors is integer[], so the value must be a number, not a string
    arrayContains(db.zone.sectors, 'x')
  }
})

// ═══════════════════════════════════════════════════════════════════
// findBy — sugar for .where(eq(...))
// ═══════════════════════════════════════════════════════════════════

describe('type: findBy', () => {
  it('placeholder', () => assert.ok(true))

  // --- findBy on scalar ---
  async function _findByScalar() {
    await query(db, 'user').findBy(db.user.enabled, true).many()
  }

  // --- findBy on enum ---
  async function _findByEnum() {
    await query(db, 'trip').findBy(db.trip.state, 'CONFIRMED').many()
  }

  // --- findBy on manyToOne FK (auto-resolves to .id) ---
  async function _findByFK() {
    await query(db, 'trip').findBy(db.trip.store, ID.s1).many()
  }

  // --- findBy on dotted path ---
  async function _findByDotted() {
    await query(db, 'trip').findBy(db.trip.store.account.id, ID.a1).many()
  }

  // --- starter findBy + terminator ---
  async function _starterFindBy() {
    const r = await db.user.findBy(db.user.id, ID.u1).one()
    void r
  }

  // --- starter findBy after select(): result is narrow projection ---
  async function _starterFindByWithSelect() {
    const r = await db.user.select('id', 'firstName').findBy(db.user.id, ID.u1).one()
    // r is { id; firstName } | undefined — accessing firstName must compile
    void r?.firstName
  }

  // --- chained findBy returns the builder (chainable) ---
  async function _findByChainable() {
    await query(db, 'user').findBy(db.user.enabled, true).findBy(db.user.role, 'DRIVER').many()
  }

  // --- findBy on queryBuilder() (CondQueryBuilder) ---
  async function _condFindBy() {
    await queryBuilder(db, 'user').select('id').findBy(db.user.enabled, true).many()
  }
})

describe('type: findBy negatives', () => {
  it('placeholder', () => assert.ok(true))

  async function _wrongValueType() {
    // @ts-expect-error — enabled is boolean, not string
    query(db, 'user').findBy(db.user.enabled, 'yes')
  }

  async function _wrongEnumValue() {
    // @ts-expect-error — 'SUPERADMIN' isn't in Role union
    query(db, 'user').findBy(db.user.role, 'SUPERADMIN')
  }

  async function _wrongFKValueType() {
    // @ts-expect-error — FK accepts string|number, not boolean
    query(db, 'trip').findBy(db.trip.store, true)
  }
})

// ═══════════════════════════════════════════════════════════════════
// findIn — sugar for .where(inList(...))
// ═══════════════════════════════════════════════════════════════════

describe('type: findIn', () => {
  it('placeholder', () => assert.ok(true))

  async function _findInEnum() {
    await query(db, 'trip').findIn(db.trip.state, ['CONFIRMED', 'REQUESTED']).many()
  }

  async function _findInFK() {
    await query(db, 'trip').findIn(db.trip.store, [ID.s1]).many()
  }

  async function _findInChainable() {
    await query(db, 'trip').findBy(db.trip.store, ID.s1).findIn(db.trip.state, ['CONFIRMED']).many()
  }

  async function _starterFindIn() {
    const r = await db.user.select('id').findIn(db.user.id, [ID.u1, ID.u2]).many()
    void r
  }

  async function _condFindIn() {
    await queryBuilder(db, 'trip').select('id').findIn(db.trip.state, ['CONFIRMED']).many()
  }
})

describe('type: findIn negatives', () => {
  it('placeholder', () => assert.ok(true))

  async function _wrongValueType() {
    // @ts-expect-error — enabled is boolean, not string
    query(db, 'user').findIn(db.user.enabled, ['yes', 'no'])
  }

  async function _wrongEnumValue() {
    // @ts-expect-error — 'SUPERADMIN' isn't in Role union
    query(db, 'user').findIn(db.user.role, ['SUPERADMIN'])
  }

  async function _bareValueNotArray() {
    // @ts-expect-error — findIn requires an array
    query(db, 'trip').findIn(db.trip.state, 'CONFIRMED')
  }
})

// ═══════════════════════════════════════════════════════════════════
// findOneBy — single-row sugar for .findBy(...).one()
// ═══════════════════════════════════════════════════════════════════

describe('type: findOneBy', () => {
  it('placeholder', () => assert.ok(true))

  // --- starter findOneBy on scalar returns Promise<DefaultProjection | undefined> ---
  async function _starterFindOneByScalar() {
    const r = await db.user.findOneBy(db.user.enabled, true)
    void r?.firstName
    void r?.email
  }

  // --- starter findOneBy on enum ---
  async function _starterFindOneByEnum() {
    const r = await query(db, 'trip').findOneBy(db.trip.state, 'CONFIRMED')
    void r?.state
  }

  // --- findOneBy on manyToOne FK (auto-resolves to .id) ---
  async function _findOneByFK() {
    const r = await query(db, 'trip').findOneBy(db.trip.store, ID.s1)
    void r?.id
  }

  // --- findOneBy on dotted path ---
  async function _findOneByDotted() {
    const r = await query(db, 'trip').findOneBy(db.trip.store.account.id, ID.a1)
    void r?.id
  }

  // --- findOneBy after select() narrows the result shape ---
  async function _findOneByNarrowed() {
    const r = await db.user.select('id', 'firstName').findOneBy(db.user.id, ID.u1)
    void r?.firstName
  }
})

describe('type: findOneBy negatives', () => {
  it('placeholder', () => assert.ok(true))

  async function _wrongScalarValueType() {
    // @ts-expect-error — enabled is boolean, not string
    await query(db, 'user').findOneBy(db.user.enabled, 'yes')
  }

  async function _wrongEnumValue() {
    // @ts-expect-error — 'SUPERADMIN' is not a valid role
    await query(db, 'user').findOneBy(db.user.role, 'SUPERADMIN')
  }

  async function _wrongFKValueType() {
    // @ts-expect-error — FK takes the PK type (string), not boolean
    await query(db, 'trip').findOneBy(db.trip.store, true)
  }

  async function _narrowedShapeBlocksOtherFields() {
    const r = await db.user.select('id').findOneBy(db.user.id, ID.u1)
    // @ts-expect-error — firstName is not in the projected shape
    void r?.firstName
  }
})

// ═══════════════════════════════════════════════════════════════════
// findOneById — PK lookup sugar, auto-terminates
// ═══════════════════════════════════════════════════════════════════

describe('type: findOneById', () => {
  it('placeholder', () => assert.ok(true))

  // --- starter findOneById returns Promise<DefaultProjection | undefined> ---
  async function _starterFindOneById() {
    const r = await db.user.findOneById(ID.u1)
    // r is DefaultProjection<'user'> | undefined
    void r?.firstName
    void r?.email
  }

  // --- findOneById after select() narrows the result shape ---
  async function _findOneByIdNarrowed() {
    const r = await db.user.select('id', 'firstName').findOneById(ID.u1)
    void r?.firstName
  }

  // --- query() entry point form ---
  async function _queryFindOneById() {
    const r = await query(db, 'trip').findOneById(ID.t1)
    void r?.state
  }

  // --- findOneById accepts the PK type (string for uuid) ---
  async function _findOneByIdString() {
    await query(db, 'user').findOneById('any-string-uuid')
  }
})

describe('type: findOneById negatives', () => {
  it('placeholder', () => assert.ok(true))

  async function _wrongIdType() {
    // @ts-expect-error — id is string (uuid), not number
    await query(db, 'user').findOneById(42)
  }

  async function _wrongIdTypeViaStarter() {
    // @ts-expect-error — id is string (uuid), not boolean
    await db.user.findOneById(true)
  }

  async function _narrowedShapeBlocksOtherFields() {
    const r = await db.user.select('id').findOneById(ID.u1)
    // @ts-expect-error — firstName is not in the projected shape
    void r?.firstName
  }
})

// ═══════════════════════════════════════════════════════════════════
// ORDERING / PAGINATION
// ═══════════════════════════════════════════════════════════════════

describe('type: ordering / pagination', () => {
  it('placeholder', () => assert.ok(true))

  async function _asc() {
    await query(db, 'user').select('id', 'firstName').orderBy(asc(db.user.firstName)).many()
  }
  async function _descMulti() {
    await query(db, 'trip')
      .select('id')
      .orderBy(desc(db.trip.createdAt), asc(db.trip.seats))
      .many()
  }
  async function _pagination() {
    await query(db, 'user').select('id').limit(20).offset(40).many()
  }
})

// ═══════════════════════════════════════════════════════════════════
// MUTATIONS
// ═══════════════════════════════════════════════════════════════════

describe('type: mutations', () => {
  it('placeholder', () => assert.ok(true))

  async function _insertBasic() {
    const r = await db.account.insert({
      id: 'x',
      name: 'Foo',
      enabled: true,
      plan: 'pro',
      createdAt: new Date(),
    })
    type _ = AssertTrue<
      AssertEqual<
        typeof r,
        { id: string; name: string; enabled: boolean; plan: string; createdAt: Date }
      >
    >
  }

  async function _insertWithFK() {
    // manyToOne FK accepted as string (the target PK)
    await db.user.insert({
      id: 'x',
      firstName: 'A',
      lastName: 'B',
      email: 'a@b',
      role: 'ADMIN',
      enabled: true,
      account: 'some-account-id', // FK accepts string
    })
  }

  async function _update() {
    const r = await db.user.update('some-id', { firstName: 'Alicia' })
    // update returns partial, so all fields optional
    type _ = AssertTrue<AssertEqual<typeof r, Prettify<Partial<{
      id: string
      firstName: string
      lastName: string
      email: string
      role: Role
      enabled: boolean
      lastLoginAt: Date | null
    }>>>>
  }

  async function _delete() {
    const r = await db.user.delete('some-id')
    type _ = AssertTrue<AssertEqual<typeof r, void>>
  }

  async function _deleteAcceptsNumericPk() {
    // primary keys may be strings or numbers
    await db.account.delete(123)
  }

  async function _bulkDelete() {
    const r = await db.user.bulkDelete(['a', 'b', 'c'])
    type _ = AssertTrue<AssertEqual<typeof r, void>>
  }

  async function _updateWhere() {
    // updateWhere resolves to the number of rows updated; a manyToOne FK can be cleared
    const r = await db.trip.updateWhere(
      and(eq(db.trip.zone, 'some-zone-id'), inList(db.trip.state, ['REQUESTED', 'CONFIRMED'])),
      { zone: null },
    )
    type _ = AssertTrue<AssertEqual<typeof r, number>>
  }

  async function _updateWhereBareBoolean() {
    // a bare boolean field is a filter on its own, as in where()
    await db.user.updateWhere(db.user.enabled, { enabled: false })
  }
})

// ═══════════════════════════════════════════════════════════════════
// NEGATIVE MUTATION TESTS
// ═══════════════════════════════════════════════════════════════════

describe('type: mutation negatives', () => {
  it('placeholder', () => assert.ok(true))

  async function _insertMissingRequired() {
    // @ts-expect-error — missing required fields (name, enabled, plan, createdAt)
    await db.account.insert({ id: 'x' })
  }

  async function _insertWrongFieldType() {
    // @ts-expect-error — enabled should be boolean, not 'yes'
    await db.account.insert({ id: 'x', name: 'f', enabled: 'yes', plan: 'pro', createdAt: new Date() })
  }

  async function _updateBadField() {
    // @ts-expect-error — 'bogus' isn't a field
    await db.user.update('x', { bogus: 1 })
  }

  async function _updateWrongType() {
    // @ts-expect-error — firstName should be string
    await db.user.update('x', { firstName: 123 })
  }

  async function _updateWhereBadField() {
    // @ts-expect-error — 'bogus' isn't a field
    await db.user.updateWhere(eq(db.user.enabled, true), { bogus: 1 })
  }

  async function _updateWhereWrongType() {
    // @ts-expect-error — firstName should be string
    await db.user.updateWhere(eq(db.user.enabled, true), { firstName: 123 })
  }

  async function _updateWhereNonBooleanFilter() {
    // @ts-expect-error — a non-boolean field is not a filter
    await db.user.updateWhere(db.user.firstName, { enabled: false })
  }

  async function _deleteWrongIdType() {
    // @ts-expect-error — id must be a string or number, not an object
    await db.user.delete({ id: 'x' })
  }

  async function _bulkDeleteWrongIdType() {
    // @ts-expect-error — bulkDelete takes an array of primary keys, not a single id
    await db.user.bulkDelete('x')
  }
})

// ═══════════════════════════════════════════════════════════════════
// COLUMNS WITH DATABASE DEFAULTS
// ═══════════════════════════════════════════════════════════════════

const defaultOrderSchema = defineSchema({
  widget: entity('widgets', {
    id: uuid().primaryKey(),
    name: text(),
    defaultThenNullable: text().default().nullable(),
    nullableThenDefault: text().nullable().default(),
  }),
})
const defaultOrderDb = typedOQL(oql, defaultOrderSchema)

describe('type: columns with database defaults', () => {
  it('placeholder', () => assert.ok(true))

  async function _insertOmittingEveryDefault() {
    const r = await db.auditEntry.insert({ kind: 'created', store: ID.s1 })
    // Reads are untouched: the defaulted columns are still non-null.
    type _ = AssertTrue<
      AssertEqual<
        typeof r,
        {
          id: string
          kind: string
          detail: string
          revision: number
          recordedAt: Date
          note: string | null
        }
      >
    >
  }

  async function _insertSupplyingEveryDefault() {
    await db.auditEntry.insert({
      kind: 'created',
      detail: 'seats changed',
      revision: 2,
      recordedAt: new Date(),
      note: null,
      store: ID.s1,
    })
  }

  async function _insertStillNeedsColumnsWithoutDefaults() {
    // @ts-expect-error — kind has no default, so it remains required
    await db.auditEntry.insert({ store: ID.s1 })
  }

  async function _defaultDoesNotAdmitNull() {
    // @ts-expect-error — detail is NOT NULL; a default only makes it omittable
    await db.auditEntry.insert({ kind: 'created', detail: null, store: ID.s1 })
  }

  async function _updateIsUnchanged() {
    // update patches columns individually and has always accepted null
    await db.auditEntry.update('x', { detail: 'edited', revision: 3 })
  }

  // Field refs stay non-null for defaulted columns.
  type D1 = AssertTrue<AssertEqual<typeof db.auditEntry.detail, FieldRef<string>>>
  type D2 = AssertTrue<AssertEqual<typeof db.auditEntry.revision, FieldRef<number>>>
  type D3 = AssertTrue<AssertEqual<typeof db.auditEntry.recordedAt, FieldRef<Date>>>
  type D4 = AssertTrue<AssertEqual<typeof db.auditEntry.note, FieldRef<string | null>>>

  // Nullability wins over the default marker whichever order they are chained.
  type D5 = AssertTrue<
    AssertEqual<typeof defaultOrderDb.widget.defaultThenNullable, FieldRef<string | null>>
  >
  type D6 = AssertTrue<
    AssertEqual<typeof defaultOrderDb.widget.nullableThenDefault, FieldRef<string | null>>
  >

  async function _chainedBothWaysIsOptionalAndNullable() {
    await defaultOrderDb.widget.insert({ name: 'a' })
    await defaultOrderDb.widget.insert({
      name: 'a',
      defaultThenNullable: null,
      nullableThenDefault: null,
    })
  }
})

// ═══════════════════════════════════════════════════════════════════
// CONDITIONAL QUERYBUILDER
// ═══════════════════════════════════════════════════════════════════

describe('type: queryBuilder', () => {
  it('placeholder', () => assert.ok(true))

  async function _twoArg() {
    const role: Role | undefined = undefined
    const search = ''
    const r = await queryBuilder(db, 'user')
      .select('id', 'firstName', 'role')
      .where(eq(db.user.enabled, true))
      .cond(role, eq(db.user.role, role!))
      .cond(search, ilike(db.user.firstName, `%${search}%`))
      .orderBy(desc(db.user.lastLoginAt))
      .limit(20)
      .offset(0)
      .many()
    type _ = AssertTrue<
      AssertEqual<(typeof r)[number], { id: string; firstName: string; role: Role }>
    >
  }

  async function _oneArg() {
    const search = ''
    const r = await queryBuilder(db, 'user')
      .select('id', 'firstName')
      .cond(search)
      .select(ilike(db.user.firstName, `%${search}%`))
      .many()
    type _ = AssertTrue<AssertEqual<(typeof r)[number], { id: string; firstName: string }>>
  }
})

// ═══════════════════════════════════════════════════════════════════
// .select() — undefined args drop out of the result type (SC-1483)
// ═══════════════════════════════════════════════════════════════════

describe('type: undefined select args do not pollute result type', () => {
  it('placeholder', () => assert.ok(true))

  // QueryBuilder: undefined args produce the same result type as omitting them.
  async function _qbUndefined() {
    const withUndef = await query(db, 'user').select('id', undefined, 'email').one()
    const withoutUndef = await query(db, 'user').select('id', 'email').one()
    type _ = AssertTrue<AssertEqual<typeof withUndef, typeof withoutUndef>>
  }

  // CondQueryBuilder: same property.
  async function _cqbUndefined() {
    const withUndef = await queryBuilder(db, 'user').select('id', undefined, 'email').many()
    const withoutUndef = await queryBuilder(db, 'user').select('id', 'email').many()
    type _ = AssertTrue<AssertEqual<typeof withUndef, typeof withoutUndef>>
  }

  // Conditional `cond ? 'field' : undefined` — when the literal is a union with
  // undefined, the field appears in the inferred result (narrowed by Extract).
  async function _condUndefined() {
    const include = true as boolean
    const r = await query(db, 'user')
      .select('id', include ? ('firstName' as const) : undefined, 'email')
      .one()
    type _ = AssertTrue<
      AssertEqual<typeof r, { id: string; firstName: string; email: string } | undefined>
    >
  }
})

// ═══════════════════════════════════════════════════════════════════
// currentTimestamp() — comparing a timestamp column to the DB clock (SC-1501)
// ═══════════════════════════════════════════════════════════════════

describe('type: currentTimestamp() comparisons', () => {
  it('placeholder (real assertions at type level)', () => assert.ok(true))

  function _ok() {
    // Non-null timestamp column accepts the expression on the value side.
    eq(db.account.createdAt, currentTimestamp())
    gt(db.account.createdAt, currentTimestamp())
    gte(db.account.createdAt, currentTimestamp())
    lt(db.account.createdAt, currentTimestamp())
    lte(db.account.createdAt, currentTimestamp())
    ne(db.account.createdAt, currentTimestamp())

    // Nullable timestamp column also accepts it (Date assignable to Date | null).
    lte(db.user.lastLoginAt, currentTimestamp())
    gt(db.user.lastLoginAt, currentTimestamp())

    // The plain-literal overload still works alongside it.
    gte(db.account.createdAt, new Date())
  }

  function _bad() {
    // @ts-expect-error — currentTimestamp() is a Date expr, not valid for a string field
    eq(db.user.email, currentTimestamp())
    // @ts-expect-error — not valid for a number field
    gt(db.vehicle.seats, currentTimestamp())
    // @ts-expect-error — not valid for a boolean field
    eq(db.account.enabled, currentTimestamp())
  }
})

// ═══════════════════════════════════════════════════════════════════
// INTERVAL COLUMNS
// ═══════════════════════════════════════════════════════════════════

describe('type: interval columns', () => {
  it('placeholder (real assertions at type level)', () => assert.ok(true))

  type _Duration = AssertTrue<AssertEqual<typeof db.shift.duration, FieldRef<Interval>>>
  type _Grace = AssertTrue<AssertEqual<typeof db.shift.gracePeriod, FieldRef<Interval | null>>>

  function _columnIsAnIntervalOperand() {
    const finishesAt = add(db.shift.startsAt, db.shift.duration)
    type _Finishes = AssertTrue<AssertEqual<(typeof finishesAt)['_type'], Date>>
    const opensAt = subtract(db.shift.startsAt, db.shift.gracePeriod)
    type _Opens = AssertTrue<AssertEqual<(typeof opensAt)['_type'], Date>>
    const doubled = multiply(db.shift.duration, 2)
    type _Doubled = AssertTrue<AssertEqual<(typeof doubled)['_type'], Interval>>
    const total = add(db.shift.duration, makeInterval({ minutes: 15 }))
    type _Total = AssertTrue<AssertEqual<(typeof total)['_type'], Interval>>
  }

  function _comparedAgainstAnIntervalExpression() {
    gte(subtract(currentTimestamp(), db.shift.startsAt), db.shift.duration)
    gte(subtract(currentTimestamp(), db.shift.startsAt), db.shift.gracePeriod)
    lt(db.shift.duration, makeInterval({ hours: 8 }))
  }

  function _rejectsAPlainString() {
    // @ts-expect-error — a text column is not an interval operand
    add(db.shift.startsAt, db.shift.label)
    // @ts-expect-error — an interval column is not a string operand
    eq(db.shift.duration, '30 minutes')
    // @ts-expect-error — an interval column is not a number operand
    add(db.shift.duration, 1)
  }

  async function _insertTakesAnIntervalLiteral() {
    // Writes accept the PostgreSQL interval syntax the consumer writes; the
    // read type stays the parsed value.
    const r = await db.shift.insert({
      id: 'x',
      label: 'Morning',
      startsAt: new Date(),
      duration: '30 minutes',
      gracePeriod: null,
      store: 'some-store-id',
    })
    type _Duration = AssertTrue<AssertEqual<(typeof r)['duration'], Interval>>
    type _Grace = AssertTrue<AssertEqual<(typeof r)['gracePeriod'], Interval | null>>
    await db.shift.update('x', { duration: '2 hours', gracePeriod: '15 minutes' })
  }

  function _readNarrowsToEitherRuntimeForm() {
    // A top-level PostgreSQL read gives the parsed object, a sub-collection or
    // petradb read gives a string, so a consumer has to narrow.
    const describeInterval = (value: Interval): string =>
      typeof value === 'string' ? value : value.toISOString()
    type _Object = AssertTrue<AssertEqual<Extract<Interval, IntervalObject>, IntervalObject>>
    type _String = AssertTrue<AssertEqual<Extract<Interval, string>, IntervalString>>
    return describeInterval
  }
})

// ═══════════════════════════════════════════════════════════════════
// TRANSACTIONS
// ═══════════════════════════════════════════════════════════════════

describe('type: transactions', () => {
  it('placeholder (real assertions at type level)', () => assert.ok(true))

  async function _returnsBodyResult() {
    const r = await db.transaction(async () => 42)
    type _ = AssertTrue<AssertEqual<typeof r, number>>
  }

  async function _bodyGetsTheSameDB() {
    await db.transaction(async (tx) => {
      type _ = AssertTrue<AssertEqual<typeof tx, typeof db>>
      // entity handles, queries and mutations are all available on `tx`
      const rows = await query(tx, 'user').select('id', 'firstName').many()
      type _rows = AssertTrue<AssertEqual<typeof rows, { id: string; firstName: string }[]>>
      await tx.user.update('some-id', { firstName: 'Alicia' })
    })
  }

  async function _rejectsNonPromiseBody() {
    // @ts-expect-error — the body must return a promise
    await db.transaction(() => 42)
  }

  async function _rawIsTypedByItsCaller() {
    const rows = await db.raw<{ id: string }>('SELECT id FROM users WHERE id = $1', ['x'])
    type _ = AssertTrue<AssertEqual<typeof rows, { id: string }[]>>
  }

  async function _rawIsAvailableOnTheTransactionHandle() {
    await db.transaction(async (tx) => {
      await tx.raw('SELECT id FROM users WHERE id = $1 FOR UPDATE', ['x'])
    })
  }

  async function _typeErrorsInsideTheBodyStillSurface() {
    await db.transaction(async (tx) => {
      // @ts-expect-error — 'nope' is not a field of user
      await tx.user.update('some-id', { nope: true })
    })
  }
})

describe('type: OQLInstance data and parameter bags', () => {
  it('placeholder (real assertions at type level)', () => assert.ok(true))

  // `object` rather than `Record<string, unknown>`: an interface has no index
  // signature, so the narrower type would reject it.
  interface UserRow {
    firstName: string
    lastName: string
  }

  class UserPatch {
    constructor(readonly firstName: string) {}
  }

  async function _acceptsAnInterfaceAndAClassInstance() {
    const row: UserRow = { firstName: 'Alice', lastName: 'Adams' }
    await oql.entity('user').insert(row)
    await oql.entity('user').update(ID.u1, new UserPatch('Alicia'))
    await oql.entity('user').bulkUpdate([[ID.u1, new UserPatch('Alicia')]])
  }

  async function _acceptsAnInterfaceAsQueryParameters() {
    interface Params {
      id: string
    }
    const params: Params = { id: ID.u1 }
    await oql.queryOne('user { id } [id = :id]', params)
    await oql.queryMany('user { id } [id = :id]', params)
    await oql.count('user [id = :id]', params)
  }
})
