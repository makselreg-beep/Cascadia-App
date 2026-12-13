// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db'
import { ChangeOrderService } from '../items/services/ChangeOrderService'
import { BranchService } from './BranchService'
import { CheckoutService } from './CheckoutService'
import { ThreadCacheService } from './ThreadCacheService'
import type { TransactionClient } from '../db'
import type { items } from '../db/schema'

vi.mock('../db', () => ({ db: { transaction: vi.fn() } }))
vi.mock('../items/type-handlers/init', () => ({}))
vi.mock('../items/services/ChangeOrderService', () => ({
  ChangeOrderService: {
    inferChangeAction: vi.fn(),
    createRevisionWorkingCopy: vi.fn(),
    registerBranchChange: vi.fn(),
  },
}))
vi.mock('./BranchService', () => ({
  BranchService: { getByIdForUpdate: vi.fn(), assertNotArchived: vi.fn() },
}))
vi.mock('./ThreadCacheService', () => ({
  ThreadCacheService: { invalidateForItemsSoon: vi.fn() },
}))

const source = {
  id: 'released',
  masterId: 'master',
  itemType: 'Part',
  state: 'Released',
} as typeof items.$inferSelect
const branchId = 'workspace'
const userId = 'engineer'
const selectTracking = vi.fn()
const tx = {
  select: () => ({
    from: () => ({ where: () => ({ for: selectTracking }) }),
  }),
} as unknown as TransactionClient

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(BranchService.getByIdForUpdate).mockResolvedValue({
    id: branchId,
    branchType: 'workspace',
  } as NonNullable<Awaited<ReturnType<typeof BranchService.getByIdForUpdate>>>)
  vi.mocked(ChangeOrderService.inferChangeAction).mockResolvedValue('revise')
  selectTracking.mockReturnValue([])
})

describe('CheckoutService.ensureRevisionWorkingCopyInTx', () => {
  it('creates and registers the copy in the caller transaction', async () => {
    const deferred = new Set<string>()
    await CheckoutService.ensureRevisionWorkingCopyInTx(
      tx,
      source,
      branchId,
      userId,
      deferred,
    )
    expect(BranchService.getByIdForUpdate).toHaveBeenCalledWith(branchId, tx)
    expect(ChangeOrderService.inferChangeAction).toHaveBeenCalledWith(
      'Part',
      'Released',
      tx,
    )
    expect(ChangeOrderService.createRevisionWorkingCopy).toHaveBeenCalledWith(
      source,
      branchId,
      userId,
      tx,
      deferred,
    )
    expect(ChangeOrderService.registerBranchChange).toHaveBeenCalledWith(
      branchId,
      source.masterId,
      source.id,
      userId,
      tx,
    )
    expect(db.transaction).not.toHaveBeenCalled()
    expect(ThreadCacheService.invalidateForItemsSoon).not.toHaveBeenCalled()
  })

  it('reuses an existing branch-local copy', async () => {
    selectTracking.mockReturnValue([{ changeType: 'modified' }])
    await CheckoutService.ensureRevisionWorkingCopyInTx(
      tx,
      source,
      branchId,
      userId,
      new Set(),
    )
    expect(ChangeOrderService.createRevisionWorkingCopy).not.toHaveBeenCalled()
    expect(ChangeOrderService.registerBranchChange).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'flushes the single-checkout invalidations only after commit (%s)',
    async (commit) => {
      const rollback = new Error('transaction rolled back')
      vi.mocked(
        ChangeOrderService.createRevisionWorkingCopy,
      ).mockImplementation((_source, _branch, _user, _tx, deferred) => {
        deferred?.add(source.id).add('working-copy')
        return Promise.resolve(
          {} as Awaited<
            ReturnType<typeof ChangeOrderService.createRevisionWorkingCopy>
          >,
        )
      })
      vi.mocked(db.transaction).mockImplementation(async (run) => {
        const result = await run(tx)
        expect(ThreadCacheService.invalidateForItemsSoon).not.toHaveBeenCalled()
        if (!commit) throw rollback
        return result
      })
      const result = CheckoutService.ensureRevisionWorkingCopy(
        source,
        branchId,
        userId,
      )
      if (commit) {
        await result
        expect(ThreadCacheService.invalidateForItemsSoon).toHaveBeenCalledWith([
          source.id,
          'working-copy',
        ])
      } else {
        await expect(result).rejects.toBe(rollback)
        expect(ThreadCacheService.invalidateForItemsSoon).not.toHaveBeenCalled()
      }
    },
  )
})
