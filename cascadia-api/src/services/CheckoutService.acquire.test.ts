// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { branchItems, items, users } from '../db/schema'
import { ResourceLockedError } from '../errors'
import { BranchService } from './BranchService'
import { CheckoutService } from './CheckoutService'
import { publishCheckoutEvent } from './checkout-locks'
import type { SQL } from 'drizzle-orm'
import type { TransactionClient } from '../db'

vi.mock('../db', () => ({ db: { transaction: vi.fn() } }))
vi.mock('../items/type-handlers/init', () => ({}))
vi.mock('./BranchService', () => ({
  BranchService: { getByIdForUpdate: vi.fn() },
}))
vi.mock(import('./checkout-locks'), async (importOriginal) => ({
  ...(await importOriginal()),
  publishCheckoutEvent: vi.fn(),
}))

const scope = {
  branchId: '00000000-0000-4000-8000-000000000001',
  itemMasterId: '00000000-0000-4000-8000-000000000002',
}
const userId = 'owner'
const baseItemId = 'released-version'
const freeRow = {
  id: 'tracking-row',
  branchId: scope.branchId,
  itemMasterId: scope.itemMasterId,
  currentItemId: baseItemId,
  baseItemId,
  checkedOutBy: null,
  checkedOutAt: null,
  checkoutGeneration: '6',
}
const acquiredRow = {
  ...freeRow,
  checkedOutBy: userId,
  checkedOutAt: new Date('2026-12-10T00:00:00Z'),
  checkoutGeneration: '7',
}

function fixture(
  row?: typeof freeRow | typeof acquiredRow,
  itemDesignId = 'design',
) {
  const insert = vi.fn<(values: { checkoutGeneration: SQL }) => unknown>()
  const update = vi.fn()
  const lockItem = vi.fn(() => [{ designId: itemDesignId }])
  const connection = {
    insert: () => ({ values: insert }),
    update: () => ({ set: update }),
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          if (table === users) return { limit: () => [{ name: 'Owner' }] }
          if (table === items) return { for: lockItem }
          expect(table).toBe(branchItems)
          return { for: () => (row ? [row] : []) }
        },
      }),
    }),
  }
  return {
    tx: connection as unknown as TransactionClient,
    insert,
    update,
    lockItem,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(BranchService.getByIdForUpdate).mockResolvedValue({
    id: scope.branchId,
    designId: 'design',
    isLocked: false,
    isArchived: false,
  } as NonNullable<Awaited<ReturnType<typeof BranchService.getByIdForUpdate>>>)
})

describe('CheckoutService.acquireCheckoutInTx', () => {
  it('locks a matching Design before issuing a generation and publishing the claim', async () => {
    const { tx, insert, update, lockItem } = fixture()
    const onConflictDoNothing = vi.fn(() => ({
      returning: () => [acquiredRow],
    }))
    insert.mockReturnValue({ onConflictDoNothing })
    const result = await CheckoutService.acquireCheckoutInTx(
      tx,
      scope,
      userId,
      baseItemId,
    )
    expect(result).toEqual({
      status: 'acquired',
      row: acquiredRow,
      createdTracking: true,
    })
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        ...scope,
        currentItemId: baseItemId,
        baseItemId,
        checkedOutBy: userId,
      }),
    )
    const generation = insert.mock.lastCall?.[0].checkoutGeneration
    if (!generation) throw new Error('Expected a new checkout generation')
    expect(new PgDialect().sqlToQuery(generation).sql).toBe(
      "nextval('checkout_generation_sequence')",
    )
    expect(onConflictDoNothing).toHaveBeenCalledWith({
      target: [branchItems.branchId, branchItems.itemMasterId],
    })
    expect(update).not.toHaveBeenCalled()
    expect(lockItem).toHaveBeenCalledExactlyOnceWith('share')
    expect(lockItem).toHaveBeenCalledBefore(insert)
    expect(publishCheckoutEvent).toHaveBeenCalledExactlyOnceWith(
      tx,
      expect.anything(),
      acquiredRow,
      scope.branchId,
      'design',
      userId,
    )
  })

  it('rejects a base version moved to another Design before writing or publishing', async () => {
    const { tx, insert, update, lockItem } = fixture(undefined, 'other-design')
    await expect(
      CheckoutService.acquireCheckoutInTx(tx, scope, userId, baseItemId),
    ).rejects.toThrow(
      'The checkout item no longer belongs to the Design of this branch',
    )
    expect(lockItem).toHaveBeenCalledExactlyOnceWith('share')
    expect(insert).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(publishCheckoutEvent).not.toHaveBeenCalled()
  })

  it('uses a conditional update with the observed generation on an existing free row', async () => {
    const { tx, insert, update } = fixture(freeRow)
    const where = vi.fn<(predicate: SQL) => unknown>()
    where.mockReturnValue({ returning: () => [acquiredRow] })
    update.mockReturnValue({ where })
    await expect(
      CheckoutService.acquireCheckoutInTx(tx, scope, userId),
    ).resolves.toEqual({
      status: 'acquired',
      row: acquiredRow,
      createdTracking: false,
    })
    const predicate = where.mock.lastCall?.[0]
    if (!predicate) throw new Error('Expected a conditional update')
    const query = new PgDialect().sqlToQuery(predicate)
    expect(query.sql).toContain('"branch_items"."checked_out_by" is null')
    expect(query.sql).toContain('"branch_items"."checkout_generation" =')
    expect(query.params).toContain(freeRow.checkoutGeneration)
    expect(insert).not.toHaveBeenCalled()
  })

  it('returns the existing owner checkout unchanged and emits no event', async () => {
    const { tx, insert, update } = fixture(acquiredRow)
    const result = await CheckoutService.acquireCheckoutInTx(tx, scope, userId)
    expect(result).toEqual({ status: 'alreadyHeld', row: acquiredRow })
    expect(insert).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(publishCheckoutEvent).not.toHaveBeenCalled()
  })

  it('rejects a foreign checkout without writing or emitting an event', async () => {
    const { tx, insert, update } = fixture(acquiredRow)
    await expect(
      CheckoutService.acquireCheckoutInTx(tx, scope, 'other'),
    ).rejects.toBeInstanceOf(ResourceLockedError)
    expect(insert).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(publishCheckoutEvent).not.toHaveBeenCalled()
  })
})
