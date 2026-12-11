// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { and, eq } from 'drizzle-orm'
import { permissionService } from '../auth/permission-service'
import { db } from '../db'
import { withSerializableRetry } from '../db/retry'
import { branchItems, items } from '../db/schema'
import {
  ConflictError,
  InternalError,
  NotFoundError,
  PermissionDeniedError,
  ResourceLockedError,
  ValidationError,
} from '../errors'
import { canEditOnMain } from '../items/branch-protection'
import { ChangeOrderService } from '../items/services/ChangeOrderService'
import { BomCheckoutPlanner } from './BomCheckoutPlanner'
import { BranchService } from './BranchService'
import { CheckoutService, assertBranchAcceptsNewItems } from './CheckoutService'
import { ThreadCacheService } from './ThreadCacheService'
import { lockBomParents } from './bom-lock'
import type {
  BomCheckoutCandidate,
  BomCheckoutOccurrence,
  BomCheckoutPlan,
} from './BomCheckoutPlanner'
import type { branches } from '../db/schema'

type AssemblyCheckout = BomCheckoutCandidate & {
  branchItemId: string
} & (
    | { status: 'acquired'; checkoutGeneration: string }
    | { status: 'alreadyHeld' }
  )

function planLocks(root: BomCheckoutOccurrence) {
  const parentIds = new Set<string>()
  const branchIds = new Set<string>()
  const designIds = new Set<string>()
  const pending = [root]
  for (const occurrence of pending) {
    parentIds.add(occurrence.itemId)
    branchIds.add(occurrence.branchId)
    designIds.add(occurrence.designId)
    // Empty BOMs must also be locked against a concurrent first child.
    for (const child of occurrence.children) pending.push(child)
  }
  return { parentIds, branchIds, designIds }
}

export class BomCheckoutService {
  static async checkoutAssembly(
    rootItemId: string,
    branchId: string,
    userId: string,
  ): Promise<{ plan: BomCheckoutPlan; checkouts: Array<AssemblyCheckout> }> {
    const committed = await withSerializableRetry(
      () =>
        db.transaction(
          async (tx) => {
            if (
              !(await permissionService.canUser(userId, 'update', 'parts', tx))
            ) {
              throw new PermissionDeniedError('parts', 'update')
            }

            const input = { rootItemId, branchId }
            const initial = await BomCheckoutPlanner.plan(input, userId, tx)
            const locks = planLocks(initial.root)
            // Untracked parts can resolve from the Design's main HEAD.
            for (const designId of locks.designIds) {
              const main = await BranchService.getMainBranch(designId, tx)
              if (main) locks.branchIds.add(main.id)
            }
            const branchRows = new Map<string, typeof branches.$inferSelect>()
            for (const id of [...locks.branchIds].sort()) {
              const branch = await BranchService.getByIdForUpdate(id, tx)
              if (!branch) throw new NotFoundError('Branch', id)
              branchRows.set(id, branch)
            }
            await lockBomParents(tx, locks.parentIds, 'read')

            // A writer that committed while we waited invalidates the parent
            // row version. PostgreSQL raises 40001 and we rebuild in a new
            // snapshot. Within a successful snapshot use only the second plan.
            const plan = await BomCheckoutPlanner.plan(input, userId, tx)
            const verified = planLocks(plan.root)
            if (
              [...verified.parentIds].some((id) => !locks.parentIds.has(id)) ||
              [...verified.branchIds].some((id) => !branchRows.has(id))
            ) {
              throw new ConflictError(
                'BOM lock coverage changed during checkout',
              )
            }
            const candidates = [...plan.candidates].sort(
              (a, b) =>
                a.branchId.localeCompare(b.branchId) ||
                a.masterId.localeCompare(b.masterId),
            )
            const prepared = []
            for (const candidate of candidates) {
              const branch = branchRows.get(candidate.branchId)
              if (!branch || branch.designId !== candidate.designId) {
                throw new ConflictError('Checkout branch context changed')
              }
              BranchService.assertNotArchived(branch, 'checkoutAssembly')
              if (branch.isLocked) {
                throw new ValidationError(
                  'Cannot checkout items on a locked branch',
                )
              }
              const [source] = await tx
                .select()
                .from(items)
                .where(eq(items.id, candidate.itemId))
              if (!source || source.isDeleted) {
                throw new NotFoundError('Working BOM item', candidate.itemId)
              }
              if (branch.branchType === 'main') {
                const policy = await canEditOnMain(
                  {
                    designId: branch.designId,
                    itemType: source.itemType,
                    masterId: candidate.masterId,
                    state: source.state,
                  },
                  tx,
                )
                if (!policy.allowed) {
                  throw new ValidationError(
                    `Cannot checkout ${source.itemNumber} on protected main: ${policy.reason}`,
                  )
                }
              }

              const [tracking] = await tx
                .select()
                .from(branchItems)
                .where(
                  and(
                    eq(branchItems.branchId, candidate.branchId),
                    eq(branchItems.itemMasterId, candidate.masterId),
                  ),
                )
                .for('update')
              if (tracking?.checkedOutBy && tracking.checkedOutBy !== userId) {
                throw new ResourceLockedError(
                  'Item',
                  'already checked out by another user',
                  {
                    branchId: candidate.branchId,
                    itemMasterId: candidate.masterId,
                    itemId: source.id,
                    itemNumber: source.itemNumber,
                  },
                )
              }
              if (!tracking) await assertBranchAcceptsNewItems(branch, tx)
              prepared.push({
                candidate,
                source,
                alreadyHeld: tracking?.checkedOutBy === userId,
              })
            }

            const checkouts: Array<AssemblyCheckout> = []
            const deferred = new Set<string>()
            for (const { candidate, source, alreadyHeld } of prepared) {
              if (!alreadyHeld) {
                await CheckoutService.ensureRevisionWorkingCopyInTx(
                  tx,
                  source,
                  candidate.branchId,
                  userId,
                  deferred,
                )
              }
              const result = await CheckoutService.acquireCheckoutInTx(
                tx,
                {
                  branchId: candidate.branchId,
                  itemMasterId: candidate.masterId,
                },
                userId,
                source.id,
              )
              const itemId = result.row.currentItemId
              if (!itemId)
                throw new InternalError('Checkout has no working item')
              const checkout = {
                ...candidate,
                itemId,
                branchItemId: result.row.id,
              }
              if (result.status === 'alreadyHeld') {
                checkouts.push({ ...checkout, status: 'alreadyHeld' })
                continue
              }
              if (result.createdTracking) {
                await ChangeOrderService.registerBranchChange(
                  candidate.branchId,
                  candidate.masterId,
                  source.id,
                  userId,
                  tx,
                )
              }
              const checkoutGeneration = result.row.checkoutGeneration
              if (!checkoutGeneration) {
                throw new InternalError('New checkout has no generation')
              }
              checkouts.push({
                ...checkout,
                status: 'acquired',
                checkoutGeneration,
              })
            }
            return { plan, checkouts, deferred }
          },
          { isolationLevel: 'serializable' },
        ),
      3,
      ['40001', '40P01'],
    )
    if (committed.deferred.size > 0) {
      ThreadCacheService.invalidateForItemsSoon([...committed.deferred])
    }
    return { plan: committed.plan, checkouts: committed.checkouts }
  }
}
