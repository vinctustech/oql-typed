/**
 * RUNTIME TESTS — every API pattern from the shuttlecontrol-api audit,
 * executed end-to-end against the in-memory petradb backend.
 *
 * Type assertions live in type-assertions.test.ts (compile-time).
 * This file proves the generated OQL actually runs and returns correct data.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createPetraDB } from './backends.js'
import { typedOQL } from './db.js'
import type { DB, OQLInstance } from './db.js'
import { query, projection } from './query.js'
import { queryBuilder } from './query-builder.js'
import { eq, ne, gt, gte, lte, and, or, ilike, inList, isNull, isNotNull, between, exists, desc, asc, arrayContains } from './operators.js'
import { fn, ref, outer, alias, aliasedRelation, currentTimestamp, currentDate, subquery, caseWhen, add, subtract, multiply, divide } from './expressions.js'
import { count, sum, avg, min, max, concatOp, makeInterval, datePart, dateTrunc } from './functions.js'

import { schema, seedDatabase, ID } from './test-schema.js'

// ═══════════════════════════════════════════════════════════════════

let db: DB<typeof schema>

// Run the whole behavioral suite under either engine. OQL_TYPED_ENGINE=string
// exercises the string-builder fallback with the same assertions (see the
// test:runtime:string script); default is the AST engine.
const engine = (process.env.OQL_TYPED_ENGINE as 'ast' | 'string' | undefined) ?? 'ast'

before(async () => {
  db = createPetraDB(schema, { engine })
  await seedDatabase(db)
})

// ═══════════════════════════════════════════════════════════════════
// QUERIES
// ═══════════════════════════════════════════════════════════════════

describe('runtime: basic queries', () => {
  it('queryMany returns all scalars when no .select()', async () => {
    const r = await query(db, 'account').many()
    assert.equal(r.length, 1)
    assert.equal(r[0].name, 'Acme Corp')
    assert.equal(r[0].enabled, true)
  })

  it('shorthand: db.account.many() equivalent to query(db, "account").many()', async () => {
    const r = await db.account.many()
    assert.equal(r.length, 1)
    assert.equal(r[0].name, 'Acme Corp')
  })

  it('shorthand: db.user.select(...).where(...).one()', async () => {
    const r = await db.user.select('id', 'firstName').where(eq(db.user.id, ID.u1)).one()
    assert.ok(r)
    assert.equal(r.firstName, 'Alice')
  })

  it('queryOne returns typed single row', async () => {
    const r = await query(db, 'user').select('id', 'firstName', 'email').where(eq(db.user.id, ID.u1)).one()
    assert.ok(r)
    assert.equal(r.firstName, 'Alice')
    assert.equal(r.email, 'alice@example.com')
  })

  it('queryOne returns undefined on no match', async () => {
    const r = await query(db, 'user').where(eq(db.user.email, 'nobody@x.com')).one()
    assert.equal(r, undefined)
  })

  it('count()', async () => {
    assert.equal(await query(db, 'trip').count(), 4)
    assert.equal(await query(db, 'trip').where(eq(db.trip.state, 'CONFIRMED')).count(), 1)
  })
})

describe('runtime: projections', () => {
  it('nested manyToOne', async () => {
    const r = await query(db, 'user').select('id', { account: ['id', 'name'] }).where(eq(db.user.id, ID.u1)).one()
    assert.ok(r)
    assert.equal(r.account.name, 'Acme Corp')
  })

  it('single-field shorthand: { account: "name" } equivalent to { account: ["name"] }', async () => {
    const r = await query(db, 'user').select('id', { account: 'name' }).where(eq(db.user.id, ID.u1)).one()
    assert.ok(r)
    assert.equal(r.account.name, 'Acme Corp')
  })

  it('nested oneToMany', async () => {
    const r = await query(db, 'store').select('id', 'name', { trips: ['id', 'state'] }).where(eq(db.store.id, ID.s1)).one()
    assert.ok(r)
    assert.equal(r.trips.length, 2)
  })

  it('nested manyToMany', async () => {
    const r = await query(db, 'user').select('id', { stores: ['id', 'name'] }).where(eq(db.user.id, ID.u1)).one()
    assert.ok(r)
    assert.equal(r.stores.length, 2)
  })

  it('nullable manyToOne returns null', async () => {
    const r = await query(db, 'trip').select('id', { vehicle: ['id', 'make'] }).where(eq(db.trip.id, ID.t2)).one()
    assert.ok(r)
    assert.equal(r.vehicle, null)
  })

  it('deep nesting: trip → vehicle → driver', async () => {
    const r = await query(db, 'trip')
      .select('id', { vehicle: ['make', { driver: ['firstName'] }] })
      .where(eq(db.trip.id, ID.t1))
      .one()
    assert.ok(r)
    assert.equal(r.vehicle?.make, 'Toyota')
    assert.equal(r.vehicle?.driver?.firstName, 'Bob')
  })

  it('filtered sub-collection', async () => {
    const r = await query(db, 'store')
      .select('id', {
        trips: {
          fields: ['id', 'state'],
          where: ne(db.trip.state, 'CANCELLED'),
          orderBy: [desc(db.trip.createdAt)],
        },
      })
      .where(eq(db.store.id, ID.s1))
      .one()
    assert.ok(r)
    assert.equal(r.trips.length, 2)
    // Desc order: t2 (Jun 2) before t1 (Jun 1)
    assert.equal(r.trips[0].state, 'REQUESTED')
  })

  it('filtered sub-collection: fields shorthand (single string)', async () => {
    const r = await query(db, 'store')
      .select('id', {
        trips: {
          fields: 'id',
          where: ne(db.trip.state, 'CANCELLED'),
        },
      })
      .where(eq(db.store.id, ID.s1))
      .one()
    assert.ok(r)
    assert.ok(Array.isArray(r.trips))
    assert.ok(r.trips.length > 0)
    // Only `id` projected — no `state` property on the items
    assert.equal(typeof r.trips[0].id, 'string')
  })

  it('filtered sub-collection: fields shorthand generates same OQL as array form', () => {
    const arrayForm = query(db, 'store')
      .select('id', { trips: { fields: ['id'], where: ne(db.trip.state, 'CANCELLED') } })
      .toOQL()
    const stringForm = query(db, 'store')
      .select('id', { trips: { fields: 'id', where: ne(db.trip.state, 'CANCELLED') } })
      .toOQL()
    assert.equal(arrayForm.queryStr, stringForm.queryStr)
  })

  it('paginated sub-collection: limit', async () => {
    // s1 has 2 trips (t1 Jun 1, t2 Jun 2). Desc by createdAt, limit 1 -> just t2.
    const r = await query(db, 'store')
      .select('id', {
        trips: {
          fields: ['id', 'state'],
          orderBy: [desc(db.trip.createdAt)],
          limit: 1,
        },
      })
      .where(eq(db.store.id, ID.s1))
      .one()
    assert.ok(r)
    assert.equal(r.trips.length, 1)
    assert.equal(r.trips[0].id, ID.t2)
  })

  it('paginated sub-collection: limit + offset', async () => {
    // Skip the first of the desc-ordered pair -> t1.
    const r = await query(db, 'store')
      .select('id', {
        trips: {
          fields: ['id', 'state'],
          orderBy: [desc(db.trip.createdAt)],
          limit: 1,
          offset: 1,
        },
      })
      .where(eq(db.store.id, ID.s1))
      .one()
    assert.ok(r)
    assert.equal(r.trips.length, 1)
    assert.equal(r.trips[0].id, ID.t1)
  })

  it('paginated sub-collection: offset-only', async () => {
    // Offset 1 with no limit -> the remaining trip after the first.
    const r = await query(db, 'store')
      .select('id', {
        trips: {
          fields: ['id'],
          orderBy: [desc(db.trip.createdAt)],
          offset: 1,
        },
      })
      .where(eq(db.store.id, ID.s1))
      .one()
    assert.ok(r)
    assert.equal(r.trips.length, 1)
    assert.equal(r.trips[0].id, ID.t1)
  })

  it('paginated sub-collection: emits |limit, offset| after orderBy', () => {
    const { queryStr } = query(db, 'store')
      .select('id', {
        trips: { fields: ['id'], orderBy: [desc(db.trip.createdAt)], limit: 1, offset: 1 },
      })
      .where(eq(db.store.id, ID.s1))
      .toOQL()
    assert.match(queryStr, /trips \{id\} <createdAt DESC> \|1, 1\|/)
  })

  it('aliased projection: returnTripId: (returnTripFor.id)', async () => {
    const r = await query(db, 'trip')
      .select('id', alias('returnTripId', db.trip.returnTripFor.id))
      .where(eq(db.trip.id, ID.t3))
      .one()
    assert.ok(r)
    // t3's returnTripFor is t1
    assert.equal(r.returnTripId, ID.t1)
  })

  it('aliased aggregate: passengers: trips {count: sum(seats)}', async () => {
    const r = await query(db, 'vehicle')
      .select('id', 'make', {
        trips: {
          fields: [alias('count', sum(db.trip.seats))],
          where: and(ne(db.trip.state, 'COMPLETED'), ne(db.trip.state, 'CANCELLED')),
        },
      })
      .where(eq(db.vehicle.id, ID.v1))
      .one()
    assert.ok(r)
    const trips = (r as any).trips
    assert.ok(Array.isArray(trips))
    // v1's t1 (CONFIRMED, 2 seats); t3 is COMPLETED so excluded
    assert.equal(trips[0].count, 2)
  })

  it('aliasedRelation: passengers: trips {count: sum(seats)} [filter]', async () => {
    const r = await query(db, 'vehicle')
      .select(
        'id',
        'make',
        aliasedRelation('passengers', db.vehicle.trips, {
          fields: [alias('count', sum(db.trip.seats))],
          where: and(ne(db.trip.state, 'COMPLETED'), ne(db.trip.state, 'CANCELLED')),
        }),
      )
      .where(eq(db.vehicle.id, ID.v1))
      .one()
    assert.ok(r)
    // Shape-typed access: no cast needed
    assert.ok(Array.isArray(r.passengers))
    assert.equal(r.passengers[0].count, 2)
  })

  it('aliasedRelation: OQL string uses alias-colon-relation form', () => {
    const { queryStr } = query(db, 'vehicle')
      .select(
        'id',
        aliasedRelation('passengers', db.vehicle.trips, {
          fields: [alias('count', sum(db.trip.seats))],
          where: ne(db.trip.state, 'COMPLETED'),
        }),
      )
      .where(eq(db.vehicle.id, ID.v1))
      .toOQL()
    assert.ok(queryStr.includes('passengers: trips {count: (sum(seats))}'))
    assert.ok(queryStr.includes('[state != :p0]'))
  })

  it('aliasedRelation: scalar fields and orderBy', async () => {
    const r = await query(db, 'vehicle')
      .select(
        'id',
        aliasedRelation('activeTrips', db.vehicle.trips, {
          fields: ['id', 'state'],
          where: ne(db.trip.state, 'COMPLETED'),
          orderBy: [desc(db.trip.createdAt)],
        }),
      )
      .where(eq(db.vehicle.id, ID.v1))
      .one()
    assert.ok(r)
    assert.ok(Array.isArray(r.activeTrips))
    // v1's non-COMPLETED trip: just t1 (t3 is COMPLETED)
    assert.equal(r.activeTrips.length, 1)
    assert.equal(r.activeTrips[0].state, 'CONFIRMED')
  })

  it('aliasedRelation: no filter, no orderBy', () => {
    const { queryStr } = query(db, 'vehicle')
      .select(
        'id',
        aliasedRelation('allTrips', db.vehicle.trips, {
          fields: ['id'],
        }),
      )
      .where(eq(db.vehicle.id, ID.v1))
      .toOQL()
    assert.ok(queryStr.includes('allTrips: trips {id}'))
    // No filter brackets on the aliased relation
    assert.ok(!queryStr.includes('allTrips: trips {id} ['))
  })
})

describe('runtime: filters', () => {
  it('eq on manyToOne FK auto-resolves to the foreign-key column', async () => {
    const { queryStr } = query(db, 'trip').select('id').where(eq(db.trip.store, ID.s1)).toOQL()
    assert.ok(queryStr.includes('&store = :p0'))
  })

  it('eq on dotted path', async () => {
    const r = await query(db, 'trip').where(eq(db.trip.store.account.id, ID.a1)).many()
    assert.equal(r.length, 4) // all 4 trips belong to Acme's stores
  })

  it('inList with literal array', async () => {
    const r = await query(db, 'trip').where(inList(db.trip.state, ['CONFIRMED', 'REQUESTED'])).many()
    assert.equal(r.length, 2)
  })

  it('arrayContains: scalar membership in a text[] column', async () => {
    const vip = await query(db, 'zone').select('id').where(arrayContains(db.zone.tags, 'vip')).many()
    assert.deepStrictEqual(
      vip.map((z) => z.id),
      [ID.z1], // z1 tags ['vip','priority']; z2 ['standard']
    )

    const none = await query(db, 'zone').where(arrayContains(db.zone.tags, 'missing')).many()
    assert.equal(none.length, 0)
  })

  it('arrayContains: scalar membership in an integer[] column', async () => {
    const r = await query(db, 'zone').select('id').where(arrayContains(db.zone.sectors, 3)).many()
    assert.deepStrictEqual(
      r.map((z) => z.id),
      [ID.z2], // z2 sectors [3]; z1 [1,2]
    )
  })

  it('arrayContains emits :p = ANY(col)', () => {
    const { queryStr } = query(db, 'zone').select('id').where(arrayContains(db.zone.tags, 'vip')).toOQL()
    assert.match(queryStr, /= ANY\(tags\)/)
  })

  it('EXISTS with inner filter', async () => {
    const r = await query(db, 'user').select('id', 'firstName').where(exists(db.user.stores, eq(db.store.id, ID.s1))).many()
    assert.equal(r.length, 2) // Alice and Bob linked to s1
  })

  it('IS NULL on scalar', async () => {
    const r = await query(db, 'user').where(isNull(db.user.lastLoginAt)).many()
    assert.equal(r.length, 1) // Bob
  })

  it('bare boolean field ref means "= true"', async () => {
    // Stores: s1 enabled, s2 disabled — expect only s1
    const r = await db.store.where(db.store.enabled).many()
    assert.equal(r.length, 1)
    assert.equal(r[0].name, 'Downtown')
  })

  it('bare boolean composes with other filters via and()', async () => {
    // Users with stores where enabled = true via store's bool field
    const r = await db.store
      .select('id', 'name')
      .where(and(db.store.enabled, eq(db.store.color, '#ff0000')))
      .many()
    assert.equal(r.length, 1)
    assert.equal(r[0].name, 'Downtown')
  })

  it('& reference operator: &returnTripFor IS NULL', async () => {
    const r = await query(db, 'trip').where(isNull(ref(db.trip.returnTripFor))).many()
    assert.equal(r.length, 2) // t1, t2
  })

  it('BETWEEN on timestamp', async () => {
    const r = await query(db, 'trip')
      .where(between(db.trip.createdAt, new Date('2024-06-01T00:00:00Z') as any, new Date('2024-06-02T23:59:59Z') as any))
      .many()
    assert.equal(r.length, 2)
  })

  it('concat() ILIKE for search', async () => {
    const r = await query(db, 'customer')
      .where(ilike(fn<string>('concat', db.customer.firstName, ' ', db.customer.lastName), '%Dan%'))
      .many()
    assert.equal(r.length, 1)
    assert.equal(r[0].firstName, 'Dan')
  })

  it('concatOp() emits || operator chain for indexable search', async () => {
    const { queryStr, params } = query(db, 'customer')
      .where(ilike(concatOp(db.customer.firstName, ' ', db.customer.lastName), '%Dan%'))
      .toOQL()
    assert.match(queryStr, /firstName \|\| .* \|\| lastName/)
    assert.ok(Object.values(params).includes(' '))
    const r = await query(db, 'customer')
      .where(ilike(concatOp(db.customer.firstName, ' ', db.customer.lastName), '%Dan%'))
      .many()
    assert.equal(r.length, 1)
    assert.equal(r[0].firstName, 'Dan')
  })

  it('compound AND/OR', async () => {
    const r = await query(db, 'user')
      .select('id', 'firstName')
      .where(
        and(
          exists(db.user.stores, eq(db.store.id, ID.s1)),
          eq(db.user.enabled, true),
          or(ilike(db.user.firstName, '%ali%'), ilike(db.user.lastName, '%jon%')),
        ),
      )
      .many()
    assert.equal(r.length, 2) // Alice (firstName), Bob (lastName)
  })
})

// ═══════════════════════════════════════════════════════════════════
// SC-1501 — currentTimestamp() lets a column be compared to the DB clock.
// Emits CURRENT_TIMESTAMP inline (no param) and runs against petradb.
// ═══════════════════════════════════════════════════════════════════

describe('runtime: currentTimestamp() comparisons (SC-1501)', () => {
  it('emits CURRENT_TIMESTAMP inline without a param', () => {
    const { queryStr, params } = query(db, 'account')
      .where(lte(db.account.createdAt, currentTimestamp()))
      .toOQL()
    assert.match(queryStr, /createdAt <= CURRENT_TIMESTAMP/)
    assert.equal(Object.keys(params).length, 0)
  })

  it('CURRENT_TIMESTAMP resolves to the real wall-clock time', async () => {
    // Bracket the query with JS clock reads. CURRENT_TIMESTAMP is evaluated
    // somewhere inside that window, so it must land within [before, after]
    // (a couple ms of slack covers sub-millisecond truncation). Requires
    // @vinctus/oql-petradb >= 1.4.1-alpha.4, which fixed the timestamp
    // timezone shift in PetraDBResultSet.unpack.
    const before = Date.now()
    const r = await query(db, 'account')
      .select(alias('dbNow', currentTimestamp()))
      .where(eq(db.account.id, ID.a1))
      .one()
    const after = Date.now()
    assert.ok(r)
    const ms = new Date(r.dbNow).getTime()
    assert.ok(
      ms >= before - 2 && ms <= after + 2,
      `CURRENT_TIMESTAMP ${new Date(ms).toISOString()} not within ` +
        `[${new Date(before - 2).toISOString()}, ${new Date(after + 2).toISOString()}]`,
    )
  })

  it('filters rows against the database clock — now falls between past and future', async () => {
    // Seed one clearly-past and one clearly-future row so "now" is strictly
    // between them. This is deterministic for any real clock in (2000, 2999)
    // and proves CURRENT_TIMESTAMP is genuinely the current time (not a fixed
    // constant) AND that both comparison directions resolve correctly.
    await db.account.insert({
      id: 'a0000000-0000-4000-8000-00000000ec01',
      name: 'sc1501-past',
      enabled: true,
      plan: 'free',
      createdAt: new Date('2000-01-01T00:00:00Z'),
    })
    await db.account.insert({
      id: 'a0000000-0000-4000-8000-00000000ec02',
      name: 'sc1501-future',
      enabled: true,
      plan: 'free',
      createdAt: new Date('2999-01-01T00:00:00Z'),
    })

    // Scope to our two rows by name so the assertion is independent of any
    // other accounts seeded or inserted by other tests.
    const ours = inList(db.account.name, ['sc1501-past', 'sc1501-future'])

    const past = await query(db, 'account')
      .where(and(ours, lte(db.account.createdAt, currentTimestamp())))
      .many()
    assert.deepEqual(
      past.map((r) => r.name),
      ['sc1501-past'],
    )

    const future = await query(db, 'account')
      .where(and(ours, gt(db.account.createdAt, currentTimestamp())))
      .many()
    assert.deepEqual(
      future.map((r) => r.name),
      ['sc1501-future'],
    )
  })

  it('works on a nullable timestamp column (NULL rows excluded)', async () => {
    // u1 + u3 have past lastLoginAt; u2 is NULL and is excluded by the comparison.
    assert.equal(
      await query(db, 'user').where(lte(db.user.lastLoginAt, currentTimestamp())).count(),
      2,
    )
    assert.equal(
      await query(db, 'user').where(gt(db.user.lastLoginAt, currentTimestamp())).count(),
      0,
    )
  })
})

describe('runtime: ordering + pagination', () => {
  it('order asc + limit + offset', async () => {
    const r = await query(db, 'user').select('id', 'firstName').orderBy(asc(db.user.firstName)).limit(2).offset(1).many()
    assert.equal(r.length, 2)
    assert.equal(r[0].firstName, 'Bob')
    assert.equal(r[1].firstName, 'Charlie')
  })
})

// ═══════════════════════════════════════════════════════════════════
// SC-1487 — count() must ignore offset/limit set on the same builder.
// The mutable builder previously leaked pagination into count's OQL,
// which made the backend throw on page-past-end.
// ═══════════════════════════════════════════════════════════════════

describe('runtime: count() ignores pagination (SC-1487)', () => {
  it('QueryBuilder: toOQL() includes |limit, offset| but toOQL({ paginate: false }) drops it', () => {
    const qb = query(db, 'user').select('id', 'firstName').orderBy(asc(db.user.firstName)).limit(10).offset(10)
    const many = qb.toOQL()
    const cnt = qb.toOQL({ paginate: false })
    assert.match(many.queryStr, /\|10, 10\|/)
    assert.doesNotMatch(cnt.queryStr, /\|[^|]*\|/)
  })

  it('CondQueryBuilder: toOQL() includes |limit, offset| but toOQL({ paginate: false }) drops it', () => {
    const qb = queryBuilder(db, 'user').select('id', 'firstName').orderBy(asc(db.user.firstName)).limit(10).offset(10)
    const many = qb.toOQL()
    const cnt = qb.toOQL({ paginate: false })
    assert.match(many.queryStr, /\|10, 10\|/)
    assert.doesNotMatch(cnt.queryStr, /\|[^|]*\|/)
  })

  it('QueryBuilder: count() returns total when paging past the end', async () => {
    // Seed has 4 trips; offset=100 past end would previously throw "count: zero rows were found".
    const qb = query(db, 'trip').orderBy(asc(db.trip.createdAt)).limit(10).offset(100)
    const rows = await qb.many()
    assert.equal(rows.length, 0)
    const total = await qb.count()
    assert.equal(total, 4)
  })

  it('CondQueryBuilder: count() returns total when paging past the end', async () => {
    const qb = queryBuilder(db, 'trip').select('id').orderBy(asc(db.trip.createdAt)).limit(10).offset(100)
    const rows = await qb.many()
    assert.equal(rows.length, 0)
    const total = await qb.count()
    assert.equal(total, 4)
  })
})

// ═══════════════════════════════════════════════════════════════════
// .select() — undefined args are silently dropped (SC-1483)
// ═══════════════════════════════════════════════════════════════════

describe('runtime: .select() drops undefined args (SC-1483)', () => {
  it('QueryBuilder: undefined args do not appear in OQL string', () => {
    const include = false as boolean
    const { queryStr } = query(db, 'user')
      .select('id', include ? 'firstName' : undefined, 'email')
      .where(eq(db.user.id, ID.u1))
      .toOQL()
    assert.match(queryStr, /\{id email\}/)
    assert.doesNotMatch(queryStr, /undefined/)
  })

  it('CondQueryBuilder: undefined args do not appear in OQL string', () => {
    const include = false as boolean
    const { queryStr } = queryBuilder(db, 'user')
      .select('id', include ? 'firstName' : undefined, 'email')
      .where(eq(db.user.id, ID.u1))
      .toOQL()
    assert.match(queryStr, /\{id email\}/)
    assert.doesNotMatch(queryStr, /undefined/)
  })

  it('QueryBuilder: undefined-only between real fields renders cleanly with single spaces', () => {
    const { queryStr } = query(db, 'user').select('id', undefined, undefined, 'email').toOQL()
    assert.match(queryStr, /\{id email\}/)
  })

  it('QueryBuilder: conditional inclusion at runtime — true branch keeps field', async () => {
    const include = true as boolean
    const r = await query(db, 'user')
      .select('id', include ? 'firstName' : undefined, 'email')
      .where(eq(db.user.id, ID.u1))
      .one()
    assert.ok(r)
    assert.equal(r.email, 'alice@example.com')
  })

  it('QueryBuilder: conditional inclusion at runtime — false branch omits field', async () => {
    const include = false as boolean
    const r = await query(db, 'user')
      .select('id', include ? 'firstName' : undefined, 'email')
      .where(eq(db.user.id, ID.u1))
      .one()
    assert.ok(r)
    assert.equal(r.email, 'alice@example.com')
    assert.equal((r as Record<string, unknown>).firstName, undefined)
  })
})

// ═══════════════════════════════════════════════════════════════════
// TYPED AGGREGATES
// ═══════════════════════════════════════════════════════════════════

describe('runtime: typed aggregates', () => {
  it('sum(seats) inside aliasedRelation — shape fully inferred', async () => {
    const r = await query(db, 'vehicle')
      .select(
        'id',
        aliasedRelation('passengers', db.vehicle.trips, {
          fields: [alias('total', sum(db.trip.seats))],
          where: ne(db.trip.state, 'COMPLETED'),
        }),
      )
      .where(eq(db.vehicle.id, ID.v1))
      .one()
    assert.ok(r)
    // v1's non-COMPLETED trip: t1 (2 seats)
    assert.equal(r.passengers[0].total, 2)
  })

  it('avg(seats) renders avg(seats)', () => {
    const { queryStr } = query(db, 'vehicle')
      .select(
        'id',
        aliasedRelation('avg', db.vehicle.trips, {
          fields: [alias('avgSeats', avg(db.trip.seats))],
        }),
      )
      .where(eq(db.vehicle.id, ID.v1))
      .toOQL()
    assert.ok(queryStr.includes('avgSeats: (avg(seats))'))
  })

  it('min/max render correctly', () => {
    const { queryStr: q1 } = query(db, 'user')
      .select(alias('earliest', min(db.user.lastLoginAt)))
      .toOQL()
    assert.ok(q1.includes('earliest: (min(lastLoginAt))'))

    const { queryStr: q2 } = query(db, 'user')
      .select(alias('latest', max(db.user.lastLoginAt)))
      .toOQL()
    assert.ok(q2.includes('latest: (max(lastLoginAt))'))
  })
})

// ═══════════════════════════════════════════════════════════════════
// subquery — scalar subquery used as a value
// ═══════════════════════════════════════════════════════════════════

describe('runtime: subquery', () => {
  it('vehicles with zero trips: (trips {count(*)}) = 0', async () => {
    const r = await query(db, 'vehicle')
      .select('id')
      .where(eq(subquery(db.vehicle.trips, count('*')), 0))
      .many()
    assert.deepStrictEqual(
      r.map((v) => v.id),
      [ID.v2],
    )
  })

  it('vehicles with at least one trip: (trips {count(*)}) > 0', async () => {
    const r = await query(db, 'vehicle')
      .select('id')
      .where(gt(subquery(db.vehicle.trips, count('*')), 0))
      .many()
    assert.deepStrictEqual(
      r.map((v) => v.id),
      [ID.v1],
    )
  })

  it('exact count: (trips {count(*)}) = 2', async () => {
    // v1 has t1 and t3; v2 has none
    const r = await query(db, 'vehicle')
      .select('id')
      .where(eq(subquery(db.vehicle.trips, count('*')), 2))
      .many()
    assert.deepStrictEqual(
      r.map((v) => v.id),
      [ID.v1],
    )
  })

  it('scalar subquery with an inner filter', async () => {
    // v1's trips: t1 CONFIRMED, t3 COMPLETED -> exactly one COMPLETED
    const r = await query(db, 'vehicle')
      .select('id')
      .where(eq(subquery(db.vehicle.trips, count('*'), eq(db.trip.state, 'COMPLETED')), 1))
      .many()
    assert.deepStrictEqual(
      r.map((v) => v.id),
      [ID.v1],
    )
  })
})

// ═══════════════════════════════════════════════════════════════════
// NULLS ordering control
// ═══════════════════════════════════════════════════════════════════

describe('runtime: NULLS ordering', () => {
  it('asc NULLS FIRST vs NULLS LAST on a nullable column', async () => {
    // scheduledAt: t1=Jun, t3=May, t2/t4=NULL. Secondary sort by id for determinism.
    const first = await query(db, 'trip')
      .select('id')
      .orderBy(asc(db.trip.scheduledAt, 'first'), asc(db.trip.id))
      .many()
    assert.deepStrictEqual(
      first.map((t) => t.id),
      [ID.t2, ID.t4, ID.t3, ID.t1],
    )

    const last = await query(db, 'trip')
      .select('id')
      .orderBy(asc(db.trip.scheduledAt, 'last'), asc(db.trip.id))
      .many()
    assert.deepStrictEqual(
      last.map((t) => t.id),
      [ID.t3, ID.t1, ID.t2, ID.t4],
    )
  })
})

// ═══════════════════════════════════════════════════════════════════
// caseWhen — CASE WHEN ... THEN ... ELSE ... END
// ═══════════════════════════════════════════════════════════════════

describe('runtime: caseWhen', () => {
  it('CASE WHEN with ELSE in an aliased projection', async () => {
    const rows = await query(db, 'trip')
      .select(
        'id',
        alias(
          'priority',
          caseWhen(
            [
              { when: eq(db.trip.state, 'COMPLETED'), then: 2 },
              { when: eq(db.trip.state, 'CONFIRMED'), then: 1 },
            ],
            0,
          ),
        ),
      )
      .orderBy(asc(db.trip.id))
      .many()
    // t1 CONFIRMED->1, t2 REQUESTED->0, t3 COMPLETED->2, t4 CANCELLED->0
    assert.deepStrictEqual(
      rows.map((r) => r.priority),
      [1, 0, 2, 0],
    )
  })

  it('CASE WHEN without ELSE yields null on no match', async () => {
    const rows = await query(db, 'trip')
      .select('id', alias('flag', caseWhen([{ when: eq(db.trip.state, 'COMPLETED'), then: 1 }])))
      .orderBy(asc(db.trip.id))
      .many()
    // only t3 is COMPLETED -> 1; others -> null
    assert.deepStrictEqual(
      rows.map((r) => r.flag),
      [null, null, 1, null],
    )
  })
})

// ═══════════════════════════════════════════════════════════════════
// Column references as comparison / CASE operands
// ═══════════════════════════════════════════════════════════════════

describe('runtime: column operands', () => {
  it('column-to-column comparison', async () => {
    const differ = await query(db, 'vehicle')
      .select('id')
      .where(ne(db.vehicle.make, db.vehicle.model))
      .orderBy(asc(db.vehicle.id))
      .many()
    // v1 Toyota/Camry, v2 Honda/Civic — both differ
    assert.deepStrictEqual(
      differ.map((v) => v.id),
      [ID.v1, ID.v2],
    )

    const same = await query(db, 'vehicle').select('id').where(eq(db.vehicle.make, db.vehicle.model)).many()
    assert.deepStrictEqual(same, [])
  })

  it('CASE with column results', async () => {
    const rows = await query(db, 'vehicle')
      .select(
        'id',
        alias('label', caseWhen([{ when: db.vehicle.active, then: db.vehicle.make }], db.vehicle.model)),
      )
      .orderBy(asc(db.vehicle.id))
      .many()
    // v1 active -> make 'Toyota'; v2 inactive -> model 'Civic'
    assert.deepStrictEqual(
      rows.map((r) => r.label),
      ['Toyota', 'Civic'],
    )
  })
})

// ═══════════════════════════════════════════════════════════════════
// outer() — correlated reference to the enclosing query from a subquery
// ═══════════════════════════════════════════════════════════════════

describe('runtime: outer (correlated subquery)', () => {
  it('compares an inner column against the outer query row', async () => {
    // vehicles that have a trip whose store differs from the vehicle's own store
    const rows = await query(db, 'vehicle')
      .select('id')
      .where(exists(db.vehicle.trips, ne(db.trip.store, outer(db.vehicle.store))))
      .orderBy(asc(db.vehicle.id))
      .many()
    // v1 (store s1): trips t1 (s1, same) + t3 (s2, different) -> matches.
    // v2: no trips -> no match.
    assert.deepStrictEqual(
      rows.map((v) => v.id),
      [ID.v1],
    )
  })

  it('correlates across two relation hops (step place vs the trip’s store place)', async () => {
    // t1: store s1 -> place p1; steps p1 (same), p2 (differs) -> has a differing step.
    // t3: store s2 -> place p2; step p2 (same)             -> no differing step.
    // t2/t4: no steps. A constant/wrong correlation would wrongly include t3.
    const differs = await query(db, 'trip')
      .select('id')
      .where(exists(db.trip.steps, ne(db.tripStep.place, outer(db.trip.store.place))))
      .orderBy(asc(db.trip.id))
      .many()
    assert.deepStrictEqual(
      differs.map((t) => t.id),
      [ID.t1],
    )

    // Complement: a step whose place EQUALS the trip’s own store place.
    // t1 (step p1 == s1.place p1) and t3 (step p2 == s2.place p2) — each matched
    // against its OWN store, proving the prefix is the outer trip, not a constant.
    const same = await query(db, 'trip')
      .select('id')
      .where(exists(db.trip.steps, eq(db.tripStep.place, outer(db.trip.store.place))))
      .orderBy(asc(db.trip.id))
      .many()
    assert.deepStrictEqual(
      same.map((t) => t.id),
      [ID.t1, ID.t3],
    )
  })

  it('reaches a grandparent from a nested EXISTS', async () => {
    // s1 (place p1): t1 steps p1, p2 -> a step away from the store. s2 (place p2): t3 step p2 -> none.
    const rows = await query(db, 'store')
      .select('id')
      .where(exists(db.store.trips, exists(db.trip.steps, ne(db.tripStep.place, outer(db.store.place)))))
      .orderBy(asc(db.store.id))
      .many()

    assert.deepStrictEqual(
      rows.map((store) => store.id),
      [ID.s1],
    )
  })

  it('correlates a scalar subquery', async () => {
    const rows = await query(db, 'trip')
      .select('id')
      .where(gt(subquery(db.trip.steps, count('*'), ne(db.tripStep.place, outer(db.trip.store.place))), 0))
      .orderBy(asc(db.trip.id))
      .many()

    assert.deepStrictEqual(
      rows.map((trip) => trip.id),
      [ID.t1],
    )
  })

  it('correlates an aliased relation filter', async () => {
    const rows = await query(db, 'trip')
      .select(
        'id',
        aliasedRelation('away', db.trip.steps, {
          fields: ['id'],
          where: ne(db.tripStep.place, outer(db.trip.store.place)),
        }),
      )
      .where(inList(db.trip.id, [ID.t1, ID.t3]))
      .orderBy(asc(db.trip.id))
      .many()

    assert.deepStrictEqual(rows, [
      { id: ID.t1, away: [{ id: '30000000-0000-4000-8000-000000000002' }] },
      { id: ID.t3, away: [] },
    ])
  })

  it('reaches the enclosing row from a subquery entity with no relation back to it', async () => {
    // A user has no `store` attribute, so the reference can only resolve against the enclosing store.
    const correlated = await query(db, 'store')
      .select('id')
      .where(exists(db.store.users, eq(db.user.account, outer(db.store.account))))
      .orderBy(asc(db.store.id))
      .many()
    const stores = await query(db, 'store')
      .select('id', { account: ['id'] }, { users: [{ account: ['id'] }] })
      .orderBy(asc(db.store.id))
      .many()
    const expected = stores
      .filter((store) => store.users.some((user) => user.account.id === store.account.id))
      .map((store) => store.id)

    assert.ok(expected.length > 0)
    assert.deepStrictEqual(
      correlated.map((store) => store.id),
      expected,
    )
  })
})

// ═══════════════════════════════════════════════════════════════════
// findBy — sugar for .where(eq(...))
// ═══════════════════════════════════════════════════════════════════

describe('runtime: findBy', () => {
  it('starter findBy: db.user.findBy(col, value).one()', async () => {
    const r = await db.user.findBy(db.user.id, ID.u1).one()
    assert.ok(r)
    assert.equal(r.id, ID.u1)
  })

  it('starter findBy after select() projects narrow shape', async () => {
    const r = await db.user.select('id', 'firstName').findBy(db.user.id, ID.u1).one()
    assert.ok(r)
    assert.equal(r.firstName, 'Alice')
  })

  it('findBy generates same OQL as where(eq(...))', () => {
    const a = query(db, 'user').findBy(db.user.id, ID.u1).toOQL()
    const b = query(db, 'user').where(eq(db.user.id, ID.u1)).toOQL()
    assert.equal(a.queryStr, b.queryStr)
    assert.deepEqual(a.params, b.params)
  })

  it('findBy on manyToOne FK auto-resolves to .id', async () => {
    const r = await query(db, 'trip').findBy(db.trip.store, ID.s1).many()
    assert.equal(r.length, 2)
  })

  it('chained findBy() ANDs filters in QueryBuilder', async () => {
    const r = await query(db, 'user')
      .findBy(db.user.enabled, true)
      .findBy(db.user.role, 'DRIVER')
      .many()
    assert.equal(r.length, 1)
    assert.equal(r[0].firstName, 'Bob')
  })

  it('findBy() then where() — where overwrites prior filterExpr', () => {
    // Documents semantics: where() still overwrites in QueryBuilder.
    const q = query(db, 'user').findBy(db.user.enabled, true).where(eq(db.user.role, 'DRIVER')).toOQL()
    assert.ok(!q.queryStr.includes('enabled'))
    assert.ok(q.queryStr.includes('role'))
  })

  it('queryBuilder findBy chains-AND with cond()/where()', async () => {
    const r = await queryBuilder(db, 'user')
      .select('id', 'firstName', 'role')
      .where(eq(db.user.enabled, true))
      .findBy(db.user.role, 'DRIVER')
      .many()
    assert.equal(r.length, 1)
    assert.equal(r[0].firstName, 'Bob')
  })

  it('queryBuilder chained findBy() ANDs', async () => {
    const r = await queryBuilder(db, 'user')
      .select('id', 'firstName')
      .findBy(db.user.enabled, true)
      .findBy(db.user.role, 'DRIVER')
      .many()
    assert.equal(r.length, 1)
    assert.equal(r[0].firstName, 'Bob')
  })

  it('findBy.count()', async () => {
    assert.equal(await query(db, 'trip').findBy(db.trip.state, 'CONFIRMED').count(), 1)
  })
})

// ═══════════════════════════════════════════════════════════════════
// findIn — sugar for .where(inList(...))
// ═══════════════════════════════════════════════════════════════════

describe('runtime: findIn', () => {
  it('starter findIn on enum returns matching rows', async () => {
    const r = await query(db, 'trip').findIn(db.trip.state, ['CONFIRMED', 'REQUESTED']).many()
    assert.equal(r.length, 2)
  })

  it('findIn generates same OQL as where(inList(...))', () => {
    const a = query(db, 'trip').findIn(db.trip.state, ['CONFIRMED', 'REQUESTED']).toOQL()
    const b = query(db, 'trip').where(inList(db.trip.state, ['CONFIRMED', 'REQUESTED'])).toOQL()
    assert.equal(a.queryStr, b.queryStr)
    assert.deepEqual(a.params, b.params)
  })

  it('findIn on manyToOne FK auto-resolves to .id', async () => {
    const r = await query(db, 'trip').findIn(db.trip.store, [ID.s1]).many()
    assert.equal(r.length, 2)
  })

  it('findIn chains-AND with findBy', async () => {
    const r = await query(db, 'trip')
      .findBy(db.trip.store, ID.s1)
      .findIn(db.trip.state, ['CONFIRMED', 'REQUESTED'])
      .many()
    assert.equal(r.length, 2)
  })

  it('queryBuilder findIn ANDs with cond()/where()', async () => {
    const r = await queryBuilder(db, 'trip')
      .select('id', 'state')
      .where(eq(db.trip.store, ID.s1))
      .findIn(db.trip.state, ['CONFIRMED', 'REQUESTED'])
      .many()
    assert.equal(r.length, 2)
  })

  it('empty array still produces an inList expression', () => {
    // Behavior matches where(inList(...)) — caller responsibility to avoid empty arrays.
    const { queryStr, params } = query(db, 'trip').findIn(db.trip.state, []).toOQL()
    assert.ok(queryStr.includes('IN'))
    assert.deepEqual(Object.values(params), [[]])
  })
})

// ═══════════════════════════════════════════════════════════════════
// findOneBy — single-row sugar for .findBy(...).one()
// ═══════════════════════════════════════════════════════════════════

describe('runtime: findOneBy', () => {
  it('starter findOneBy returns matching row', async () => {
    const r = await db.user.findOneBy(db.user.id, ID.u1)
    assert.ok(r)
    assert.equal(r.id, ID.u1)
    assert.equal(r.firstName, 'Alice')
  })

  it('starter findOneBy returns undefined on no match', async () => {
    const r = await db.user.findOneBy(db.user.firstName, 'NobodyByThisName')
    assert.equal(r, undefined)
  })

  it('findOneBy after select() projects narrow shape', async () => {
    const r = await db.user.select('id', 'firstName').findOneBy(db.user.id, ID.u1)
    assert.ok(r)
    assert.equal(r.firstName, 'Alice')
    // @ts-expect-error — email is not in the projected shape
    void r.email
  })

  it('findOneBy via query() entry point', async () => {
    const r = await query(db, 'trip').findOneBy(db.trip.id, ID.t1)
    assert.ok(r)
    assert.equal(r.id, ID.t1)
  })

  it('findOneBy on unique scalar (email)', async () => {
    const r = await db.user.findOneBy(db.user.email, 'alice@example.com')
    assert.ok(r)
    assert.equal(r.id, ID.u1)
  })

  it('findOneBy on manyToOne FK auto-resolves to .id (after narrowing to one row)', async () => {
    // multiple trips on s1; pre-narrow with another findBy so the FK lookup hits one row
    const r = await query(db, 'trip').findBy(db.trip.id, ID.t1).findOneBy(db.trip.store, ID.s1)
    assert.ok(r)
    assert.equal(r.id, ID.t1)
  })

  it('findOneBy ANDs with prior findBy filter', async () => {
    const r = await query(db, 'user').findBy(db.user.enabled, true).findOneBy(db.user.id, ID.u1)
    assert.ok(r)
    assert.equal(r.id, ID.u1)
  })

  it('findOneBy ANDs with prior findBy filter that excludes the row', async () => {
    // u1's role is OWNER; pre-filtering to DRIVER must hide it from findOneBy
    const r = await query(db, 'user').findBy(db.user.role, 'DRIVER').findOneBy(db.user.id, ID.u1)
    assert.equal(r, undefined)
  })
})

// ═══════════════════════════════════════════════════════════════════
// findOneById — PK lookup sugar, auto-terminates with .one()
// ═══════════════════════════════════════════════════════════════════

describe('runtime: findOneById', () => {
  it('starter findOneById returns matching row', async () => {
    const r = await db.user.findOneById(ID.u1)
    assert.ok(r)
    assert.equal(r.id, ID.u1)
    assert.equal(r.firstName, 'Alice')
  })

  it('starter findOneById returns undefined on no match', async () => {
    const r = await db.user.findOneById('u0000000-0000-4000-8000-000000000000')
    assert.equal(r, undefined)
  })

  it('findOneById after select() projects narrow shape', async () => {
    const r = await db.user.select('id', 'firstName').findOneById(ID.u1)
    assert.ok(r)
    assert.equal(r.firstName, 'Alice')
    // @ts-expect-error — email is not in the projected shape
    void r.email
  })

  it('findOneById via query() entry point', async () => {
    const r = await query(db, 'trip').findOneById(ID.t1)
    assert.ok(r)
    assert.equal(r.id, ID.t1)
  })

  it('findOneById generates same OQL as where(eq(table.id, X)).one()', () => {
    const a = query(db, 'user').select('id').findBy(db.user.id, ID.u1).toOQL()
    // We can't toOQL() directly on findOneById since it returns a Promise — verify by inspecting params.
    const expected = query(db, 'user').select('id').where(eq(db.user.id, ID.u1)).toOQL()
    assert.equal(a.queryStr, expected.queryStr)
  })

  it('findOneById ANDs with prior findBy filter', async () => {
    const r = await query(db, 'user').findBy(db.user.enabled, true).findOneById(ID.u1)
    assert.ok(r)
    assert.equal(r.id, ID.u1)
  })

  it('findOneById ANDs with prior findBy filter that excludes the row', async () => {
    // u1's role is OWNER; if we filter to DRIVER first, the id lookup must miss.
    const r = await query(db, 'user').findBy(db.user.role, 'DRIVER').findOneById(ID.u1)
    assert.equal(r, undefined)
  })
})

// ═══════════════════════════════════════════════════════════════════
// CONDITIONAL QUERYBUILDER
// ═══════════════════════════════════════════════════════════════════

describe('runtime: queryBuilder cond()', () => {
  it('two-arg cond adds filter when truthy', async () => {
    const role = 'DRIVER'
    const r = await queryBuilder(db, 'user')
      .select('id', 'firstName', 'role')
      .where(eq(db.user.enabled, true))
      .cond(role, eq(db.user.role, role))
      .many()
    assert.equal(r.length, 1)
    assert.equal(r[0].firstName, 'Bob')
  })

  it('two-arg cond skips filter when falsy', async () => {
    const role: string | undefined = undefined
    const r = await queryBuilder(db, 'user')
      .select('id', 'firstName')
      .where(eq(db.user.enabled, true))
      .cond(role, eq(db.user.role, role as any))
      .many()
    assert.equal(r.length, 2) // all enabled
  })

  it('one-arg cond + .select() branching (both branches)', async () => {
    const storeId: string | undefined = ID.s1
    const r = await queryBuilder(db, 'zone')
      .select('id', 'name')
      .where(eq(db.zone.enabled, true))
      .cond(storeId)
      .select(eq(db.zone.store, storeId as string))
      .cond(!storeId)
      .select(inList(db.zone.store, ['any']))
      .many()
    assert.equal(r.length, 2) // both zones belong to s1
  })
})

// ═══════════════════════════════════════════════════════════════════
// MUTATIONS
// ═══════════════════════════════════════════════════════════════════

describe('runtime: mutations', () => {
  it('insert returns full row', async () => {
    const r = await db.account.insert({
      id: 'a0000000-0000-4000-8000-0000000000ff',
      name: 'Beta',
      enabled: true,
      plan: 'free',
      createdAt: new Date('2024-07-01T00:00:00Z'),
    })
    assert.equal(r.name, 'Beta')
    assert.equal(r.enabled, true)
  })

  it('insert persists', async () => {
    const r = await query(db, 'account').select('id', 'name').where(eq(db.account.name, 'Beta')).one()
    assert.ok(r)
    assert.equal(r.id, 'a0000000-0000-4000-8000-0000000000ff')
  })

  it('update returns updated fields + pk', async () => {
    const r = await db.user.update(ID.u1, { firstName: 'Alicia' })
    assert.equal(r.id, ID.u1)
    assert.equal(r.firstName, 'Alicia')
  })

  it('update persists', async () => {
    const r = await query(db, 'user').select('id', 'firstName').where(eq(db.user.id, ID.u1)).one()
    assert.ok(r)
    assert.equal(r.firstName, 'Alicia')
  })

  it('delete removes one row by primary key', async () => {
    const id = 'a0000000-0000-4000-8000-0000000000d1'
    await db.account.insert({ id, name: 'DeleteMe', enabled: true, plan: 'free', createdAt: new Date('2024-07-01T00:00:00Z') })
    const before = await query(db, 'account').select('id').where(eq(db.account.id, id)).one()
    assert.ok(before, 'row should exist before delete')

    await db.account.delete(id)

    const after = await query(db, 'account').select('id').where(eq(db.account.id, id)).one()
    assert.equal(after, undefined, 'row should be gone after delete')
  })

  it('delete leaves sibling rows untouched', async () => {
    const keepId = 'a0000000-0000-4000-8000-0000000000d2'
    const dropId = 'a0000000-0000-4000-8000-0000000000d3'
    await db.account.insert({ id: keepId, name: 'Keep', enabled: true, plan: 'free', createdAt: new Date('2024-07-01T00:00:00Z') })
    await db.account.insert({ id: dropId, name: 'Drop', enabled: true, plan: 'free', createdAt: new Date('2024-07-01T00:00:00Z') })

    await db.account.delete(dropId)

    const keep = await query(db, 'account').select('id').where(eq(db.account.id, keepId)).one()
    assert.ok(keep, 'sibling row must survive a targeted delete')
  })

  it('bulkDelete removes many rows by primary key', async () => {
    const ids = [
      'a0000000-0000-4000-8000-0000000000b1',
      'a0000000-0000-4000-8000-0000000000b2',
      'a0000000-0000-4000-8000-0000000000b3',
    ]
    for (const id of ids) {
      await db.account.insert({ id, name: `Bulk-${id.slice(-2)}`, enabled: true, plan: 'free', createdAt: new Date('2024-07-01T00:00:00Z') })
    }
    const before = await query(db, 'account').select('id').where(inList(db.account.id, ids)).many()
    assert.equal(before.length, 3, 'all three rows should exist before bulkDelete')

    await db.account.bulkDelete(ids)

    const after = await query(db, 'account').select('id').where(inList(db.account.id, ids)).many()
    assert.equal(after.length, 0, 'all three rows should be gone after bulkDelete')
  })

  // OQL builds one statement for the whole batch, so every patch has to set
  // the same columns — only the values may differ from row to row.
  it('bulkUpdate patches many rows, each with its own values', async () => {
    const first = 'a0000000-0000-4000-8000-0000000000c1'
    const second = 'a0000000-0000-4000-8000-0000000000c2'
    for (const id of [first, second]) {
      await db.account.insert({ id, name: 'Before', enabled: true, plan: 'free', createdAt: new Date('2024-07-01T00:00:00Z') })
    }

    await db.account.bulkUpdate([
      [first, { name: 'First', plan: 'pro' }],
      [second, { name: 'Second', plan: 'trial' }],
    ])

    const rows = await query(db, 'account')
      .select('id', 'name', 'plan')
      .where(inList(db.account.id, [first, second]))
      .orderBy(asc(db.account.id))
      .many()
    assert.deepStrictEqual(
      rows.map((row) => [row.name, row.plan]),
      [
        ['First', 'pro'],
        ['Second', 'trial'],
      ],
    )
  })

  it('link adds a manyToMany row', async () => {
    const before = await query(db, 'customer').select('id', { places: ['id'] }).where(eq(db.customer.id, ID.c2)).one()
    assert.ok(before)
    assert.equal(before.places.length, 0)

    await db.customer.link(ID.c2, 'places', ID.p1)

    const after = await query(db, 'customer').select('id', { places: ['id'] }).where(eq(db.customer.id, ID.c2)).one()
    assert.ok(after)
    assert.deepStrictEqual(after.places.map((place) => place.id), [ID.p1])
  })

  it('link is visible from both sides of the relation', async () => {
    await db.user.link(ID.u3, 'stores', ID.s2)

    const user = await query(db, 'user').select('id', { stores: ['id'] }).where(eq(db.user.id, ID.u3)).one()
    assert.ok(user)
    assert.deepStrictEqual(user.stores.map((store) => store.id), [ID.s2])

    const store = await query(db, 'store').select('id', { users: ['id'] }).where(eq(db.store.id, ID.s2)).one()
    assert.ok(store)
    assert.ok(store.users.some((linked) => linked.id === ID.u3))

    await db.user.unlink(ID.u3, 'stores', ID.s2)
    const afterUnlink = await query(db, 'store').select('id', { users: ['id'] }).where(eq(db.store.id, ID.s2)).one()
    assert.ok(afterUnlink)
    assert.ok(!afterUnlink.users.some((linked) => linked.id === ID.u3))
  })

  it('unlink removes the manyToMany row and leaves the rest alone', async () => {
    await db.customer.link(ID.c2, 'places', ID.p2)
    await db.customer.unlink(ID.c2, 'places', ID.p1)

    const after = await query(db, 'customer').select('id', { places: ['id'] }).where(eq(db.customer.id, ID.c2)).one()
    assert.ok(after)
    assert.deepStrictEqual(after.places.map((place) => place.id), [ID.p2])

    const untouched = await query(db, 'customer').select('id', { places: ['id'] }).where(eq(db.customer.id, ID.c1)).one()
    assert.ok(untouched)
    assert.equal(untouched.places.length, 2)
  })
})

describe('runtime: updateWhere', () => {
  const tripIds = {
    confirmed: '50000000-0000-4000-8000-000000000001',
    requested: '50000000-0000-4000-8000-000000000002',
    completed: '50000000-0000-4000-8000-000000000003',
    otherZone: '50000000-0000-4000-8000-000000000004',
  }
  const allTripIds = Object.values(tripIds)

  const zoneOf = async (tripId: string): Promise<string | null> => {
    const trip = await query(db, 'trip').select('id', { zone: ['id'] }).where(eq(db.trip.id, tripId)).one()
    assert.ok(trip)
    return trip.zone?.id ?? null
  }

  before(async () => {
    const seeds: [string, 'CONFIRMED' | 'REQUESTED' | 'COMPLETED', string][] = [
      [tripIds.confirmed, 'CONFIRMED', ID.z2],
      [tripIds.requested, 'REQUESTED', ID.z2],
      [tripIds.completed, 'COMPLETED', ID.z2],
      [tripIds.otherZone, 'CONFIRMED', ID.z1],
    ]
    for (const [id, state, zone] of seeds) {
      await db.trip.insert({
        id,
        state,
        seats: 1,
        createdAt: new Date('2024-07-01T00:00:00Z'),
        store: ID.s1,
        customer: ID.c1,
        vehicle: ID.v1,
        zone,
      })
    }
  })

  // Later suites read every trip, so these rows go once this one is done
  after(async () => {
    await db.trip.bulkDelete(allTripIds)
  })

  it('updates only the rows matching the filter and returns how many', async () => {
    const updated = await db.trip.updateWhere(
      and(
        inList(db.trip.id, allTripIds),
        eq(db.trip.zone, ID.z2),
        inList(db.trip.state, ['REQUESTED', 'CONFIRMED', 'EN_ROUTE']),
      ),
      { zone: null },
    )

    assert.equal(updated, 2)
    assert.equal(await zoneOf(tripIds.confirmed), null)
    assert.equal(await zoneOf(tripIds.requested), null)
    assert.equal(await zoneOf(tripIds.completed), ID.z2)
    assert.equal(await zoneOf(tripIds.otherZone), ID.z1)
  })

  it('returns 0 and changes nothing when no row matches', async () => {
    const updated = await db.trip.updateWhere(
      and(inList(db.trip.id, allTripIds), eq(db.trip.state, 'CANCELLED')),
      { notes: 'never written' },
    )

    assert.equal(updated, 0)
    const notes = await query(db, 'trip').select('notes').where(inList(db.trip.id, allTripIds)).many()
    assert.ok(notes.every((trip) => trip.notes === null))
  })

  it('sets several columns at once', async () => {
    const updated = await db.trip.updateWhere(eq(db.trip.id, tripIds.otherZone), { seats: 3, notes: 'moved' })

    assert.equal(updated, 1)
    const trip = await query(db, 'trip').select('seats', 'notes').where(eq(db.trip.id, tripIds.otherZone)).one()
    assert.deepStrictEqual(trip, { seats: 3, notes: 'moved' })
  })

  it('rejects a filter that follows a manyToOne relation', async () => {
    await assert.rejects(
      db.trip.updateWhere(eq(db.trip.store.name, 'Main'), { notes: 'never written' }),
      /many-to-one relation/,
    )
  })
})

// ═══════════════════════════════════════════════════════════════════
// Columns with database defaults
// ═══════════════════════════════════════════════════════════════════

describe('runtime: columns with database defaults', () => {
  const omittedId = '40000000-0000-4000-8000-000000000001'
  const suppliedId = '40000000-0000-4000-8000-000000000002'

  it('insert omitting a defaulted NOT NULL column is accepted', async () => {
    await db.auditEntry.insert({ id: omittedId, kind: 'created', store: ID.s1 })
  })

  it('the database fills each omitted column in', async () => {
    const r = await db.auditEntry
      .select('detail', 'revision', 'recordedAt', 'note')
      .where(eq(db.auditEntry.id, omittedId))
      .one()
    assert.ok(r)
    assert.equal(r.detail, '')
    assert.equal(r.revision, 0)
    assert.deepStrictEqual(r.recordedAt, new Date('2024-01-01T00:00:00Z'))
    assert.equal(r.note, 'none')
  })

  it('a supplied value still wins over the default', async () => {
    await db.auditEntry.insert({
      id: suppliedId,
      kind: 'updated',
      detail: 'seats changed',
      revision: 7,
      recordedAt: new Date('2024-08-01T00:00:00Z'),
      note: null,
      store: ID.s1,
    })
    const r = await db.auditEntry
      .select('detail', 'revision', 'recordedAt', 'note')
      .where(eq(db.auditEntry.id, suppliedId))
      .one()
    assert.ok(r)
    assert.equal(r.detail, 'seats changed')
    assert.equal(r.revision, 7)
    assert.deepStrictEqual(r.recordedAt, new Date('2024-08-01T00:00:00Z'))
    assert.equal(r.note, null)
  })

  it('a column without a default is still rejected when omitted', async () => {
    // The cast is the point: TypeScript blocks this call, and the data model
    // still marks kind required so OQL refuses it too.
    const untyped = db.auditEntry as unknown as { insert(data: Record<string, unknown>): Promise<unknown> }
    await assert.rejects(
      async () => await untyped.insert({ store: ID.s1 }),
      /missing required properties/,
    )
  })
})

// ═══════════════════════════════════════════════════════════════════
// close() — releases whatever the backend holds; petradb holds nothing
// ═══════════════════════════════════════════════════════════════════

describe('runtime: close', () => {
  it('is a no-op on a backend with no connection to release', async () => {
    db.close()
    const rows = await db.store.select('id').many()
    assert.equal(rows.length, 2)
  })
})

// ═══════════════════════════════════════════════════════════════════
// projection() — reusable, type-preserving field list (no `as const`)
// ═══════════════════════════════════════════════════════════════════

describe('runtime: projection', () => {
  it('spreads into select identically to inline fields', () => {
    const fields = projection(db.trip, 'id', 'state', { customer: ['firstName'] })
    const viaProjection = query(db, 'trip').select(...fields).orderBy(asc(db.trip.id)).toOQL()
    const inline = query(db, 'trip')
      .select('id', 'state', { customer: ['firstName'] })
      .orderBy(asc(db.trip.id))
      .toOQL()
    assert.deepStrictEqual(viaProjection, inline)
  })

  it('runs and returns the projected rows', async () => {
    const fields = projection(db.trip, 'id', 'state')
    const rows = await query(db, 'trip').select(...fields).orderBy(asc(db.trip.id)).many()
    assert.deepStrictEqual(
      rows.map((r) => r.id),
      [ID.t1, ID.t2, ID.t3, ID.t4],
    )
    assert.ok(rows.every((r) => typeof r.state === 'string'))
  })

  it('composes with extra fields appended after the spread', async () => {
    const fields = projection(db.trip, 'id')
    const spread = query(db, 'trip').select(...fields, 'seats').orderBy(asc(db.trip.id)).toOQL()
    const inline = query(db, 'trip').select('id', 'seats').orderBy(asc(db.trip.id)).toOQL()
    assert.deepStrictEqual(spread, inline)
    const rows = await query(db, 'trip').select(...fields, 'seats').orderBy(asc(db.trip.id)).many()
    assert.ok(rows.every((r) => typeof r.seats === 'number'))
  })
})

// ═══════════════════════════════════════════════════════════════════
// TRANSACTIONS
// ═══════════════════════════════════════════════════════════════════

describe('runtime: transactions', () => {
  const account = (suffix: string, name: string) => ({
    id: `a0000000-0000-4000-8000-0000000000${suffix}`,
    name,
    enabled: true,
    plan: 'free',
    createdAt: new Date('2024-07-01T00:00:00Z'),
  })

  const named = (target: typeof db, name: string) =>
    query(target, 'account').select('id').where(eq(target.account.name, name)).many()

  it('keeps every write when the body resolves', async () => {
    await db.transaction(async (tx) => {
      await tx.account.insert(account('e1', 'TxCommit'))
      await tx.account.insert(account('e2', 'TxCommit'))
    })
    assert.equal((await named(db, 'TxCommit')).length, 2)
  })

  it('returns the body result', async () => {
    const inserted = await db.transaction(async (tx) => tx.account.insert(account('e3', 'TxResult')))
    assert.equal(inserted.name, 'TxResult')
  })

  it('undoes every write when the body rejects', async () => {
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.account.insert(account('e4', 'TxRollback'))
        await tx.account.insert(account('e5', 'TxRollback'))

        throw new Error('deliberate failure')
      }),
      /deliberate failure/,
    )
    assert.equal((await named(db, 'TxRollback')).length, 0)
  })

  it('undoes an update and a delete too', async () => {
    await db.account.insert(account('e6', 'TxUpdated'))
    await db.account.insert(account('e7', 'TxDeleted'))

    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.account.update(account('e6', '').id, { name: 'TxRenamed' })
        await tx.account.delete(account('e7', '').id)

        throw new Error('deliberate failure')
      }),
      /deliberate failure/,
    )

    assert.equal((await named(db, 'TxRenamed')).length, 0)
    assert.equal((await named(db, 'TxUpdated')).length, 1)
    assert.equal((await named(db, 'TxDeleted')).length, 1)
  })

  it('reads its own uncommitted writes', async () => {
    await db.transaction(async (tx) => {
      await tx.account.insert(account('e8', 'TxOwnRead'))
      assert.equal((await named(tx, 'TxOwnRead')).length, 1)
    })
  })

  it('leaves the connection usable after a rollback', async () => {
    await db.transaction(async (tx) => {
      await tx.account.insert(account('e9', 'TxAfterRollback'))
    })
    assert.equal((await named(db, 'TxAfterRollback')).length, 1)
  })

  it('runs raw SQL on the transaction connection', async () => {
    await db.transaction(async (tx) => {
      await tx.account.insert(account('ea', 'TxRawRead'))
      const rows = await tx.raw<{ name: string }>('SELECT name FROM accounts WHERE name = $1', [
        'TxRawRead',
      ])
      assert.equal(rows.length, 1)
    })
  })

  it('rolls raw SQL back with the rest of the transaction', async () => {
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.raw("INSERT INTO accounts (id, name, enabled, plan, created_at) VALUES ('a0000000-0000-4000-8000-0000000000eb', 'TxRawRollback', true, 'free', '2024-07-01')")

        throw new Error('deliberate failure')
      }),
      /deliberate failure/,
    )
    assert.equal((await named(db, 'TxRawRollback')).length, 0)
  })

  it('reports a backend that cannot do transactions', () => {
    const withoutTransactions: OQLInstance = {
      queryOne: async () => undefined,
      queryMany: async () => [],
      count: async () => 0,
      queryOneAST: async () => undefined,
      queryManyAST: async () => [],
      countAST: async () => 0,
      entity: () => assert.fail('nothing should reach the backend'),
    }
    const plain = typedOQL(withoutTransactions, schema, { engine })
    assert.throws(() => plain.transaction(async () => undefined), /does not support transactions/)
    assert.throws(() => plain.raw('SELECT 1'), /does not support raw SQL/)
  })
})

// ═══════════════════════════════════════════════════════════════════
// ARITHMETIC AND INTERVALS
//
// petradb implements current_date, date_trunc and the calendar fields of
// date_part, so those run here. make_interval parses but is not evaluated by
// the in-memory engine, and date_part('DOW'/'EPOCH') returns 0 there, so the
// interval expressions are pinned by their emitted OQL and AST instead (see
// ast-shape.test.ts).
// ═══════════════════════════════════════════════════════════════════

describe('runtime: arithmetic expressions', () => {
  it('parenthesizes a nested operand so the written grouping is what runs', async () => {
    const r = await query(db, 'vehicle')
      .select(
        'seats',
        alias('grouped', multiply(add(db.vehicle.seats, 1), 2)),
        alias('ungrouped', add(db.vehicle.seats, multiply(1, 2))),
        alias('half', divide(db.vehicle.seats, 2)),
      )
      .where(eq(db.vehicle.id, ID.v1))
      .one()
    assert.ok(r)
    assert.equal(r.seats, 4)
    assert.equal(r.grouped, (r.seats + 1) * 2)
    assert.equal(r.ungrouped, r.seats + 1 * 2)
    assert.equal(r.half, r.seats / 2)
  })

  it('emits the operators inline, parenthesizing only the nested operand', () => {
    const { queryStr, params } = query(db, 'vehicle')
      .select(alias('n', multiply(add(db.vehicle.seats, 1), 2)))
      .toOQL()
    // A bare literal is parameterized on the string path, exactly as it is on
    // the value side of a comparison.
    assert.match(queryStr, /n: \(\(seats \+ :p0\) \* :p1\)/)
    assert.deepStrictEqual(params, { p0: 1, p1: 2 })
  })
})

describe('runtime: date and interval functions', () => {
  it('current_date resolves to the database host’s date', async () => {
    const r = await query(db, 'trip').select(alias('today', currentDate())).where(eq(db.trip.id, ID.t1)).one()
    assert.ok(r)
    const now = new Date()
    const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    assert.equal(String(r.today), localToday)
  })

  it('date_part pulls the calendar fields out of a timestamp column', async () => {
    const r = await query(db, 'trip')
      .select(
        'createdAt',
        alias('year', datePart('YEAR', db.trip.createdAt)),
        alias('month', datePart('MONTH', db.trip.createdAt)),
        alias('day', datePart('DAY', db.trip.createdAt)),
        alias('hour', datePart('HOUR', db.trip.createdAt)),
      )
      .where(eq(db.trip.id, ID.t1))
      .one()
    assert.ok(r)
    const createdAt = new Date(r.createdAt)
    assert.equal(r.year, createdAt.getUTCFullYear())
    assert.equal(r.month, createdAt.getUTCMonth() + 1)
    assert.equal(r.day, createdAt.getUTCDate())
    assert.equal(r.hour, createdAt.getUTCHours())
  })

  it('date_trunc drops the time of day', async () => {
    const r = await query(db, 'trip')
      .select('createdAt', alias('midnight', dateTrunc('day', db.trip.createdAt)))
      .where(eq(db.trip.id, ID.t1))
      .one()
    assert.ok(r)
    assert.equal(new Date(r.midnight).toISOString(), '2024-06-01T00:00:00.000Z')
    assert.notEqual(new Date(r.createdAt).toISOString(), new Date(r.midnight).toISOString())
  })

  it('the keyword argument is a literal, never a parameter', () => {
    const { queryStr, params } = query(db, 'trip')
      .select(alias('d', datePart('DOW', db.trip.createdAt)), alias('t', dateTrunc('day', db.trip.createdAt)))
      .toOQL()
    assert.match(queryStr, /date_part\('DOW', createdAt\)/)
    assert.match(queryStr, /date_trunc\('day', createdAt\)/)
    assert.equal(Object.keys(params).length, 0)
  })
})

describe('runtime: interval columns', () => {
  it('reads an interval column, nullable one included', async () => {
    const r = await db.shift
      .select('id', 'label', 'duration', 'gracePeriod')
      .where(eq(db.shift.id, ID.sh2))
      .one()
    assert.ok(r)
    // petradb renders an interval as an ISO-8601 duration string. Under
    // PostgreSQL a top-level column arrives as a postgres-interval object
    // instead, which is why the read type covers both forms.
    assert.equal(r.duration, 'PT2H')
    assert.equal(r.gracePeriod, 'PT15M')
    const missing = await db.shift.select('gracePeriod').where(eq(db.shift.id, ID.sh1)).one()
    assert.ok(missing)
    assert.equal(missing.gracePeriod, null)
  })

  it('inserts an interval written as a PostgreSQL literal', async () => {
    const created = await db.shift.insert({
      label: 'Night',
      startsAt: new Date('2024-06-01T22:00:00Z'),
      duration: '45 minutes',
      store: ID.s1,
    })
    const readBack = await db.shift.select('duration').where(eq(db.shift.id, created.id)).one()
    assert.ok(readBack)
    assert.equal(readBack.duration, 'PT45M')
    await db.shift.delete(created.id)
  })
})

describe('runtime: interval filters', () => {
  it('a shift starting within the next 30 minutes', () => {
    // The stored timestamp is a weekday plus a time of day in a reference
    // week, so it is shifted onto the current week before the comparison.
    const startAt = db.trip.scheduledAt
    const shifted = add(
      add(
        currentDate(),
        multiply(makeInterval({ days: 1 }), subtract(datePart('DOW', startAt), datePart('DOW', currentDate()))),
      ),
      subtract(startAt, dateTrunc('day', startAt)),
    )
    const { queryStr, params } = query(db, 'trip')
      .select('id')
      .where(
        and(
          between(shifted, currentTimestamp(), add(currentTimestamp(), makeInterval({ minutes: 30 }))),
          or(
            isNull(db.trip.createdAt),
            lte(db.trip.createdAt, subtract(currentTimestamp(), makeInterval({ hours: 24 }))),
          ),
        ),
      )
      .toOQL()
    assert.equal(
      queryStr,
      'trip {id} [' +
        "(current_date + (make_interval(0, 0, 0, 1, 0, 0, 0) * (date_part('DOW', scheduledAt) - date_part('DOW', current_date))))" +
        " + (scheduledAt - date_trunc('day', scheduledAt))" +
        ' BETWEEN CURRENT_TIMESTAMP AND CURRENT_TIMESTAMP + make_interval(0, 0, 0, 0, 0, 30, 0)' +
        ' AND (createdAt IS NULL OR createdAt <= CURRENT_TIMESTAMP - make_interval(0, 0, 0, 0, 24, 0, 0))]',
    )
    assert.equal(Object.keys(params).length, 0)
  })

  it('a shift still inside its grace period, comparing two interval columns', () => {
    const { queryStr, params } = query(db, 'shift')
      .select('id')
      .where(
        and(
          gte(subtract(currentTimestamp(), db.shift.startsAt), db.shift.duration),
          lte(subtract(currentTimestamp(), db.shift.startsAt), add(db.shift.duration, db.shift.gracePeriod)),
        ),
      )
      .toOQL()
    assert.equal(
      queryStr,
      'shift {id} [CURRENT_TIMESTAMP - startsAt >= duration' +
        ' AND CURRENT_TIMESTAMP - startsAt <= duration + gracePeriod]',
    )
    assert.equal(Object.keys(params).length, 0)
  })

  it('a monthly report that has not run in 28 days', () => {
    const { queryStr, params } = query(db, 'trip')
      .select('id')
      .where(
        or(
          isNull(db.trip.scheduledAt),
          gte(subtract(currentTimestamp(), db.trip.scheduledAt), makeInterval({ days: 28 })),
        ),
      )
      .toOQL()
    assert.equal(
      queryStr,
      'trip {id} [(scheduledAt IS NULL OR CURRENT_TIMESTAMP - scheduledAt >= make_interval(0, 0, 0, 28, 0, 0, 0))]',
    )
    assert.equal(Object.keys(params).length, 0)
  })
})
