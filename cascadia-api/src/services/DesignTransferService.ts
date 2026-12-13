// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { db } from '../db'
import { notDeleted } from '../db/filters'
import {
  branchItems,
  branches,
  cadCheckinSessions,
  changeOrderAffectedItems,
  designCrossReferences,
  designs,
  itemRelationships,
  items,
  lifecycleInstances,
  vaultFiles,
} from '../db/schema'
import {
  BranchProtectionError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../errors'
import { asPostgresError, isUniqueViolation } from '../errors/pg'
import { canEditOnMain } from '../items/branch-protection'
import { BranchService } from './BranchService'
import { CommitService } from './CommitService'
import { LifecycleService } from './LifecycleService'
import { ThreadCacheService } from './ThreadCacheService'
import { VersionResolver } from './VersionResolver'
import { isAssemblyChildRelationship } from './bom-lock'
import type { TransactionClient } from '../db'

interface TransferInput {
  targetDesignId: string
  expectedSourceDesignId: string
}

export class DesignTransferService {
  static async movePart(id: string, input: TransferInput, userId: string) {
    const { expectedSourceDesignId: sourceId, targetDesignId: targetId } = input
    if (sourceId === targetId)
      throw new ValidationError('Choose a different target Design')
    const { requireDesignAccess, requireItemAccess } =
      await import('../auth/access')

    try {
      const { result, affectedIds } = await db.transaction(async (tx) => {
        const designIds = [sourceId, targetId].sort()
        const mainByDesign = new Map<string, typeof branches.$inferSelect>()
        const designRows = await tx
          .select()
          .from(designs)
          .where(inArray(designs.id, designIds))
          .orderBy(asc(designs.id))
          .for('share')
        for (const designId of designIds) {
          await requireDesignAccess(userId, designId, tx)
          const design = designRows.find((row) => row.id === designId)
          if (!design || design.isArchived)
            throw new ConflictError('Both Designs must be active')
          const main = await BranchService.getMainBranch(designId, tx)
          if (!main)
            throw new BranchProtectionError(
              'Both Designs need an editable main branch',
            )
          mainByDesign.set(designId, main)
        }
        if (designRows[0]?.programId !== designRows[1]?.programId) {
          throw new ConflictError(
            'Transfers across Programs require historical access separation',
          )
        }

        const source = mainByDesign.get(sourceId)!
        const target = mainByDesign.get(targetId)!
        const initial = await this.readPlan(tx, id, input, userId)
        // Follow checkout's branch-before-item lock order, including branches
        // with existing tracking. Lock relationship endpoints in UUID order.
        const branchIds = new Set([
          source.id,
          target.id,
          ...initial.tracking.map((row) => row.branchId),
        ])
        for (const branchId of [...branchIds].sort()) {
          const locked = await BranchService.getByIdForUpdate(branchId, tx)
          if (!locked)
            throw new ConflictError(
              'A branch changed during transfer. Refresh and retry.',
            )
          const main = [source, target].find((branch) => branch.id === branchId)
          if (!main) continue
          if (
            locked.branchType !== 'main' ||
            locked.designId !== main.designId ||
            locked.isLocked ||
            locked.isArchived
          ) {
            throw new BranchProtectionError(
              'Both Designs need an editable main branch',
            )
          }
          if (locked.headCommitId !== main.headCommitId) {
            throw new ConflictError(
              'A main branch changed during transfer. Refresh and retry.',
            )
          }
        }
        await tx
          .select({ id: items.id })
          .from(items)
          .where(inArray(items.id, initial.affectedIds))
          .orderBy(asc(items.id))
          .for('update')

        // Some dependencies have no FK to the master. Freeze their writers
        // briefly and fail fast if another transaction is already writing.
        await tx.execute(sql`LOCK TABLE ${branchItems}, ${cadCheckinSessions},
          ${changeOrderAffectedItems}, ${designCrossReferences}, ${itemRelationships},
          ${vaultFiles} IN SHARE ROW EXCLUSIVE MODE NOWAIT`)
        const plan = await this.readPlan(tx, id, input, userId)
        if (JSON.stringify(plan) !== JSON.stringify(initial)) {
          throw new ConflictError(
            'The transfer dependencies changed. Refresh and retry.',
          )
        }
        await this.assertEligible(tx, plan, source, target)

        const movedIds = new Set(plan.versions.map((version) => version.id))
        const bomEdges = plan.relationships.filter((edge) =>
          isAssemblyChildRelationship(edge.relationshipType),
        )
        const relatedIds = new Set(
          bomEdges.flatMap((edge) => [edge.sourceId, edge.targetId]),
        )
        for (const relatedId of relatedIds) {
          if (!movedIds.has(relatedId)) {
            await requireItemAccess(userId, relatedId, tx)
          }
        }

        const designChange = {
          fieldName: 'designId',
          fieldCategory: 'core' as const,
          oldValue: sourceId,
          newValue: targetId,
        }
        const exit = await CommitService.create(
          {
            branchId: source.id,
            message: `Moved Part ${plan.part.itemNumber} to Design ${targetId}`,
            itemChanges: [
              {
                itemId: id,
                changeType: 'deleted',
                fieldChanges: [
                  designChange,
                  {
                    fieldName: 'filePlacementSnapshot',
                    fieldCategory: 'core',
                    oldValue: null,
                    newValue: true,
                  },
                ],
              },
            ],
          },
          userId,
          tx,
        )
        const entry = await CommitService.create(
          {
            branchId: target.id,
            message: `Moved Part ${plan.part.itemNumber} from Design ${sourceId}`,
            itemChanges: [
              {
                itemId: id,
                changeType: 'added',
                fieldChanges: [
                  designChange,
                  {
                    fieldName: 'transferSourceCommitId',
                    fieldCategory: 'core',
                    oldValue: null,
                    newValue: exit.id,
                  },
                ],
              },
            ],
          },
          userId,
          tx,
        )

        if (plan.files.length > 0) {
          const { FileService } = await import('../vault/services/FileService')
          await FileService.transferFilePlacements(tx, plan.files, {
            sourceMainBranchId: source.id,
            destinationMainBranchId: target.id,
            sourceExitCommitId: exit.id,
          })
        }

        // Keep the source tracking id for historical CAD sessions. The
        // source's tombstone is branch membership, never a soft-deleted Part.
        await tx
          .update(branchItems)
          .set({ changeType: 'deleted' })
          .where(
            and(
              eq(branchItems.branchId, source.id),
              eq(branchItems.itemMasterId, plan.part.masterId),
            ),
          )
        await tx
          .insert(branchItems)
          .values({
            branchId: target.id,
            itemMasterId: plan.part.masterId,
            currentItemId: id,
            baseItemId: id,
          })
          .onConflictDoUpdate({
            target: [branchItems.branchId, branchItems.itemMasterId],
            set: { currentItemId: id, baseItemId: id, changeType: null },
          })
        await tx
          .update(items)
          .set({ designId: targetId })
          .where(
            inArray(
              items.id,
              plan.versions.map((version) => version.id),
            ),
          )
        await tx
          .update(items)
          .set({
            commitId: entry.id,
            modifiedBy: userId,
            modifiedAt: new Date(),
          })
          .where(eq(items.id, id))
        for (const edge of bomEdges) {
          const moveSource =
            movedIds.has(edge.sourceId) && edge.sourceDesignId !== null
          const moveTarget =
            movedIds.has(edge.targetId) && edge.targetDesignId !== null
          if (!moveSource && !moveTarget) continue
          await tx
            .update(itemRelationships)
            .set({
              sourceDesignId: moveSource ? targetId : edge.sourceDesignId,
              targetDesignId: moveTarget ? targetId : edge.targetDesignId,
            })
            .where(eq(itemRelationships.id, edge.id))
        }
        return {
          result: {
            id,
            masterId: plan.part.masterId,
            designId: targetId,
            commitId: entry.id,
          },
          affectedIds: plan.affectedIds,
        }
      })
      ThreadCacheService.invalidateForItemsSoon(affectedIds)
      return result
    } catch (error) {
      if (asPostgresError(error)?.code === '55P03') {
        throw new ConflictError(
          'Another operation is changing transfer dependencies. Refresh and retry.',
        )
      }
      if (isUniqueViolation(error, { table: 'items' })) {
        throw new ConflictError(
          'The target Design already has this part number and revision',
        )
      }
      throw error
    }
  }

  private static async readPlan(
    tx: TransactionClient,
    id: string,
    input: TransferInput,
    userId: string,
  ) {
    const [part] = await tx
      .select()
      .from(items)
      .where(and(eq(items.id, id), eq(items.itemType, 'Part'), notDeleted()))
    if (!part) throw new NotFoundError('Part', id)
    if (part.designId !== input.expectedSourceDesignId) {
      if (part.designId) {
        const { requireDesignAccess } = await import('../auth/access')
        await requireDesignAccess(userId, part.designId, tx)
      }
      throw new ConflictError(
        'The source Design changed. Refresh the part and try again.',
      )
    }
    const versions = await tx
      .select()
      .from(items)
      .where(eq(items.masterId, part.masterId))
      .orderBy(asc(items.id))
    const versionIds = versions.map((version) => version.id)
    const tracking = await tx
      .select({
        id: branchItems.id,
        branchId: branchItems.branchId,
        currentItemId: branchItems.currentItemId,
        baseItemId: branchItems.baseItemId,
        checkedOutBy: branchItems.checkedOutBy,
        generation: branchItems.checkoutGeneration,
        changeType: branchItems.changeType,
        archived: branches.isArchived,
      })
      .from(branchItems)
      .innerJoin(branches, eq(branchItems.branchId, branches.id))
      .where(eq(branchItems.itemMasterId, part.masterId))
      .orderBy(asc(branchItems.id))
    const files = await tx
      .select({
        id: vaultFiles.id,
        branchId: vaultFiles.branchId,
        checkedOut: vaultFiles.isCheckedOut,
        checkedOutBy: vaultFiles.checkedOutBy,
      })
      .from(vaultFiles)
      .where(inArray(vaultFiles.itemId, versionIds))
      .orderBy(asc(vaultFiles.id))
    const relationships = await tx
      .select()
      .from(itemRelationships)
      .where(
        or(
          inArray(itemRelationships.sourceId, versionIds),
          inArray(itemRelationships.targetId, versionIds),
        ),
      )
      .orderBy(asc(itemRelationships.id))
    const affectedIds = [
      ...new Set([
        ...versionIds,
        ...relationships.flatMap((edge) => [edge.sourceId, edge.targetId]),
      ]),
    ].sort()
    return { part, versions, tracking, files, relationships, affectedIds }
  }

  private static async assertEligible(
    tx: TransactionClient,
    plan: Awaited<ReturnType<typeof DesignTransferService.readPlan>>,
    source: typeof branches.$inferSelect,
    target: typeof branches.$inferSelect,
  ) {
    const { part, versions, tracking, files, relationships } = plan
    if (
      !part.isCurrent ||
      versions.some(
        (version) =>
          version.designId !== source.designId ||
          /^-[0-9a-f]{8}$/.test(version.revision),
      )
    ) {
      throw new ConflictError(
        'Move the current part after resolving its branch working copies',
      )
    }
    if (await LifecycleService.isReleasedFamilyState('Part', part.state, tx)) {
      throw new BranchProtectionError(
        'Released parts require an ECO to change Design',
      )
    }
    const sourceVersion = await VersionResolver.getReleasedVersion(
      part.masterId,
      source.designId,
      tx,
    )
    if (sourceVersion && sourceVersion.id !== part.id) {
      throw new ConflictError(
        'The source main now resolves a different part version',
      )
    }
    for (const branch of [source, target]) {
      const decision = await canEditOnMain(
        {
          designId: branch.designId,
          itemType: 'Part',
          state: part.state,
          masterId: branch.id === source.id ? part.masterId : undefined,
        },
        tx,
      )
      if (!decision.allowed) {
        throw new BranchProtectionError(
          decision.reason ?? 'The Design main branch is protected',
        )
      }
    }
    if (
      versions.some((version) => version.lockedBy) ||
      tracking.some((row) => row.checkedOutBy) ||
      files.some((file) => file.checkedOut || file.checkedOutBy)
    ) {
      throw new ConflictError(
        'Check in the part and its files before moving it',
      )
    }
    if (
      tracking.some((row) => {
        if (row.branchId === source.id)
          return row.changeType === 'deleted' || row.currentItemId !== part.id
        if (row.branchId === target.id) return row.changeType !== 'deleted'
        return !row.archived
      })
    ) {
      throw new ConflictError(
        'Resolve outstanding branch work before moving the part',
      )
    }
    if (
      files.some(
        (file) => file.branchId !== null && file.branchId !== source.id,
      )
    ) {
      throw new ConflictError(
        'Check in or resolve files that belong only to a working branch before moving the part',
      )
    }

    const versionIds = versions.map((version) => version.id)
    const scope = [{ plmItemMasterId: part.masterId }]
    const [session] = await tx
      .select({ id: cadCheckinSessions.id })
      .from(cadCheckinSessions)
      .where(
        and(
          inArray(cadCheckinSessions.status, [
            'preparing',
            'prepared',
            'finalizing',
          ]),
          or(
            eq(cadCheckinSessions.rootItemMasterId, part.masterId),
            sql`${cadCheckinSessions.manifest}->'occurrences' @> ${JSON.stringify(scope)}::jsonb`,
            sql`${cadCheckinSessions.manifest}->'files' @> ${JSON.stringify(scope)}::jsonb`,
          ),
        ),
      )
      .limit(1)
    if (session)
      throw new ConflictError(
        'Finish or abort the active CAD Check-in session before moving the part',
      )

    const [eco] = await tx
      .select({ id: changeOrderAffectedItems.id })
      .from(changeOrderAffectedItems)
      .leftJoin(
        lifecycleInstances,
        eq(lifecycleInstances.itemId, changeOrderAffectedItems.changeOrderId),
      )
      .where(
        and(
          isNull(lifecycleInstances.completedAt),
          or(
            eq(changeOrderAffectedItems.affectedItemMasterId, part.masterId),
            inArray(changeOrderAffectedItems.affectedItemId, versionIds),
            inArray(changeOrderAffectedItems.workingCopyId, versionIds),
            inArray(changeOrderAffectedItems.replacementItemId, versionIds),
          ),
        ),
      )
      .limit(1)
    if (eco)
      throw new ConflictError('The part is still in scope of an unfinished ECO')

    const [reference] = await tx
      .select({ id: designCrossReferences.id })
      .from(designCrossReferences)
      .where(inArray(designCrossReferences.referencedItemId, versionIds))
      .limit(1)
    if (reference)
      throw new ConflictError(
        'Explicit cross-Design references must be reconciled before transfer',
      )

    const [collision] = await tx
      .select({ id: items.id })
      .from(items)
      .where(
        and(
          eq(items.designId, target.designId),
          ne(items.masterId, part.masterId),
          eq(items.itemType, 'Part'),
          or(
            ...versions.map((version) =>
              and(
                eq(items.itemNumber, version.itemNumber),
                eq(items.revision, version.revision),
              ),
            ),
          ),
        ),
      )
      .limit(1)
    if (collision)
      throw new ConflictError(
        'The target Design already has this part number and revision',
      )

    const moved = new Set(versionIds)
    for (const edge of relationships) {
      if (isAssemblyChildRelationship(edge.relationshipType)) continue
      if (
        (moved.has(edge.sourceId) && edge.sourceDesignId) ||
        (moved.has(edge.targetId) && edge.targetDesignId)
      ) {
        throw new ConflictError(
          'A Design-scoped relationship needs explicit reconciliation before transfer',
        )
      }
    }
  }
}
