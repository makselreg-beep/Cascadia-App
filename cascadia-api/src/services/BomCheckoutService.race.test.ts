// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { and, eq } from 'drizzle-orm'
import { BomCheckoutService } from './BomCheckoutService'
import { BranchService } from './BranchService'
import { CheckoutService } from './CheckoutService'
import type { Part } from '@cascadia/commons/items/types/part'
import { ConcurrentTestDatabase } from '@/__tests__/helpers/concurrent-db'
import { seedStandardPartLifecycle } from '@/__tests__/fixtures/lifecycles'
import { insertTestUserWithRole } from '@/__tests__/fixtures/users'
import {
  branchItems,
  changeOrderAffectedItems,
  domainEvents,
  itemRelationships,
  items,
} from '@/db/schema'
import { ITEM_CHECKED_OUT } from '@/events'
import { ResourceLockedError } from '@/errors'
import { ChangeOrderService } from '@/items/services/ChangeOrderService'
import { ItemService } from '@/items/services/ItemService'
import '@/items/registerItemTypes.server'

describe('BomCheckoutService on PostgreSQL', () => {
  const concurrent = new ConcurrentTestDatabase()

  beforeAll(() => concurrent.setup())
  afterEach(async () => {
    vi.restoreAllMocks()
    await concurrent.cleanup()
  })
  afterAll(() => concurrent.teardown())

  async function fixture(released = false) {
    const { designId } = await concurrent.seedScope('BOM checkout')
    const { user: owner } = await insertTestUserWithRole(
      concurrent.db,
      'Administrator',
    )
    const { user: rival } = await insertTestUserWithRole(
      concurrent.db,
      'Administrator',
    )
    concurrent.trackUser(owner.id)
    concurrent.trackUser(rival.id)
    const part = (name: string) =>
      ItemService.create<Part>(
        'Part',
        {
          itemType: 'Part',
          designId,
          revision: 'A',
          name,
          partType: 'Manufacture',
          ...(released ? { state: 'Released' } : {}),
        },
        owner.id,
        { bypassBranchProtection: released },
      )
    const root = await part('Assembly')
    const other = await part('Other assembly')
    const component = await part('Shared component')
    await concurrent.db.insert(itemRelationships).values(
      [root, other].map((parent) => ({
        sourceId: parent.id!,
        targetId: component.id!,
        relationshipType: 'BOM',
        createdBy: owner.id,
      })),
    )
    const main = await BranchService.getMainBranch(designId)
    if (!main) throw new Error('Main branch missing')
    return { designId, owner, rival, root, other, component, main }
  }

  function expectOneWinner(results: Array<PromiseSettledResult<unknown>>) {
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1)
    const loser = results.find((result) => result.status === 'rejected')
    expect(loser?.reason).toBeInstanceOf(ResourceLockedError)
  }

  it('serializes group checkout against single checkout of a component', async () => {
    const { owner, rival, root, component, main } = await fixture()
    const results = await Promise.allSettled([
      BomCheckoutService.checkoutAssembly(root.id!, main.id, owner.id),
      CheckoutService.checkout(
        { branchId: main.id, itemMasterId: component.masterId! },
        rival.id,
      ),
    ])
    expectOneWinner(results)
    const held = await concurrent.db
      .select()
      .from(branchItems)
      .where(eq(branchItems.branchId, main.id))
    const groupWon = results[0].status === 'fulfilled'
    expect(held.filter((row) => row.checkedOutBy)).toHaveLength(
      groupWon ? 2 : 1,
    )
  })

  it('only commits one of two overlapping assemblies', async () => {
    const { owner, rival, root, other, main } = await fixture()
    const results = await Promise.allSettled([
      BomCheckoutService.checkoutAssembly(root.id!, main.id, owner.id),
      BomCheckoutService.checkoutAssembly(other.id!, main.id, rival.id),
    ])
    expectOneWinner(results)
    const rows = await concurrent.db
      .select()
      .from(branchItems)
      .where(eq(branchItems.branchId, main.id))
    const held = rows.filter((row) => row.checkedOutBy)
    expect(held).toHaveLength(2)
    expect(new Set(held.map((row) => row.checkedOutBy)).size).toBe(1)
  })

  it('rolls back working copies, ECO scope, branch history and checkout events on a late conflict', async () => {
    await seedStandardPartLifecycle(concurrent.db)
    const { designId, owner, root, component } = await fixture(true)
    const eco = await ChangeOrderService.create(
      { revision: 'A', changeType: 'ECO', name: 'Atomic checkout' },
      [designId],
      owner.id,
    )
    const { branch } = await BranchService.getOrCreateChangeOrderBranch(
      designId,
      eco.id!,
      owner.id,
    )
    const acquire = CheckoutService.acquireCheckoutInTx.bind(CheckoutService)
    const conflict = new ResourceLockedError('Item', 'late conflict')
    vi.spyOn(CheckoutService, 'acquireCheckoutInTx')
      .mockImplementationOnce(acquire)
      .mockRejectedValueOnce(conflict)
    await expect(
      BomCheckoutService.checkoutAssembly(root.id!, branch.id, owner.id),
    ).rejects.toBe(conflict)
    expect(
      await concurrent.db
        .select()
        .from(branchItems)
        .where(eq(branchItems.branchId, branch.id)),
    ).toEqual([])
    expect(
      await concurrent.db
        .select()
        .from(changeOrderAffectedItems)
        .where(eq(changeOrderAffectedItems.changeOrderId, eco.id!)),
    ).toEqual([])
    expect((await BranchService.getById(branch.id))?.headCommitId).toBe(
      branch.headCommitId,
    )
    for (const part of [root, component]) {
      expect(
        await concurrent.db
          .select()
          .from(items)
          .where(eq(items.masterId, part.masterId!)),
      ).toHaveLength(1)
      expect(
        await concurrent.db
          .select()
          .from(domainEvents)
          .where(
            and(
              eq(domainEvents.subjectMasterId, part.masterId!),
              eq(domainEvents.type, ITEM_CHECKED_OUT.type),
            ),
          ),
      ).toEqual([])
    }
  })
})
