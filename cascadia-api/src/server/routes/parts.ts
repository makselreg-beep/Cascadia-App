// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { checkoutGenerationSchema } from '@cascadia/commons/services/types/checkout-generation'
import { Hono } from 'hono'
import { and, desc, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { tagged } from '../adapter'
import type { Part } from '@cascadia/commons/items/types/part'
import type { PartUpdate } from '@/api/schemas'
import { ItemService } from '@/items/services/ItemService'
import { NotFoundError } from '@/errors'
import { apiHandler } from '@/api/handler'
import { itemReadEchoFields } from '@/api/item-read-echo'
import { requireBranchAccess, requireItemAccess } from '@/auth/access'
import { AccessControlService } from '@/auth/AccessControlService'
import { db } from '@/db'
import { accessScopeCondition, notDeleted } from '@/db/filters'
import { branches, branchItems, designs, items, users } from '@/db/schema'
import { moduleVisibleItemsCondition } from '@/modules/visibility'
import { mountRoutes } from '@/api/route-registry'
import { partUpdateSchema } from '@/api/schemas'
// Register item types (server-side version)
import '@/items/registerItemTypes.server'

const adapt = tagged('Parts')

const app = new Hono()

const partIdParamSchema = z.object({ id: z.string().uuid() })
const partResponseSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().nullable(),
    partType: z.string().nullable(),
  })
  .passthrough()

const listCheckoutBody = z.object({
  itemIds: z.array(z.string().uuid()).min(1).max(100),
  branchId: z.string().uuid().optional(),
})

app.post(
  '/checkout-statuses',
  adapt(
    apiHandler(
      {
        permission: ['parts', 'read'],
        body: listCheckoutBody,
        openapi: {
          summary: 'Read checkout statuses for a page of Parts',
          responses: {
            200: {
              schema: z.object({
                statuses: z.array(
                  z.object({
                    itemId: z.string().uuid(),
                    status: z.enum(['available', 'own', 'other', 'library']),
                    ownerName: z.string().nullable(),
                  }),
                ),
              }),
            },
          },
        },
      },
      async ({ user, body }) => {
        if (body.branchId) await requireBranchAccess(user.id, body.branchId)
        const scope = await AccessControlService.getAccessScope(user.id)
        const checkout = db
          .select({
            ownerId: branchItems.checkedOutBy,
            ownerName: users.name,
          })
          .from(branchItems)
          .innerJoin(branches, eq(branches.id, branchItems.branchId))
          .leftJoin(users, eq(users.id, branchItems.checkedOutBy))
          .where(
            and(
              eq(branchItems.itemMasterId, items.masterId),
              eq(branches.designId, items.designId),
              isNotNull(branchItems.checkedOutBy),
              sql`${branches.isArchived} is not true`,
              or(
                ne(branches.branchType, 'workspace'),
                eq(branches.ownerId, user.id),
              ),
              body.branchId
                ? eq(branchItems.branchId, body.branchId)
                : undefined,
            ),
          )
          .orderBy(
            desc(sql`${branchItems.checkedOutBy} = ${user.id}`),
            sql`${branchItems.checkedOutAt} desc nulls last`,
            branchItems.id,
          )
          .limit(1)
          .as('part_checkout')
        const rows = await db
          .select({
            itemId: items.id,
            designType: designs.designType,
            ownerId: checkout.ownerId,
            ownerName: checkout.ownerName,
          })
          .from(items)
          .leftJoin(designs, eq(designs.id, items.designId))
          .leftJoinLateral(checkout, sql`true`)
          .where(
            and(
              inArray(items.id, body.itemIds),
              eq(items.itemType, 'Part'),
              notDeleted(),
              accessScopeCondition(scope) ?? undefined,
              moduleVisibleItemsCondition(),
            ),
          )
        return {
          statuses: rows.map(({ itemId, designType, ownerId, ownerName }) => {
            const status =
              designType === 'Library'
                ? 'library'
                : ownerId === user.id
                  ? 'own'
                  : ownerId
                    ? 'other'
                    : 'available'
            return {
              itemId,
              status,
              ownerName: status === 'other' ? ownerName : null,
            }
          }),
        }
      },
    ),
  ),
)

// GET /api/parts/:id
app.get(
  '/:id',
  adapt(
    apiHandler<{ id: string }>(
      {
        permission: ['parts', 'read'],
        openapi: {
          summary: 'Get a part by ID',
          request: { params: partIdParamSchema },
          responses: {
            200: { schema: z.object({ part: partResponseSchema }) },
          },
        },
      },
      async ({ params, user }) => {
        const { id } = params
        await requireItemAccess(user.id, id)
        const part = await ItemService.findById(id)
        if (!part) throw new NotFoundError('Part', id)
        return { part }
      },
    ),
  ),
)

const movePartBody = z.object({
  targetDesignId: z.string().uuid(),
  expectedSourceDesignId: z.string().uuid(),
})

app.post(
  '/:id/move-to-design',
  adapt(
    apiHandler<{ id: string }, z.infer<typeof movePartBody>>(
      {
        permission: ['parts', 'update'],
        body: movePartBody,
        openapi: {
          summary: 'Move a part to another Design',
          request: { params: partIdParamSchema },
          responses: {
            200: {
              schema: z.object({
                id: z.string().uuid(),
                masterId: z.string().uuid(),
                designId: z.string().uuid(),
                commitId: z.string().uuid(),
              }),
            },
          },
        },
      },
      ({ params, body, user }) =>
        ItemService.movePartToDesign(params.id, body, user.id),
    ),
  ),
)

// PUT /api/parts/:id
app.put(
  '/:id',
  adapt(
    // Both type arguments are spelled out: naming `TParams` turns off
    // inference for the rest, so `TBody` would fall back to `unknown` and
    // `body` would arrive untyped. Any route that declares both params and a
    // body schema names both.
    apiHandler<{ id: string }, PartUpdate>(
      {
        permission: ['parts', 'update'],
        body: partUpdateSchema,
        ignoreKeys: () => itemReadEchoFields('Part'),
        openapi: {
          summary: 'Update a part',
          request: { params: partIdParamSchema },
          responses: {
            200: { schema: z.object({ part: partResponseSchema }) },
          },
        },
      },
      async ({ request, params, body, user }) => {
        const { id } = params
        await requireItemAccess(user.id, id)
        // The schema permits `null` where the column is nullable, which the
        // Part interface spells as an absent optional. `ItemService.update`
        // and the part type handler both read null as "clear the column".
        const part = await ItemService.update<Part>(
          id,
          body as Partial<Part>,
          user.id,
          {
            checkoutGeneration: checkoutGenerationSchema
              .optional()
              .parse(request.headers.get('checkout-generation') ?? undefined),
          },
        )
        return { part }
      },
    ),
  ),
)

// DELETE /api/parts/:id
app.delete(
  '/:id',
  adapt(
    apiHandler<{ id: string }>(
      {
        permission: ['parts', 'delete'],
        openapi: {
          summary: 'Delete a part',
          request: { params: partIdParamSchema },
          responses: {
            200: { schema: z.object({ success: z.boolean() }) },
          },
        },
      },
      async ({ params, user }) => {
        const { id } = params
        await requireItemAccess(user.id, id)
        await ItemService.delete(id, user.id)
        return { success: true }
      },
    ),
  ),
)

// Generative CAD actions on a part are contributed by an optional package and
// mount here. Nothing is registered on a core-only build. Placed ahead of the
// remaining /:id/* routes for readability; the paths do not overlap.
mountRoutes(app, 'parts')

export default app
