// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { and, asc, eq, inArray } from 'drizzle-orm'
import { requireBranchAccess, requireItemAccess } from '../auth/access'
import { db } from '../db'
import { itemRelationships, items } from '../db/schema'
import { NotFoundError, ValidationError } from '../errors'
import { BranchService } from './BranchService'
import { DesignService } from './DesignService'
import { VersionResolver } from './VersionResolver'
import { assemblyChildRelationshipTypes } from './bom-lock'

import type { TransactionClient } from '../db'

type Item = typeof items.$inferSelect
type Anchor = Item & { designId: string }
type BomLine = typeof itemRelationships.$inferSelect
type Design = NonNullable<Awaited<ReturnType<typeof DesignService.getById>>>

export interface BomCheckoutCandidate {
  branchId: string
  designId: string
  masterId: string
  itemId: string
}

export interface BomCheckoutOccurrence extends BomCheckoutCandidate {
  designType: Design['designType']
  line: BomLine | null
  children: Array<BomCheckoutOccurrence>
}

export interface BomCheckoutPlan {
  root: BomCheckoutOccurrence
  candidates: Array<BomCheckoutCandidate>
}

export class BomCheckoutPlanner {
  /**
   * Read the full BOM in the caller's branch context. External designs use
   * their own main branch. A design already in context keeps its branch even
   * when reached again through an external design.
   */
  static async plan(
    { rootItemId, branchId }: { rootItemId: string; branchId: string },
    userId: string,
    tx?: TransactionClient,
  ): Promise<BomCheckoutPlan> {
    const rootBranch = await requireBranchAccess(userId, branchId, tx)
    const branchByDesign = new Map([[rootBranch.designId, branchId]])
    const designs = new Map<string, Design>()
    const anchors = new Map<string, Anchor>()
    const versions = new Map<string, Item>()
    const linesByVersion = new Map<string, Array<BomLine>>()
    const candidates = new Map<string, BomCheckoutCandidate>()
    const path = new Set<string>()

    const readAnchor = async (id: string) => {
      const cached = anchors.get(id)
      if (cached) return cached
      const item = tx
        ? await tx.query.items.findFirst({ where: eq(items.id, id) })
        : await requireItemAccess(userId, id)
      if (!item || item.isDeleted) throw new NotFoundError('Item', id)
      if (item.itemType !== 'Part' || !item.designId) {
        throw new ValidationError('Each BOM item must be a Part with a Design')
      }
      if (tx) await requireItemAccess(userId, item, tx)
      const anchor = { ...item, designId: item.designId }
      anchors.set(id, anchor)
      return anchor
    }

    const getContext = async (designId: string) => {
      let design = designs.get(designId)
      if (!design) {
        const found = await DesignService.getById(designId, tx)
        if (!found) throw new NotFoundError('Design', designId)
        designs.set(designId, found)
        design = found
      }
      let selectedBranch = branchByDesign.get(designId)
      if (!selectedBranch) {
        const main = await BranchService.getMainBranch(designId, tx)
        if (!main) throw new NotFoundError('Main branch for Design', designId)
        await requireBranchAccess(userId, main.id, tx)
        selectedBranch = main.id
        branchByDesign.set(designId, selectedBranch)
      }
      return { design, branchId: selectedBranch }
    }

    const visit = async (
      anchor: Anchor,
      line: BomLine | null,
    ): Promise<BomCheckoutOccurrence> => {
      const { masterId, designId } = anchor
      if (path.has(masterId)) {
        throw new ValidationError(
          `BOM cycle detected at item master ${masterId}`,
        )
      }
      const context = await getContext(designId)
      const key = `${context.branchId}:${masterId}`
      let version = versions.get(key)
      if (!version) {
        const resolved = await VersionResolver.getWorkingVersion(
          masterId,
          context.branchId,
          tx,
        )
        if (
          !resolved ||
          resolved.isDeleted ||
          resolved.masterId !== masterId ||
          resolved.designId !== designId ||
          resolved.itemType !== 'Part'
        ) {
          throw new NotFoundError('Working BOM item', masterId)
        }
        if (resolved.id !== anchor.id) {
          await requireItemAccess(userId, resolved, tx)
        }
        versions.set(key, resolved)
        version = resolved
      }

      const candidate = {
        branchId: context.branchId,
        designId,
        masterId,
        itemId: version.id,
      }
      if (context.design.designType !== 'Library') {
        candidates.set(key, candidate)
      }
      let lines = linesByVersion.get(version.id)
      if (!lines) {
        lines = await (tx ?? db)
          .select()
          .from(itemRelationships)
          .where(
            and(
              eq(itemRelationships.sourceId, version.id),
              inArray(
                itemRelationships.relationshipType,
                assemblyChildRelationshipTypes,
              ),
            ),
          )
          .orderBy(asc(itemRelationships.findNumber), asc(itemRelationships.id))
        linesByVersion.set(version.id, lines)
      }

      path.add(masterId)
      const children: Array<BomCheckoutOccurrence> = []
      for (const childLine of lines) {
        children.push(
          await visit(await readAnchor(childLine.targetId), childLine),
        )
      }
      path.delete(masterId)
      return {
        ...candidate,
        designType: context.design.designType,
        line,
        children,
      }
    }

    const anchor = await readAnchor(rootItemId)
    if (anchor.designId !== rootBranch.designId) {
      throw new ValidationError(
        'The root Part must belong to the branch Design',
      )
    }
    const root = await visit(anchor, null)
    return { root, candidates: [...candidates.values()] }
  }
}
