// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { lockBomParents } from './bom-lock'
import type { Part } from '@cascadia/commons/items/types/part'
import { ConcurrentTestDatabase } from '@/__tests__/helpers/concurrent-db'
import { ItemService } from '@/items/services/ItemService'
import { pgErrorCode } from '@/db/retry'
import { itemRelationships } from '@/db/schema'
import '@/items/registerItemTypes.server'

describe('BOM parent locks on PostgreSQL', () => {
  const concurrent = new ConcurrentTestDatabase()

  beforeAll(() => concurrent.setup())
  afterEach(() => concurrent.cleanup())
  afterAll(() => concurrent.teardown())

  async function fixture() {
    const { designId, user } = await concurrent.seedScope('BOM lock')
    const part = (name: string) =>
      ItemService.create<Part>(
        'Part',
        {
          itemType: 'Part',
          designId,
          revision: 'A',
          name,
          partType: 'Manufacture',
        },
        user.id,
      )
    const parent = (await part('Parent')).id!
    const otherParent = (await part('Other parent')).id!
    const component = (await part('Component')).id!
    const write = (sourceId: string) =>
      concurrent.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '250ms'`)
        await lockBomParents(tx, [sourceId])
        await tx.insert(itemRelationships).values({
          sourceId,
          targetId: component,
          relationshipType: 'BOM',
          createdBy: user.id,
        })
      })
    return { parent, otherParent, component, userId: user.id, write }
  }

  it('serializes writes for one parent and allows a different parent to commit', async () => {
    const { parent, otherParent, component, userId, write } = await fixture()
    await concurrent.db.transaction(async (tx) => {
      await lockBomParents(tx, [parent])
      await tx.insert(itemRelationships).values({
        sourceId: parent,
        targetId: component,
        relationshipType: 'BOM',
        referenceDesignator: 'R1',
        createdBy: userId,
      })
      await expect(write(parent).catch(pgErrorCode)).resolves.toBe('55P03')
      await write(otherParent)
    })
    await write(parent)
    expect(
      await concurrent.db
        .select()
        .from(itemRelationships)
        .where(eq(itemRelationships.sourceId, parent)),
    ).toHaveLength(2)
  })

  it('lets a future checkout reader block writers on an empty BOM until rollback', async () => {
    const { parent, write } = await fixture()
    const rollback = new Error('abort checkout')
    await expect(
      concurrent.db.transaction(async (tx) => {
        await lockBomParents(tx, [parent])
        expect(
          await tx
            .select()
            .from(itemRelationships)
            .where(eq(itemRelationships.sourceId, parent)),
        ).toEqual([])
        await expect(write(parent).catch(pgErrorCode)).resolves.toBe('55P03')
        throw rollback
      }),
    ).rejects.toBe(rollback)
    await write(parent)
  })

  it('invalidates a SERIALIZABLE reader snapshot when a BOM writer commits first', async () => {
    const { parent, write } = await fixture()
    await expect(
      concurrent.db
        .transaction(
          async (tx) => {
            expect(
              await tx
                .select()
                .from(itemRelationships)
                .where(eq(itemRelationships.sourceId, parent)),
            ).toEqual([])
            await write(parent)
            await lockBomParents(tx, [parent], 'read')
          },
          { isolationLevel: 'serializable' },
        )
        .catch(pgErrorCode),
    ).resolves.toBe('40001')
  })
})
