// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { randomUUID } from 'node:crypto'
import { and, eq, inArray, lt, or, sql } from 'drizzle-orm'
import {
  buildCadBomManifest,
  diffCadBomLines,
} from '@cascadia/commons/vault/cad-checkin-diff'
import { cadCheckinManifestSchema } from '@cascadia/commons/vault/cad-checkin'
import type { CadCheckinManifest } from '@cascadia/commons/vault/cad-checkin'
import type { CadBomLine } from '@cascadia/commons/vault/cad-checkin-diff'
import type { FileUploadMetadata } from '@/vault/storage'
import type { TransactionClient } from '@/db'
import { db } from '@/db'
import {
  assertCheckoutGeneration,
  checkoutFence,
  nextCheckoutGeneration,
} from '@/services/checkout-locks'
import {
  branchItems,
  cadCheckinSessions,
  cadCheckinUploads,
  itemRelationships,
  items,
  vaultFiles,
} from '@/db/schema'
import {
  ConflictError,
  FileTooLargeError,
  NotFoundError,
  ValidationError,
} from '@/errors'
import { requireBranchAccess, requireFileAccess } from '@/auth/access'
import {
  requireFileMutation,
  requireItemFileMutation,
  requireUploadBranchContext,
} from '@/vault/file-mutation-policy'
import { FileService } from '@/vault/services/FileService'
import { ItemService } from '@/items/services/ItemService'
import { BranchService } from '@/services/BranchService'
import { CheckoutService } from '@/services/CheckoutService'
import { CommitService } from '@/services/CommitService'
import { VersionResolver } from '@/services/VersionResolver'
import { generateFileHash } from '@/vault/utils'

const MAX_CAD_FILE_BYTES = 100 * 1024 * 1024
const SESSION_TTL_MS = 2 * 60 * 60 * 1000

interface PlannedFile {
  clientFileId: string
  action: 'reuse' | 'upload'
  itemId: string
  targetFileId: string
  baseFileId?: string
  baseFileVersion?: number
  lockAcquiredBySession?: boolean
  generation?: string
}

interface PlannedDeletion {
  fileId: string
  fileVersion: number
  itemId: string
}

interface StoredFilePlan {
  files: Array<PlannedFile>
  deletedFiles: Array<PlannedDeletion>
  bomParentMasterIds: Array<string>
  bomBefore: Array<CadBomLine>
  bomAfter: Array<CadBomLine>
  bomChanges: ReturnType<typeof diffCadBomLines>
}

interface SessionRow {
  checkoutId: string
  rootCheckoutGeneration: string | null
  attemptGeneration: string | null
  id: string
  branchId: string
  rootItemId: string
  rootItemMasterId: string
  baseCommitId: string | null
  createdBy: string
  status: string
  manifest: unknown
  filePlan: unknown
  expiresAt: Date
  createdAt: Date
  updatedAt: Date
  finalCommitId: string | null
}

function asManifest(value: unknown): CadCheckinManifest {
  return cadCheckinManifestSchema.parse(value)
}

function assertSessionLive(
  session: SessionRow,
  userId: string,
  allowExpired = false,
): void {
  if (session.createdBy !== userId) {
    throw new NotFoundError('CAD check-in session', session.id)
  }
  if (session.status === 'finalized') return
  if (session.status !== 'prepared' && session.status !== 'finalizing') {
    throw new ConflictError('CAD check-in session is no longer active')
  }
  if (
    session.status === 'finalizing' &&
    session.updatedAt.getTime() > Date.now() - 30 * 60 * 1000
  ) {
    throw new ConflictError(
      'This CAD check-in session is already being finalized',
    )
  }
  if (!allowExpired && session.expiresAt.getTime() <= Date.now()) {
    throw new ConflictError(
      'CAD check-in session has expired; prepare a new session',
    )
  }
}

async function getSession(
  sessionId: string,
  userId: string,
): Promise<SessionRow> {
  const [session] = await db
    .select()
    .from(cadCheckinSessions)
    .where(eq(cadCheckinSessions.id, sessionId))
    .limit(1)
  if (!session || session.createdBy !== userId) {
    throw new NotFoundError('CAD check-in session', sessionId)
  }
  return session
}

function activeOccurrenceIds(manifest: CadCheckinManifest): Set<string> {
  const byId = new Map(
    manifest.occurrences.map(
      (occurrence) => [occurrence.occurrenceId, occurrence] as const,
    ),
  )
  const cache = new Map<string, boolean>()
  const active = (id: string): boolean => {
    const known = cache.get(id)
    if (known !== undefined) return known
    const chain: Array<string> = []
    let current = byId.get(id)
    let result = true
    while (current) {
      const cached = cache.get(current.occurrenceId)
      if (cached !== undefined) {
        result = cached
        break
      }
      chain.push(current.occurrenceId)
      if (current.suppressed) {
        result = false
        break
      }
      if (current.parentOccurrenceId === null) break
      current = byId.get(current.parentOccurrenceId)
    }
    for (const occurrenceId of chain) cache.set(occurrenceId, result)
    return result
  }
  for (const occurrence of manifest.occurrences) active(occurrence.occurrenceId)
  return new Set(
    [...cache.entries()].filter(([, value]) => value).map(([id]) => id),
  )
}

function bomParentMasters(manifest: CadCheckinManifest): Array<string> {
  const active = activeOccurrenceIds(manifest)
  const masters = new Set<string>()
  if (
    manifest.rootBomState === undefined ||
    manifest.rootBomState === 'assembly_complete'
  ) {
    masters.add(manifest.checkout.rootItemMasterId)
  }
  for (const occurrence of manifest.occurrences) {
    if (
      active.has(occurrence.occurrenceId) &&
      occurrence.plmItemMasterId &&
      (occurrence.bomState === undefined ||
        occurrence.bomState === 'assembly_complete')
    ) {
      masters.add(occurrence.plmItemMasterId)
    }
  }
  return [...masters].sort()
}

function refuseBomWrites(changes: ReturnType<typeof diffCadBomLines>): void {
  if (changes.length > 0) {
    throw new ConflictError(
      'CAD check-in cannot modify BOM in this release. ' +
        'Completeness must be declared explicitly and BOM writes require server support. ' +
        'Update the BOM separately before retrying.',
    )
  }
}

async function resolveBranchItems(
  masterIds: Array<string>,
  branchId: string,
): Promise<Map<string, typeof items.$inferSelect>> {
  const branchResult = await VersionResolver.getBranchItems(branchId)
  const byMaster = new Map(
    branchResult.items.map((item) => [item.masterId, item] as const),
  )
  const resolved = new Map<string, typeof items.$inferSelect>()
  for (const masterId of masterIds) {
    const item = byMaster.get(masterId)
    if (!item) {
      throw new ConflictError(
        'A CAD manifest item is no longer present on the checked-out branch',
        { itemMasterId: masterId, branchId },
      )
    }
    resolved.set(masterId, item)
  }
  return resolved
}

async function hasAppliedFileWrite(
  sessionId: string,
  plan: StoredFilePlan,
): Promise<boolean> {
  const uploads = await db
    .select()
    .from(cadCheckinUploads)
    .where(eq(cadCheckinUploads.sessionId, sessionId))
  if (uploads.some((upload) => upload.appliedFileId)) return true

  const targetIds = plan.files
    .filter((file) => file.action === 'upload')
    .map((file) => file.targetFileId)
  if (targetIds.length === 0) return false
  const rows = await db
    .select({ id: vaultFiles.id })
    .from(vaultFiles)
    .where(inArray(vaultFiles.id, targetIds))
    .limit(1)
  return rows.length > 0
}

async function currentBomForParents(
  parentItems: Map<string, typeof items.$inferSelect>,
  branchId: string,
): Promise<Array<CadBomLine>> {
  const parents = [...parentItems.values()]
  if (parents.length === 0) return []

  const parentById = new Map(parents.map((item) => [item.id, item] as const))
  const parentIds = parents.map((item) => item.id)
  const relationships = await db
    .select()
    .from(itemRelationships)
    .where(
      and(
        inArray(itemRelationships.sourceId, parentIds),
        eq(itemRelationships.relationshipType, 'BOM'),
      ),
    )
  if (relationships.length === 0) return []

  const originalTargetIds = [
    ...new Set(relationships.map((relationship) => relationship.targetId)),
  ]
  const originalTargets = await db
    .select({
      id: items.id,
      masterId: items.masterId,
      isDeleted: items.isDeleted,
    })
    .from(items)
    .where(inArray(items.id, originalTargetIds))
  const targetById = new Map(
    originalTargets
      .filter((item) => !item.isDeleted)
      .map((item) => [item.id, item] as const),
  )
  const targetMasterIds = [
    ...new Set([...targetById.values()].map((item) => item.masterId)),
  ]

  const branchTargets =
    targetMasterIds.length > 0
      ? await db
          .select({
            itemMasterId: branchItems.itemMasterId,
            currentItemId: branchItems.currentItemId,
          })
          .from(branchItems)
          .where(
            and(
              eq(branchItems.branchId, branchId),
              inArray(branchItems.itemMasterId, targetMasterIds),
            ),
          )
      : []
  const branchTargetByMaster = new Map(
    branchTargets
      .filter((row) => row.currentItemId)
      .map((row) => [row.itemMasterId, row.currentItemId!] as const),
  )

  const designIds = [
    ...new Set(
      parents
        .map((parent) => parent.designId)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const mainBranches = await Promise.all(
    designIds.map(async (designId) => ({
      designId,
      branch: await BranchService.getMainBranch(designId),
    })),
  )
  const mainBranchByDesign = new Map(
    mainBranches
      .filter((row) => row.branch)
      .map((row) => [row.designId, row.branch!] as const),
  )
  const mainBranchIds = [
    ...new Set([...mainBranchByDesign.values()].map((branch) => branch.id)),
  ]
  const parentMasterIds = [...new Set(parents.map((parent) => parent.masterId))]
  const mainParentRows =
    mainBranchIds.length > 0
      ? await db
          .select({
            branchId: branchItems.branchId,
            itemMasterId: branchItems.itemMasterId,
            currentItemId: branchItems.currentItemId,
          })
          .from(branchItems)
          .where(
            and(
              inArray(branchItems.branchId, mainBranchIds),
              inArray(branchItems.itemMasterId, parentMasterIds),
            ),
          )
      : []
  const mainParentByKey = new Map(
    mainParentRows
      .filter((row) => row.currentItemId)
      .map(
        (row) =>
          [row.branchId + ':' + row.itemMasterId, row.currentItemId!] as const,
      ),
  )

  const resolved = relationships
    .map((relationship) => {
      const parent = parentById.get(relationship.sourceId)
      if (!parent) return null
      const mainBranch = parent.designId
        ? mainBranchByDesign.get(parent.designId)
        : undefined
      const mainItemId = mainBranch
        ? mainParentByKey.get(mainBranch.id + ':' + parent.masterId)
        : undefined
      const hasBranchSource =
        Boolean(mainBranch) &&
        branchId !== mainBranch!.id &&
        Boolean(mainItemId) &&
        mainItemId !== parent.id
      const targetMasterId = targetById.get(relationship.targetId)?.masterId
      const branchTargetId = targetMasterId
        ? branchTargetByMaster.get(targetMasterId)
        : undefined
      return {
        relationship,
        parent,
        targetId: hasBranchSource
          ? (branchTargetId ?? relationship.targetId)
          : relationship.targetId,
      }
    })
    .filter(
      (
        row,
      ): row is {
        relationship: (typeof relationships)[number]
        parent: (typeof parents)[number]
        targetId: string
      } => row !== null,
    )

  const resolvedTargetIds = [...new Set(resolved.map((row) => row.targetId))]
  const resolvedTargets = await db
    .select({
      id: items.id,
      masterId: items.masterId,
      isDeleted: items.isDeleted,
    })
    .from(items)
    .where(inArray(items.id, resolvedTargetIds))
  const resolvedTargetById = new Map(
    resolvedTargets
      .filter((item) => !item.isDeleted)
      .map((item) => [item.id, item] as const),
  )

  return resolved.flatMap(({ relationship, parent, targetId }) => {
    const target = resolvedTargetById.get(targetId)
    if (!target) return []
    return [
      {
        parentMasterId: parent.masterId,
        childMasterId: target.masterId,
        referenceDesignator: relationship.referenceDesignator ?? null,
        option: relationship.option ?? null,
        targetMakeCode: relationship.targetMakeCode ?? null,
        quantity: Number(relationship.quantity ?? '1'),
        findNumber: relationship.findNumber ?? null,
      },
    ]
  })
}
async function validateCheckout(
  request: Request,
  userId: string,
  manifest: CadCheckinManifest,
) {
  const { branch } = await requireBranchAccess(
    userId,
    manifest.checkout.branchId,
  )
  assertCadWorkingBranch(branch)
  if (branch.isArchived || branch.isLocked) {
    throw new ConflictError('The CAD check-in branch is locked or archived')
  }

  const [checkout] = await db
    .select()
    .from(branchItems)
    .where(eq(branchItems.id, manifest.checkout.checkoutId))
    .limit(1)

  if (
    !checkout ||
    checkout.branchId !== branch.id ||
    checkout.itemMasterId !== manifest.checkout.rootItemMasterId ||
    checkout.currentItemId !== manifest.checkout.rootItemId ||
    checkout.checkedOutBy !== userId
  ) {
    throw new ConflictError(
      'The manifest does not match an active checkout owned by this user',
    )
  }

  if (
    manifest.checkout.baseCommitId &&
    manifest.checkout.baseCommitId !== branch.headCommitId
  ) {
    throw new ConflictError(
      'The branch HEAD changed after the CAD document was checked out',
      {
        expectedBaseCommitId: manifest.checkout.baseCommitId,
        actualHeadCommitId: branch.headCommitId,
      },
    )
  }

  const root = await ItemService.findById(manifest.checkout.rootItemId)
  if (
    !root ||
    root.masterId !== manifest.checkout.rootItemMasterId ||
    root.itemType !== 'Part'
  ) {
    throw new ConflictError(
      'The checked-out root item no longer matches the manifest',
    )
  }
  assertCheckoutGeneration(
    checkout.checkoutGeneration,
    manifest.checkout.checkoutGeneration,
  )
  await requireItemFileMutation(request, root.id, userId)

  return { branch, checkout, root }
}

function assertCadWorkingBranch(branch: { branchType: string }): void {
  if (branch.branchType === 'main') {
    throw new ConflictError(
      'CAD check-in requires a working branch; main is not supported',
    )
  }
}

async function lockCadRoot(
  tx: TransactionClient,
  session: {
    checkoutId: string
    branchId: string
    rootItemId: string
    rootCheckoutGeneration: string | null
    createdBy: string
  },
) {
  if (!session.rootCheckoutGeneration) {
    throw new ConflictError(
      'This CAD session must be prepared with a checkout generation',
    )
  }
  const branch = await BranchService.getByIdForUpdate(session.branchId, tx)
  if (
    !branch ||
    branch.branchType === 'main' ||
    branch.isLocked ||
    branch.isArchived
  ) {
    throw new ConflictError('The CAD check-in branch is no longer editable')
  }
  const [root] = await tx
    .select({ id: branchItems.id })
    .from(branchItems)
    .where(
      and(
        eq(branchItems.id, session.checkoutId),
        eq(branchItems.branchId, session.branchId),
        eq(branchItems.currentItemId, session.rootItemId),
        eq(branchItems.checkedOutBy, session.createdBy),
        checkoutFence(
          branchItems.checkoutGeneration,
          session.rootCheckoutGeneration,
        ),
      ),
    )
    .for('update')
  if (!root) throw new ConflictError('The CAD root checkout generation changed')
}

async function lockCadSession(
  tx: TransactionClient,
  session: SessionRow,
  status: 'prepared' | 'finalizing',
  allowExpired = false,
) {
  await lockCadRoot(tx, session)
  const [row] = await tx
    .select({ id: cadCheckinSessions.id })
    .from(cadCheckinSessions)
    .where(
      and(
        eq(cadCheckinSessions.id, session.id),
        eq(cadCheckinSessions.status, status),
        checkoutFence(
          cadCheckinSessions.attemptGeneration,
          session.attemptGeneration,
        ),
        status === 'prepared' && !allowExpired
          ? sql`${cadCheckinSessions.expiresAt} > clock_timestamp()`
          : undefined,
      ),
    )
    .for('update')
  if (!row)
    throw new ConflictError('The CAD session or finalize attempt changed')
}
async function hasAppliedContent(
  session: SessionRow,
  plan: StoredFilePlan,
): Promise<boolean> {
  if (await hasAppliedFileWrite(session.id, plan)) return true

  for (const deletion of plan.deletedFiles) {
    const file = await FileService.getFileMetadata(deletion.fileId)
    if (file?.deletedAt) return true
  }

  if (plan.bomChanges.length === 0) return false
  const parents = await resolveBranchItems(
    plan.bomParentMasterIds,
    session.branchId,
  )
  const current = await currentBomForParents(parents, session.branchId)
  return (
    diffCadBomLines(current, plan.bomAfter).length === 0 &&
    diffCadBomLines(current, plan.bomBefore).length > 0
  )
}

export class CadCheckinService {
  /**
   * Reap a bounded number of expired prepared sessions on incoming prepare
   * traffic. This releases only file locks acquired by the abandoned session.
   */
  private static async cleanupExpiredSessions(): Promise<void> {
    const expired = await db
      .select()
      .from(cadCheckinSessions)
      .where(
        and(
          lt(cadCheckinSessions.expiresAt, new Date()),
          or(
            inArray(cadCheckinSessions.status, ['preparing', 'prepared']),
            and(
              eq(cadCheckinSessions.status, 'finalizing'),
              lt(
                cadCheckinSessions.updatedAt,
                new Date(Date.now() - 30 * 60 * 1000),
              ),
            ),
          ),
        ),
      )
      .limit(25)
    if (expired.length === 0) return

    const storage = await FileService.getStorage()
    for (const session of expired) {
      const [claimed] = await db
        .update(cadCheckinSessions)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(
          and(
            eq(cadCheckinSessions.id, session.id),
            checkoutFence(
              cadCheckinSessions.attemptGeneration,
              session.attemptGeneration,
            ),
            lt(cadCheckinSessions.expiresAt, new Date()),
            or(
              inArray(cadCheckinSessions.status, ['preparing', 'prepared']),
              and(
                eq(cadCheckinSessions.status, 'finalizing'),
                lt(
                  cadCheckinSessions.updatedAt,
                  new Date(Date.now() - 30 * 60 * 1000),
                ),
              ),
            ),
          ),
        )
        .returning()
      if (!claimed) continue

      const plan = claimed.filePlan as StoredFilePlan
      const uploads = await db
        .select()
        .from(cadCheckinUploads)
        .where(eq(cadCheckinUploads.sessionId, session.id))
      // A partial finalize must remain resumable even after its nominal TTL.
      let hasApplied = false
      try {
        hasApplied = await hasAppliedContent(session, plan)
      } catch {
        // If the branch cannot be inspected safely, leave the session resumable.
        await db
          .update(cadCheckinSessions)
          .set({ status: 'prepared', updatedAt: new Date() })
          .where(eq(cadCheckinSessions.id, session.id))
        continue
      }
      if (hasApplied) {
        await db
          .update(cadCheckinSessions)
          .set({ status: 'prepared', updatedAt: new Date() })
          .where(eq(cadCheckinSessions.id, session.id))
        continue
      }
      await Promise.all(
        uploads.map((upload) =>
          storage.delete(upload.storagePath).catch(() => undefined),
        ),
      )
      await Promise.all(
        plan.files
          .filter(
            (file) =>
              file.lockAcquiredBySession && file.baseFileId && file.generation,
          )
          .map((file) =>
            FileService.checkInFile(
              file.baseFileId!,
              session.createdBy,
              undefined,
              undefined,
              { generation: file.generation },
            ).catch(() => null),
          ),
      )
    }
  }

  /**
   * Validate a complete CAD manifest, reserve changed base files, and return
   * a server-owned file/BOM plan. No uploaded bytes are accepted in this phase.
   */
  static async prepare(request: Request, userId: string, input: unknown) {
    const manifest = cadCheckinManifestSchema.parse(input)
    const { branch, checkout } = await validateCheckout(
      request,
      userId,
      manifest,
    )

    const scopeMasterIds = new Set([
      manifest.checkout.rootItemMasterId,
      ...manifest.occurrences.flatMap((occurrence) =>
        occurrence.plmItemMasterId ? [occurrence.plmItemMasterId] : [],
      ),
    ])
    const plannedFiles: Array<PlannedFile> = []
    const acquiredLocks: Array<{ fileId: string; generation: string }> = []
    const now = new Date()
    let reservedSessionId: string | undefined

    try {
      const scopeItems = await resolveBranchItems(
        [...scopeMasterIds],
        branch.id,
      )
      const parentMasterIds = bomParentMasters(manifest)
      const parentItems = new Map(
        parentMasterIds.map((masterId) => [
          masterId,
          scopeItems.get(masterId)!,
        ]),
      )
      for (const occurrence of manifest.occurrences) {
        if (!occurrence.plmItemMasterId) continue
        const mapped = scopeItems.get(occurrence.plmItemMasterId)
        if (!mapped || mapped.itemType !== 'Part') {
          throw new ValidationError(
            'Every CAD occurrence mapping must resolve to a Part',
            [{ field: 'occurrences', message: occurrence.occurrenceId }],
          )
        }
      }

      const proposed = buildCadBomManifest(manifest)
      const current = await currentBomForParents(parentItems, branch.id)
      const proposedBom = proposed.lines.filter((line) =>
        parentItems.has(line.parentMasterId),
      )
      const bomChanges = diffCadBomLines(current, proposedBom)
      refuseBomWrites(bomChanges)

      const plannedDeletions: Array<PlannedDeletion> = []
      for (const deleted of manifest.deletedFiles) {
        const file = await FileService.getFileMetadata(deleted.fileId)
        if (
          !file ||
          file.deletedAt ||
          !file.isLatestVersion ||
          file.fileVersion !== deleted.fileVersion
        ) {
          throw new ConflictError(
            'An explicitly deleted file is no longer the current File Version',
            { fileId: deleted.fileId },
          )
        }
        const owner = await ItemService.findById(file.itemId)
        if (!owner) throw new NotFoundError('Item', file.itemId)
        if (
          scopeItems.get(owner.masterId)?.id !== file.itemId ||
          file.branchId !== branch.id
        ) {
          throw new ValidationError(
            'An explicitly deleted file must belong to a current item in the CAD session branch',
            [{ field: 'deletedFiles', message: deleted.fileId }],
          )
        }
        await requireFileMutation(request, file.id, userId)
        if (file.isCheckedOut) {
          throw new ConflictError(
            'A checked-out file cannot be deleted by CAD check-in',
            { fileId: file.id },
          )
        }
        plannedDeletions.push({
          fileId: file.id,
          fileVersion: file.fileVersion,
          itemId: file.itemId,
        })
      }

      const expiresAt = new Date(now.getTime() + SESSION_TTL_MS)
      await this.cleanupExpiredSessions()
      if (!checkout.checkoutGeneration) {
        throw new ConflictError(
          'Reopen the CAD root checkout to obtain its generation',
        )
      }
      const rootScope = {
        checkoutId: checkout.id,
        branchId: branch.id,
        rootItemId: manifest.checkout.rootItemId,
        rootCheckoutGeneration: checkout.checkoutGeneration,
        createdBy: userId,
      }
      const reservation = await db.transaction(async (tx) => {
        await lockCadRoot(tx, rootScope)
        const [active] = await tx
          .select({
            id: cadCheckinSessions.id,
            status: cadCheckinSessions.status,
            expiresAt: cadCheckinSessions.expiresAt,
            filePlan: cadCheckinSessions.filePlan,
            sameManifest: sql<boolean>`${cadCheckinSessions.manifest} = ${JSON.stringify(manifest)}::jsonb`,
          })
          .from(cadCheckinSessions)
          .where(
            and(
              eq(cadCheckinSessions.checkoutId, checkout.id),
              checkoutFence(
                cadCheckinSessions.rootCheckoutGeneration,
                checkout.checkoutGeneration,
              ),
              inArray(cadCheckinSessions.status, [
                'preparing',
                'prepared',
                'finalizing',
              ]),
            ),
          )
          .limit(1)
        if (active) {
          if (
            active.status === 'prepared' &&
            active.sameManifest &&
            active.expiresAt > now
          ) {
            return { session: active, reused: true }
          }
          throw new ConflictError(
            'A CAD session already uses this checkout generation',
          )
        }
        const [created] = await tx
          .insert(cadCheckinSessions)
          .values({
            ...rootScope,
            rootItemMasterId: manifest.checkout.rootItemMasterId,
            baseCommitId: branch.headCommitId,
            status: 'preparing',
            manifest,
            filePlan: {
              files: [],
              deletedFiles: [],
              bomParentMasterIds: [],
              bomBefore: [],
              bomAfter: [],
              bomChanges: [],
            } satisfies StoredFilePlan,
            expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
          })
          .returning()
        if (!created) throw new ConflictError('Could not reserve a CAD session')
        return { session: created, reused: false }
      })
      const reserved = reservation.session
      if (reservation.reused) {
        const stored = reserved.filePlan as StoredFilePlan
        return {
          sessionId: reserved.id,
          status: reserved.status,
          expiresAt: reserved.expiresAt,
          files: stored.files.map((file) => ({
            clientFileId: file.clientFileId,
            action: file.action,
            uploadRequired: file.action === 'upload',
          })),
          bom: {
            changes: stored.bomChanges,
            unresolved: proposed.unresolved,
            issues: proposed.issues,
          },
        }
      }
      reservedSessionId = reserved.id

      for (const entry of manifest.files) {
        if (!scopeMasterIds.has(entry.plmItemMasterId)) {
          throw new ValidationError(
            'A CAD file owner must be the root Part or a mapped active ' +
              'component',
            [{ field: 'files', message: entry.clientFileId }],
          )
        }
        if (entry.sizeBytes > MAX_CAD_FILE_BYTES) {
          throw new FileTooLargeError(MAX_CAD_FILE_BYTES, entry.sizeBytes)
        }

        const item = scopeItems.get(entry.plmItemMasterId) ?? null
        if (!item) {
          throw new ConflictError(
            'A file owner is not present on the checked-out branch',
            {
              clientFileId: entry.clientFileId,
              itemMasterId: entry.plmItemMasterId,
            },
          )
        }
        if (entry.plmItemId && entry.plmItemId !== item.id) {
          throw new ConflictError(
            'The manifest file owner item id is stale for this branch',
            {
              clientFileId: entry.clientFileId,
              expectedItemId: item.id,
              submittedItemId: entry.plmItemId,
            },
          )
        }

        let action: 'reuse' | 'upload' = 'upload'
        const targetFileId = randomUUID()
        let baseFile: Awaited<ReturnType<typeof FileService.getFileMetadata>> =
          null
        let lockAcquiredBySession = false
        let generation: string | undefined

        if (entry.base) {
          baseFile = await FileService.getFileMetadata(entry.base.fileId)
          if (
            !baseFile ||
            baseFile.deletedAt ||
            !baseFile.isLatestVersion ||
            baseFile.fileVersion !== entry.base.fileVersion ||
            baseFile.fileHash !== entry.base.sha256
          ) {
            throw new ConflictError(
              'A base File Version changed since the CAD document was opened',
              { clientFileId: entry.clientFileId, fileId: entry.base.fileId },
            )
          }

          const owner = await ItemService.findById(baseFile.itemId)
          if (
            !owner ||
            owner.masterId !== entry.plmItemMasterId ||
            baseFile.itemId !== item.id
          ) {
            throw new ValidationError(
              'The base file does not belong to the current branch item ' +
                'named by the manifest',
            )
          }
          await requireFileAccess(entry.base.fileId, userId)

          if (entry.sha256 === baseFile.fileHash) {
            action = 'reuse'
          } else {
            await requireFileMutation(request, entry.base.fileId, userId)
            if (!baseFile.isCheckedOut || baseFile.checkedOutBy !== userId) {
              // FileService handles expired foreign locks with its normal
              // compare-and-set checkout path; a live foreign lock is refused.
              const baseFileId = baseFile.id
              const acquired = await FileService.checkOutFile(
                baseFileId,
                userId,
                (tx) => lockCadRoot(tx, rootScope),
                async (tx, acquiredGeneration) => {
                  // Persist cleanup ownership with the file claim, including if
                  // the process dies before prepare can publish its final plan.
                  const [recorded] = await tx
                    .update(cadCheckinSessions)
                    .set({
                      filePlan: sql`jsonb_set(${cadCheckinSessions.filePlan}, '{files}',
                      ${cadCheckinSessions.filePlan}->'files' || ${JSON.stringify(
                        [
                          {
                            clientFileId: entry.clientFileId,
                            itemId: item.id,
                            action: 'upload',
                            targetFileId,
                            baseFileId,
                            lockAcquiredBySession: true,
                            generation: acquiredGeneration,
                          },
                        ],
                      )}::jsonb)`,
                    })
                    .where(
                      and(
                        eq(cadCheckinSessions.id, reserved.id),
                        eq(cadCheckinSessions.status, 'preparing'),
                        sql`${cadCheckinSessions.expiresAt} > clock_timestamp()`,
                      ),
                    )
                    .returning({ id: cadCheckinSessions.id })
                  if (!recorded)
                    throw new ConflictError('The reserved CAD session expired')
                },
                baseFile,
              )
              if (!acquired.checkoutGeneration)
                throw new ConflictError('File checkout generation is missing')
              generation = acquired.checkoutGeneration
              acquiredLocks.push({ fileId: baseFile.id, generation })
              lockAcquiredBySession = true
            } else {
              generation = entry.base.checkoutGeneration
              assertCheckoutGeneration(
                baseFile.checkoutGeneration ?? null,
                generation,
              )
              if (!generation)
                throw new ConflictError(
                  'Reopen the file checkout to obtain its generation',
                )
            }
          }
        } else {
          const access = await requireItemFileMutation(request, item.id, userId)
          await requireUploadBranchContext(
            access.item,
            access.branch,
            branch.id,
          )
        }

        plannedFiles.push({
          clientFileId: entry.clientFileId,
          action,
          itemId: item.id,
          targetFileId,
          ...(entry.base
            ? {
                baseFileId: entry.base.fileId,
                baseFileVersion: entry.base.fileVersion,
                lockAcquiredBySession,
                generation,
              }
            : {}),
        })
      }

      const [session] = await db.transaction(async (tx) => {
        await lockCadRoot(tx, rootScope)
        return tx
          .update(cadCheckinSessions)
          .set({
            status: 'prepared',
            filePlan: {
              files: plannedFiles,
              deletedFiles: plannedDeletions,
              bomParentMasterIds: parentMasterIds,
              bomBefore: current,
              bomAfter: proposedBom,
              bomChanges,
            } satisfies StoredFilePlan,
          })
          .where(
            and(
              eq(cadCheckinSessions.id, reserved.id),
              eq(cadCheckinSessions.status, 'preparing'),
              sql`${cadCheckinSessions.expiresAt} > clock_timestamp()`,
            ),
          )
          .returning()
      })
      if (!session)
        throw new ConflictError('The reserved CAD session is no longer active')
      return {
        sessionId: session.id,
        status: session.status,
        expiresAt,
        files: plannedFiles.map((file) => ({
          clientFileId: file.clientFileId,
          action: file.action,
          uploadRequired: file.action === 'upload',
        })),
        bom: {
          changes: bomChanges,
          unresolved: proposed.unresolved,
          issues: proposed.issues,
        },
      }
    } catch (error) {
      // A failed prepare must not strand file locks it acquired itself.
      await Promise.all(
        acquiredLocks.map(({ fileId, generation }) =>
          FileService.checkInFile(fileId, userId, undefined, undefined, {
            generation,
          }).catch(() => null),
        ),
      )
      if (reservedSessionId) {
        await db
          .update(cadCheckinSessions)
          .set({ status: 'aborted' })
          .where(
            and(
              eq(cadCheckinSessions.id, reservedSessionId),
              eq(cadCheckinSessions.status, 'preparing'),
            ),
          )
      }
      throw error
    }
  }

  /** Receive one binary file into the session's isolated staging namespace. */
  static async upload(
    sessionId: string,
    clientFileId: string,
    userId: string,
    bytes: Buffer,
  ) {
    const session = await getSession(sessionId, userId)
    assertSessionLive(session, userId)
    if (session.status !== 'prepared') {
      throw new ConflictError('CAD check-in session is not accepting uploads')
    }
    const { branch } = await requireBranchAccess(userId, session.branchId)
    assertCadWorkingBranch(branch)

    await db.transaction((tx) => lockCadSession(tx, session, 'prepared'))
    const manifest = asManifest(session.manifest)
    const plan = session.filePlan as StoredFilePlan
    const planned = plan.files.find(
      (file) => file.clientFileId === clientFileId,
    )
    const entry = manifest.files.find(
      (file) => file.clientFileId === clientFileId,
    )
    if (!planned || !entry || planned.action !== 'upload') {
      throw new NotFoundError('CAD check-in upload', clientFileId)
    }

    if (bytes.length > MAX_CAD_FILE_BYTES) {
      throw new FileTooLargeError(MAX_CAD_FILE_BYTES, bytes.length)
    }
    if (bytes.length !== entry.sizeBytes) {
      throw new ValidationError(
        'Uploaded file size does not match the manifest',
        [{ field: 'file', message: 'sizeBytes mismatch' }],
      )
    }
    const hash = generateFileHash(bytes)
    if (hash !== entry.sha256) {
      throw new ValidationError(
        'Uploaded file SHA-256 does not match the manifest',
        [{ field: 'file', message: 'sha256 mismatch' }],
      )
    }

    const [existing] = await db
      .select()
      .from(cadCheckinUploads)
      .where(
        and(
          eq(cadCheckinUploads.sessionId, sessionId),
          eq(cadCheckinUploads.clientFileId, clientFileId),
        ),
      )
      .limit(1)
    if (existing) {
      if (existing.fileHash !== hash || existing.fileSize !== bytes.length) {
        throw new ConflictError(
          'A different upload already occupies this manifest file slot',
        )
      }
      return {
        clientFileId,
        uploaded: true,
        idempotent: true,
        sizeBytes: existing.fileSize,
        sha256: existing.fileHash,
      }
    }

    const storage = await FileService.getStorage()
    const storagePath =
      'cad-checkins/' + sessionId + '/' + randomUUID() + '.upload'
    await storage.store(storagePath, bytes)
    try {
      const storedSize = await storage.getSize(storagePath)
      if (storedSize !== bytes.length) {
        throw new ValidationError('Staged upload size verification failed')
      }
      const [inserted] = await db.transaction(async (tx) => {
        await lockCadSession(tx, session, 'prepared')
        return tx
          .insert(cadCheckinUploads)
          .values({
            sessionId,
            clientFileId,
            storagePath,
            fileSize: bytes.length,
            fileHash: hash,
          })
          .onConflictDoNothing()
          .returning()
      })

      if (!inserted) {
        const [raced] = await db
          .select()
          .from(cadCheckinUploads)
          .where(
            and(
              eq(cadCheckinUploads.sessionId, sessionId),
              eq(cadCheckinUploads.clientFileId, clientFileId),
            ),
          )
          .limit(1)
        await storage.delete(storagePath)
        if (
          !raced ||
          raced.fileHash !== hash ||
          raced.fileSize !== bytes.length
        ) {
          throw new ConflictError(
            'A concurrent upload used a different payload',
          )
        }
        return {
          clientFileId,
          uploaded: true,
          idempotent: true,
          sizeBytes: raced.fileSize,
          sha256: raced.fileHash,
        }
      }
    } catch (error) {
      await storage.delete(storagePath).catch(() => undefined)
      throw error
    }

    return {
      clientFileId,
      uploaded: true,
      idempotent: false,
      sizeBytes: bytes.length,
      sha256: hash,
    }
  }

  /**
   * Apply verified files and the complete branch BOM, then record one Commit.
   */
  static async finalize(request: Request, sessionId: string, userId: string) {
    let session = await getSession(sessionId, userId)
    if (session.status === 'finalized') {
      const { branch } = await requireBranchAccess(userId, session.branchId)
      assertCadWorkingBranch(branch)
      let checkoutReleased = false
      if (session.rootCheckoutGeneration) {
        try {
          await CheckoutService.checkin(
            session.rootItemMasterId,
            session.branchId,
            userId,
            session.rootCheckoutGeneration,
          )
          checkoutReleased = true
        } catch {
          // COMMIT is durable; a new checkout generation belongs to its holder.
        }
      }
      return {
        success: true,
        alreadyFinalized: true,
        commitId: session.finalCommitId,
        checkoutReleased,
      }
    }
    if (!session.rootCheckoutGeneration)
      throw new ConflictError(
        'Reprepare this legacy CAD session with a checkout generation',
      )
    const priorPlan = session.filePlan as StoredFilePlan
    refuseBomWrites(priorPlan.bomChanges)
    const hasApplied = await hasAppliedContent(session, priorPlan)
    assertSessionLive(session, userId, hasApplied)

    const [claimed] = await db
      .update(cadCheckinSessions)
      .set({
        status: 'finalizing',
        attemptGeneration: nextCheckoutGeneration,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(cadCheckinSessions.id, sessionId),
          eq(cadCheckinSessions.createdBy, userId),
          checkoutFence(
            cadCheckinSessions.attemptGeneration,
            session.attemptGeneration,
          ),
          or(
            eq(cadCheckinSessions.status, 'prepared'),
            and(
              eq(cadCheckinSessions.status, 'finalizing'),
              lt(
                cadCheckinSessions.updatedAt,
                new Date(Date.now() - 30 * 60 * 1000),
              ),
            ),
          ),
        ),
      )
      .returning()
    if (!claimed) {
      throw new ConflictError(
        'This CAD check-in session is already being finalized',
      )
    }
    session = claimed
    const guard = (tx: TransactionClient) =>
      lockCadSession(tx, claimed, 'finalizing')

    try {
      const manifest = asManifest(session.manifest)
      const plan = session.filePlan as StoredFilePlan
      const { branch } = await validateCheckout(request, userId, manifest)
      if (branch.headCommitId !== session.baseCommitId) {
        throw new ConflictError(
          'The branch HEAD changed after CAD check-in prepare',
        )
      }

      const proposed = buildCadBomManifest(manifest)
      if (proposed.unresolved.length > 0 || proposed.issues.length > 0) {
        throw new ValidationError(
          'CAD BOM cannot be applied while component mappings or occurrence ' +
            'attributes are unresolved',
          [
            ...proposed.unresolved.map((row) => ({
              field: 'occurrences',
              message: row.occurrenceId + ': ' + row.reason,
              code: 'CAD_UNRESOLVED_OCCURRENCE',
            })),
            ...proposed.issues.map((row) => ({
              field: 'occurrences',
              message:
                'Conflicting find numbers for ' +
                row.parentMasterId +
                ' → ' +
                row.childMasterId,
              code: 'CAD_CONFLICTING_FIND_NUMBER',
            })),
          ],
        )
      }

      for (const planned of plan.files) {
        if (planned.action !== 'reuse' || !planned.baseFileId) continue
        const entry = manifest.files.find(
          (file) => file.clientFileId === planned.clientFileId,
        )!
        const current = await FileService.getFileMetadata(planned.baseFileId)
        if (
          !current ||
          current.deletedAt ||
          !current.isLatestVersion ||
          current.fileVersion !== entry.base?.fileVersion ||
          current.fileHash !== entry.base.sha256
        ) {
          throw new ConflictError(
            'A reused File Version changed after CAD check-in prepare',
            { clientFileId: planned.clientFileId, fileId: planned.baseFileId },
          )
        }
        await requireFileAccess(planned.baseFileId, userId)
      }

      const staged = new Map<string, { storagePath: string; data: Buffer }>()
      const storage = await FileService.getStorage()
      for (const file of plan.files) {
        if (file.action !== 'upload') continue
        const [upload] = await db
          .select()
          .from(cadCheckinUploads)
          .where(
            and(
              eq(cadCheckinUploads.sessionId, sessionId),
              eq(cadCheckinUploads.clientFileId, file.clientFileId),
            ),
          )
          .limit(1)
        if (!upload) {
          throw new ValidationError(
            'A required CAD file has not been uploaded',
            [{ field: 'files', message: file.clientFileId }],
          )
        }
        const data = await storage.retrieve(upload.storagePath)
        const entry = manifest.files.find(
          (candidate) => candidate.clientFileId === file.clientFileId,
        )!
        if (
          data.length !== entry.sizeBytes ||
          generateFileHash(data) !== entry.sha256 ||
          upload.fileSize !== data.length ||
          upload.fileHash !== entry.sha256
        ) {
          throw new ConflictError(
            'A staged CAD file failed its final integrity check',
            {
              clientFileId: file.clientFileId,
            },
          )
        }
        staged.set(file.clientFileId, { storagePath: upload.storagePath, data })
      }

      const scopeMasterIds = [
        ...new Set([
          manifest.checkout.rootItemMasterId,
          ...manifest.occurrences.flatMap((occurrence) =>
            occurrence.plmItemMasterId ? [occurrence.plmItemMasterId] : [],
          ),
        ]),
      ]
      const scopeItems = await resolveBranchItems(scopeMasterIds, branch.id)
      const comparisonParents = bomParentMasters(manifest)
      const parentItems = new Map(
        comparisonParents.map((masterId) => [
          masterId,
          scopeItems.get(masterId)!,
        ]),
      )
      const currentBom = await currentBomForParents(parentItems, branch.id)
      refuseBomWrites(
        diffCadBomLines(
          currentBom,
          proposed.lines.filter((line) => parentItems.has(line.parentMasterId)),
        ),
      )
      for (const deletion of plan.deletedFiles) {
        const { file, item } = await requireFileMutation(
          request,
          deletion.fileId,
          userId,
        )
        if (
          scopeItems.get(item.masterId)?.id !== deletion.itemId ||
          file.itemId !== deletion.itemId ||
          file.branchId !== branch.id ||
          file.fileVersion !== deletion.fileVersion ||
          file.deletedAt ||
          !file.isLatestVersion ||
          file.isCheckedOut
        ) {
          throw new ConflictError(
            'The CAD tombstone no longer matches an unlocked current File Version',
            {
              fileId: deletion.fileId,
            },
          )
        }
      }

      const itemChanges = new Map<
        string,
        {
          itemId: string
          changeType: 'modified'
          fieldChanges: Array<{
            fieldName: string
            fieldPath: string
            oldValue: unknown
            newValue: unknown
            fieldCategory: 'attribute' | 'relationship'
          }>
        }
      >()
      const addFieldChange = (
        itemId: string,
        fieldName: string,
        fieldPath: string,
        oldValue: unknown,
        newValue: unknown,
        fieldCategory: 'attribute' | 'relationship',
      ) => {
        let change = itemChanges.get(itemId)
        if (!change) {
          change = { itemId, changeType: 'modified', fieldChanges: [] }
          itemChanges.set(itemId, change)
        }
        change.fieldChanges.push({
          fieldName,
          fieldPath,
          oldValue,
          newValue,
          fieldCategory,
        })
      }

      // Deterministic targetFileId values make each file write safe to replay
      // if a process exits after the vault row commits but before this session
      // records its final Commit.
      for (const planned of plan.files) {
        if (planned.action === 'reuse') continue
        const entry = manifest.files.find(
          (file) => file.clientFileId === planned.clientFileId,
        )!
        const upload = staged.get(planned.clientFileId)
        if (!upload) throw new ValidationError('Missing staged CAD file bytes')
        const metadata: FileUploadMetadata = {
          originalFileName: entry.fileName,
          mimeType: entry.mimeType,
          size: entry.sizeBytes,
          role: entry.role,
          relativePath: entry.relativePath,
          sourceApplication: manifest.source.application,
          sourceVersion: manifest.source.version,
          sourceDocumentId: manifest.source.documentId,
        }

        let result: Awaited<ReturnType<typeof FileService.uploadFile>> | null
        const alreadyApplied = await FileService.getFileMetadata(
          planned.targetFileId,
        )
        if (alreadyApplied) {
          if (
            alreadyApplied.deletedAt ||
            !alreadyApplied.isLatestVersion ||
            alreadyApplied.fileHash !== entry.sha256 ||
            alreadyApplied.itemId !== planned.itemId ||
            alreadyApplied.branchId !== branch.id
          ) {
            throw new ConflictError(
              'A previously applied CAD file no longer matches this session',
              { clientFileId: planned.clientFileId },
            )
          }
          await requireItemFileMutation(request, planned.itemId, userId, {
            requireEditable: false,
          })
          result = alreadyApplied
        } else if (planned.baseFileId) {
          await requireFileMutation(request, planned.baseFileId, userId)
          result = await FileService.checkInFile(
            planned.baseFileId,
            userId,
            upload.data,
            metadata,
            {
              newFileId: planned.targetFileId,
              generation: planned.generation,
              guard,
            },
          )
        } else {
          const access = await requireItemFileMutation(
            request,
            planned.itemId,
            userId,
          )
          await requireUploadBranchContext(
            access.item,
            access.branch,
            branch.id,
          )
          result = await FileService.uploadFile({
            itemId: planned.itemId,
            branchId: branch.id,
            file: upload.data,
            metadata,
            uploadedBy: userId,
            allowDuplicates: true,
            skipCommit: true,
            fileId: planned.targetFileId,
            guard,
          })
        }
        if (!result) {
          throw new ConflictError(
            'A changed CAD file did not produce a new File Version',
            { clientFileId: planned.clientFileId },
          )
        }
        await db.transaction(async (tx) => {
          await guard(tx)
          await tx
            .update(cadCheckinUploads)
            .set({ appliedFileId: result.id, appliedAt: new Date() })
            .where(
              and(
                eq(cadCheckinUploads.sessionId, sessionId),
                eq(cadCheckinUploads.clientFileId, planned.clientFileId),
              ),
            )
        })
        addFieldChange(
          planned.itemId,
          planned.baseFileId ? 'file_checked_in' : 'file_attached',
          'files',
          planned.baseFileId
            ? {
                fileId: planned.baseFileId,
                fileVersion: planned.baseFileVersion,
              }
            : null,
          {
            fileId: result.id,
            fileName: entry.fileName,
            fileVersion: result.fileVersion,
            fileHash: result.fileHash,
            fileSize: result.fileSize,
          },
          'attribute',
        )
      }

      let commitId: string | null = null
      await db.transaction(async (tx) => {
        await guard(tx)
        if (plan.deletedFiles.length > 0) {
          const lockedBranch = await BranchService.getByIdForUpdate(
            branch.id,
            tx,
          )
          if (
            !lockedBranch ||
            lockedBranch.branchType === 'main' ||
            lockedBranch.isArchived ||
            lockedBranch.isLocked ||
            lockedBranch.headCommitId !== session.baseCommitId
          ) {
            throw new ConflictError(
              'The CAD check-in branch changed before file deletion',
            )
          }
        }
        for (const deletion of plan.deletedFiles) {
          const file = await FileService.deleteCadFile(
            tx,
            { ...deletion, branchId: branch.id },
            userId,
          )
          addFieldChange(
            deletion.itemId,
            'file_removed',
            'files',
            {
              fileId: file.id,
              fileName: file.originalFileName,
              fileVersion: file.fileVersion,
              fileHash: file.fileHash,
            },
            null,
            'attribute',
          )
        }
        if (itemChanges.size > 0) {
          const commit = await CommitService.create(
            {
              branchId: branch.id,
              message:
                'CAD check-in: ' +
                manifest.source.application +
                (manifest.source.version ? ' ' + manifest.source.version : ''),
              itemChanges: [...itemChanges.values()],
            },
            userId,
            tx,
          )
          commitId = commit.id
        }

        await tx
          .update(cadCheckinSessions)
          .set({
            status: 'finalized',
            finalizedAt: new Date(),
            finalCommitId: commitId,
            updatedAt: new Date(),
          })
          .where(eq(cadCheckinSessions.id, sessionId))
      })

      // The commit and finalized marker are durable now. Releasing the root
      // checkout is a separate lock transition; failure is reported without
      // replaying content writes or creating a second Commit.
      let checkoutReleased = true
      try {
        await CheckoutService.checkin(
          manifest.checkout.rootItemMasterId,
          branch.id,
          userId,
          session.rootCheckoutGeneration ?? undefined,
        )
      } catch {
        checkoutReleased = false
      }

      for (const value of staged.values()) {
        await storage.delete(value.storagePath).catch(() => undefined)
      }

      return {
        success: true,
        commitId,
        checkoutReleased,
        filesChanged: plan.files.filter((file) => file.action === 'upload')
          .length,
        filesDeleted: plan.deletedFiles.length,
        bomChanges: 0,
      }
    } catch (error) {
      await db
        .update(cadCheckinSessions)
        .set({ status: 'prepared', updatedAt: new Date() })
        .where(
          and(
            eq(cadCheckinSessions.id, sessionId),
            eq(cadCheckinSessions.status, 'finalizing'),
            checkoutFence(
              cadCheckinSessions.attemptGeneration,
              claimed.attemptGeneration,
            ),
          ),
        )
      throw error
    }
  }

  /** Abandon a prepared session and release only locks it acquired itself. */
  static async abort(sessionId: string, userId: string) {
    const session = await getSession(sessionId, userId)
    if (session.status === 'finalized') {
      throw new ConflictError(
        'A finalized CAD check-in session cannot be aborted',
      )
    }
    if (session.status !== 'prepared') {
      throw new ConflictError(
        'Only a prepared CAD check-in session can be aborted',
      )
    }

    const plan = session.filePlan as StoredFilePlan
    if (await hasAppliedContent(session, plan)) {
      throw new ConflictError(
        'This session has already applied content; ' +
          'retry finalize instead of aborting',
      )
    }

    const [aborted] = await db.transaction(async (tx) => {
      if (session.rootCheckoutGeneration)
        await lockCadSession(tx, session, 'prepared', true)
      return tx
        .update(cadCheckinSessions)
        .set({ status: 'aborted', updatedAt: new Date() })
        .where(
          and(
            eq(cadCheckinSessions.id, sessionId),
            eq(cadCheckinSessions.status, 'prepared'),
            checkoutFence(
              cadCheckinSessions.attemptGeneration,
              session.attemptGeneration,
            ),
          ),
        )
        .returning({ id: cadCheckinSessions.id })
    })
    if (!aborted) {
      throw new ConflictError(
        'The CAD check-in session changed state; it was not aborted',
      )
    }

    const uploads = await db
      .select()
      .from(cadCheckinUploads)
      .where(eq(cadCheckinUploads.sessionId, sessionId))
    const storage = await FileService.getStorage()
    await Promise.all(
      uploads.map((upload) =>
        storage.delete(upload.storagePath).catch(() => undefined),
      ),
    )
    await Promise.all(
      plan.files
        .filter(
          (file) =>
            file.lockAcquiredBySession && file.baseFileId && file.generation,
        )
        .map((file) =>
          FileService.checkInFile(
            file.baseFileId!,
            userId,
            undefined,
            undefined,
            { generation: file.generation },
          ).catch(() => null),
        ),
    )

    return { success: true, status: 'aborted' }
  }
}
