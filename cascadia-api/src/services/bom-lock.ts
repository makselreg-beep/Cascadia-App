// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { and, asc, inArray, sql } from 'drizzle-orm'
import { itemRelationships, items } from '../db/schema'
import type { TransactionClient } from '../db'

// The relationship picker also offers Child Part for existing assemblies.
// Parent Part is the inverse direction and is not an outgoing child edge.
export const assemblyChildRelationshipTypes = ['BOM', 'Child Part'] as const

export function isAssemblyChildRelationship(type: string): boolean {
  return assemblyChildRelationshipTypes.some((childType) => childType === type)
}

/**
 * Lock the version rows that own outgoing BOM lines, including empty BOMs.
 * Pass all known parents together so PostgreSQL locks them in UUID order.
 * A reader must resolve and validate its parent versions under the lock.
 * A writer also changes the row's MVCC version so a SERIALIZABLE reader
 * waiting on a writer must restart with a fresh snapshot after it commits.
 */
export async function lockBomParents(
  tx: TransactionClient,
  parentItemIds: Iterable<string>,
  intent: 'write' | 'read' = 'write',
): Promise<void> {
  const ids = [...new Set(parentItemIds)]
  if (ids.length === 0) return
  // NO KEY UPDATE conflicts with other BOM locks while allowing concurrent
  // foreign-key checks that refer to this item as a component.
  await tx
    .select({ id: items.id })
    .from(items)
    .where(inArray(items.id, ids))
    .orderBy(asc(items.id))
    .for('no key update')
  if (intent === 'write') {
    // Leave the application's modification metadata unchanged.
    await tx
      .update(items)
      .set({ modifiedAt: sql`${items.modifiedAt}` })
      .where(inArray(items.id, ids))
  }
}

/** Lock BOMs whose incoming or outgoing lines will disappear by FK cascade. */
export async function lockBomParentsForItemDeletion(
  tx: TransactionClient,
  itemIds: Array<string>,
): Promise<void> {
  if (itemIds.length === 0) return
  // Block new foreign-key references before discovering incoming BOM lines.
  await tx
    .select({ id: items.id })
    .from(items)
    .where(inArray(items.id, itemIds))
    .orderBy(asc(items.id))
    .for('update')
  const incoming = await tx
    .selectDistinct({ parentId: itemRelationships.sourceId })
    .from(itemRelationships)
    .where(
      and(
        inArray(
          itemRelationships.relationshipType,
          assemblyChildRelationshipTypes,
        ),
        inArray(itemRelationships.targetId, itemIds),
      ),
    )
  await lockBomParents(
    tx,
    incoming.map(({ parentId }) => parentId),
  )
}
