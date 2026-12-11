// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { ResourceLockedError } from '../errors'
import { BomCheckoutService } from './BomCheckoutService'
import type { SQL } from 'drizzle-orm'
import type {
  BomCheckoutOccurrence,
  BomCheckoutPlan,
} from './BomCheckoutPlanner'

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  plan: vi.fn(),
  branch: vi.fn(),
  lock: vi.fn(),
  canUser: vi.fn(),
  canEditOnMain: vi.fn(),
  scope: vi.fn(),
  create: vi.fn(),
  acquire: vi.fn(),
  register: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock('../db', () => ({ db: { transaction: mocks.transaction } }))
vi.mock('../auth/permission-service', () => ({
  permissionService: { canUser: mocks.canUser },
}))
vi.mock('../items/branch-protection', () => ({
  canEditOnMain: mocks.canEditOnMain,
}))
vi.mock('../items/services/ChangeOrderService', () => ({
  ChangeOrderService: { registerBranchChange: mocks.register },
}))
vi.mock('./BomCheckoutPlanner', () => ({
  BomCheckoutPlanner: { plan: mocks.plan },
}))
vi.mock('./BranchService', () => ({
  BranchService: {
    getByIdForUpdate: mocks.branch,
    getMainBranch: vi.fn(),
    assertNotArchived: vi.fn(),
  },
}))
vi.mock('./CheckoutService', () => ({
  assertBranchAcceptsNewItems: mocks.scope,
  CheckoutService: {
    ensureRevisionWorkingCopyInTx: mocks.create,
    acquireCheckoutInTx: mocks.acquire,
  },
}))
vi.mock('./ThreadCacheService', () => ({
  ThreadCacheService: { invalidateForItemsSoon: mocks.invalidate },
}))
vi.mock('./bom-lock', () => ({ lockBomParents: mocks.lock }))

function node(
  id: string,
  children: Array<BomCheckoutOccurrence> = [],
  designType: BomCheckoutOccurrence['designType'] = 'Engineering',
): BomCheckoutOccurrence {
  return {
    itemId: id,
    masterId: id,
    branchId: 'eco',
    designId: 'design',
    designType,
    line: null,
    children,
  }
}

function plan(root: BomCheckoutOccurrence): BomCheckoutPlan {
  const candidates = new Map<string, BomCheckoutOccurrence>()
  const occurrences = [root]
  for (const occurrence of occurrences) {
    if (occurrence.designType !== 'Library')
      candidates.set(occurrence.masterId, occurrence)
    for (const child of occurrence.children) occurrences.push(child)
  }
  return { root, candidates: [...candidates.values()] }
}

const owners = new Map<string, string>()
const tx = {
  select: () => ({
    from: () => ({
      where: (predicate: SQL) => {
        const { params } = new PgDialect().sqlToQuery(predicate)
        if (params.length === 1) {
          return [{ id: params[0], itemType: 'Part', state: 'Draft' }]
        }
        const owner = owners.get(String(params[1]))
        return { for: () => (owner ? [{ checkedOutBy: owner }] : []) }
      },
    }),
  }),
}

const checkout = () =>
  BomCheckoutService.checkoutAssembly('root', 'eco', 'owner')

beforeEach(() => {
  vi.resetAllMocks()
  owners.clear()
  mocks.canUser.mockReturnValue(true)
  mocks.branch.mockReturnValue({
    id: 'eco',
    designId: 'design',
    branchType: 'eco',
  })
  mocks.plan.mockReturnValue(plan(node('root', [node('child')])))
  mocks.transaction.mockImplementation(
    async (run: (client: typeof tx) => Promise<unknown>) => {
      const result = await run(tx)
      expect(mocks.invalidate).not.toHaveBeenCalled()
      return result
    },
  )
  mocks.acquire.mockImplementation((_tx, input: { itemMasterId: string }) => {
    const id = input.itemMasterId
    const row = {
      id: `tracking-${id}`,
      currentItemId: id,
      checkoutGeneration: id === 'root' ? '21' : '20',
    }
    return owners.has(id)
      ? { status: 'alreadyHeld', row }
      : { status: 'acquired', row, createdTracking: true }
  })
})

describe('BomCheckoutService', () => {
  it('replans under the parent locks and acquires a simple assembly in one transaction', async () => {
    const result = await checkout()
    expect(mocks.transaction).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      { isolationLevel: 'serializable' },
    )
    expect(mocks.plan).toHaveBeenCalledTimes(2)
    expect(mocks.plan).toHaveBeenNthCalledWith(
      2,
      { rootItemId: 'root', branchId: 'eco' },
      'owner',
      tx,
    )
    expect(mocks.lock).toHaveBeenCalledExactlyOnceWith(
      tx,
      new Set(['root', 'child']),
      'read',
    )
    expect(result.checkouts.map(({ masterId }) => masterId)).toEqual([
      'child',
      'root',
    ])
    expect(result.checkouts).toMatchObject([
      { checkoutGeneration: '20' },
      { checkoutGeneration: '21' },
    ])
    expect(mocks.register).toHaveBeenCalledTimes(2)
  })

  it('preserves nested and repeated occurrences and keeps Library out of the claims', async () => {
    const purchase = node('purchase')
    mocks.plan.mockReturnValue(
      plan(
        node('root', [
          node('subassembly', [purchase]),
          node('library', [], 'Library'),
          purchase,
        ]),
      ),
    )
    const result = await checkout()
    expect(result.plan.root.children).toHaveLength(3)
    expect(result.checkouts.map(({ masterId }) => masterId)).toEqual([
      'purchase',
      'root',
      'subassembly',
    ])
    expect(mocks.lock).toHaveBeenCalledWith(
      tx,
      new Set(['root', 'subassembly', 'library', 'purchase']),
      'read',
    )
  })

  it('refuses the whole group when a component belongs to a different owner', async () => {
    owners.set('root', 'other')
    await expect(checkout()).rejects.toBeInstanceOf(ResourceLockedError)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.acquire).not.toHaveBeenCalled()
  })

  it('keeps a preexisting own checkout without preparing a copy or returning its token', async () => {
    owners.set('root', 'owner')
    const result = await checkout()
    expect(result.checkouts.at(1)).toMatchObject({
      masterId: 'root',
      status: 'alreadyHeld',
    })
    expect(result.checkouts.at(1)).not.toHaveProperty('checkoutGeneration')
    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(mocks.register).toHaveBeenCalledTimes(1)
  })

  it('defers cache invalidation on commit and discards it when a later claim fails', async () => {
    mocks.create.mockImplementation(
      (_tx, source: { id: string }, _branch, _user, deferred: Set<string>) =>
        deferred.add(source.id),
    )
    const conflict = new ResourceLockedError('Item', 'contended')
    mocks.acquire
      .mockReturnValueOnce({
        status: 'acquired',
        row: {
          id: 'track-child',
          currentItemId: 'wc',
          checkoutGeneration: '20',
        },
        createdTracking: false,
      })
      .mockRejectedValueOnce(conflict)
    await expect(checkout()).rejects.toBe(conflict)
    expect(mocks.invalidate).not.toHaveBeenCalled()
    await checkout()
    expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith(['child', 'root'])
  })

  it('retries the whole plan after serialization failure', async () => {
    mocks.lock.mockRejectedValueOnce(
      Object.assign(new Error('snapshot changed'), { code: '40001' }),
    )
    await checkout()
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    expect(mocks.plan).toHaveBeenCalledTimes(3)
    expect(mocks.create).toHaveBeenCalledTimes(2)
  })

  it('uses the verified composition when the locked parents cover it', async () => {
    const verified = plan(node('root'))
    mocks.plan
      .mockReturnValueOnce(plan(node('root', [node('child')])))
      .mockReturnValueOnce(verified)
    const result = await checkout()
    expect(result.plan).toBe(verified)
    expect(result.checkouts.map(({ masterId }) => masterId)).toEqual(['root'])
  })

  it('rejects a protected main before preparing any working copies', async () => {
    mocks.branch.mockReturnValue({
      id: 'eco',
      designId: 'design',
      branchType: 'main',
    })
    mocks.canEditOnMain.mockReturnValue({ allowed: false, reason: 'Released' })
    await expect(checkout()).rejects.toThrow('protected main')
    expect(mocks.create).not.toHaveBeenCalled()
  })
})
