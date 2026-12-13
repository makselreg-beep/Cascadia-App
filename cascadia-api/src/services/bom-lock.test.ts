// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { items } from '../db/schema'
import { lockBomParents } from './bom-lock'
import type { SQL } from 'drizzle-orm'
import type { TransactionClient } from '../db'

function fixture() {
  const lock = vi.fn()
  const order = vi.fn(() => ({ for: lock }))
  const where = vi.fn<(predicate: SQL) => unknown>()
  where.mockReturnValue({ orderBy: order })
  const from = vi.fn(() => ({ where }))
  const select = vi.fn(() => ({ from }))
  const writeWhere = vi.fn()
  const set = vi.fn<(values: { modifiedAt: SQL }) => unknown>()
  set.mockReturnValue({ where: writeWhere })
  const update = vi.fn(() => ({ set }))
  const tx = { select, update } as unknown as TransactionClient
  return { tx, select, from, where, order, lock, update, set, writeWhere }
}

describe('lockBomParents', () => {
  it('locks only the requested version rows, once each, in database UUID order', async () => {
    const { tx, from, where, order, lock, update } = fixture()
    const parent1 = '00000000-0000-4000-8000-000000000001'
    const parent2 = '00000000-0000-4000-8000-000000000002'
    await lockBomParents(tx, [parent2, parent1, parent2], 'read')
    expect(from).toHaveBeenCalledWith(items)
    const predicate = where.mock.lastCall?.[0]
    if (!predicate) throw new Error('Missing parent predicate')
    expect(new PgDialect().sqlToQuery(predicate)).toEqual({
      sql: '"items"."id" in ($1, $2)',
      params: [parent2, parent1],
      typings: ['uuid', 'uuid'],
    })
    expect(order).toHaveBeenCalledWith(expect.anything())
    expect(lock).toHaveBeenCalledExactlyOnceWith('no key update')
    expect(update).not.toHaveBeenCalled()
  })

  it('changes the MVCC row for writers while preserving modification metadata', async () => {
    const { tx, lock, update, set, writeWhere } = fixture()
    const parent = '00000000-0000-4000-8000-000000000001'
    await lockBomParents(tx, [parent])
    expect(lock).toHaveBeenCalledBefore(update)
    expect(update).toHaveBeenCalledExactlyOnceWith(items)
    const value = set.mock.lastCall?.[0].modifiedAt
    if (!value) throw new Error('Missing MVCC update')
    expect(new PgDialect().sqlToQuery(value).sql).toBe('"items"."modified_at"')
    expect(writeWhere).toHaveBeenCalledOnce()
  })

  it('does not execute SQL for an empty parent set', async () => {
    const { tx, select } = fixture()
    await lockBomParents(tx, [])
    expect(select).not.toHaveBeenCalled()
  })
})
