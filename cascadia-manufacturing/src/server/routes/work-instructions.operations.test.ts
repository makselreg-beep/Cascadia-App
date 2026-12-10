// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import routes from './work-instructions'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  transaction: vi.fn(),
  branchForUpdate: vi.fn(),
  checkout: { generation: '9007199254740993' },
  attachment: { inserted: false, instructionDesignId: 'design' },
}))

vi.mock('@/auth/credentials', () => ({
  resolveCredentials: vi.fn().mockResolvedValue({
    authMethod: 'api-key',
    user: { id: 'editor' },
  }),
}))
vi.mock('@/auth/permission-service', () => ({
  permissionService: { canUser: vi.fn().mockResolvedValue(true) },
}))
vi.mock('@/auth/access', () => ({
  requireItemAccess: vi.fn((_userId: string, id: string) =>
    Promise.resolve(
      id === itemId
        ? { itemType: 'WorkInstruction', designId: 'design' }
        : { itemType: 'Part', designId: 'part-design' },
    ),
  ),
}))
vi.mock('@/errors/ErrorLogService', () => ({
  ErrorLogService: { log: vi.fn().mockResolvedValue(undefined) },
}))
vi.mock('@/db', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy')
  const tx = drizzle((sql, params, method) => mocks.query(sql, params, method))
  return {
    db: { transaction: mocks.transaction.mockImplementation((run) => run(tx)) },
  }
})
vi.mock('@/items/registerItemTypes.server', () => ({}))
vi.mock('@/items/services/ItemService', () => ({
  ItemService: {
    findById: vi.fn().mockResolvedValue({
      itemType: 'WorkInstruction',
      masterId: 'master',
      designId: 'design',
    }),
    requireContentEditable: vi.fn().mockResolvedValue({ branchId: 'eco' }),
  },
}))
vi.mock('@/services/BranchService', () => ({
  BranchService: { getByIdForUpdate: mocks.branchForUpdate },
}))
vi.mock('@/services/WorkOrderInstructionService', () => ({
  WorkOrderInstructionService: {},
}))
vi.mock('@/services/WorkInstructionChangeAlertService', () => ({
  WorkInstructionChangeAlertService: {},
}))
vi.mock('@/services/ParametricResolutionService', () => ({
  ParametricResolutionService: {},
}))
vi.mock('@/services/AssemblyModelResolutionService', () => ({
  AssemblyModelResolutionService: {},
}))

const itemId = '57754b23-8d78-410b-9bea-39d8b7c8474f'
const operationId = 'b5df10ff-967c-4935-88b6-e1d45365fd8d'
const generation = '9007199254740993'
const app = new Hono().route('/', routes)
const path = `/${itemId}/operations`

const operations = [
  { method: 'POST', url: path, body: { title: 'Cut' }, status: 201 },
  {
    method: 'PUT',
    url: `${path}/${operationId}`,
    body: { title: 'Cut' },
    status: 200,
  },
  {
    method: 'DELETE',
    url: `${path}/${operationId}`,
    body: undefined,
    status: 200,
  },
  {
    method: 'PUT',
    url: path,
    body: { operations: [{ id: operationId, orderIndex: 1 }] },
    status: 200,
  },
] as const

const stepsPath = `/${itemId}/steps`
const stepId = '9ae949d9-dc20-446d-8965-2c83cfc15f0e'
const steps = [
  { method: 'POST', url: stepsPath, body: { title: 'Cut' }, status: 201 },
  {
    method: 'PUT',
    url: `${stepsPath}/${stepId}`,
    body: { title: 'Cut' },
    status: 200,
  },
  {
    method: 'DELETE',
    url: `${stepsPath}/${stepId}`,
    body: undefined,
    status: 200,
  },
  {
    method: 'PUT',
    url: stepsPath,
    body: { steps: [{ id: stepId, orderIndex: 1 }] },
    status: 200,
  },
] as const
const partId = '8237081b-d6ce-4a0d-91ff-42d07ff57490'
const partsPath = `/${itemId}/parts`
const attachments = [
  { method: 'POST', url: partsPath, body: { partId }, status: 201 },
  {
    method: 'PATCH',
    url: partsPath,
    body: { partId, isOutput: true },
    status: 200,
  },
  {
    method: 'DELETE',
    url: `${partsPath}?partId=${partId}`,
    body: undefined,
    status: 200,
  },
] as const

function request(
  operation: { url: string; method: string; body?: unknown },
  token?: string,
) {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (token) headers.set('checkout-generation', token)
  return app.request(operation.url, {
    method: operation.method,
    headers,
    body: JSON.stringify(operation.body),
  })
}

describe('work instruction content checkout fencing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.checkout.generation = generation
    mocks.attachment.inserted = false
    mocks.attachment.instructionDesignId = 'design'
    mocks.branchForUpdate.mockResolvedValue({
      isLocked: false,
      isArchived: false,
      designId: 'design',
    })
    mocks.query.mockImplementation((sql: string) => {
      if (sql.includes('from "branch_items"')) {
        return { rows: [[itemId, 'editor', mocks.checkout.generation]] }
      }
      if (sql.includes('from "work_instructions"')) return { rows: [[itemId]] }
      if (sql.includes('from "items"')) {
        return {
          rows: [
            [
              sql.endsWith('for share')
                ? 'part-design'
                : mocks.attachment.instructionDesignId,
            ],
          ],
        }
      }
      if (sql.includes('from "work_instruction_part_attachments"')) {
        return { rows: [[operationId, itemId, partId, false]] }
      }
      if (sql.startsWith('insert into "work_instruction_part_attachments"')) {
        if (mocks.attachment.inserted) return { rows: [] }
        mocks.attachment.inserted = true
        return { rows: [[operationId]] }
      }
      if (sql.startsWith('delete')) return { rows: [[0]] }
      if (sql.includes('returning')) return { rows: [[operationId]] }
      return { rows: [] }
    })
  })

  it.each([...operations, ...steps, ...attachments])(
    '$method $url accepts the original generation',
    async (operation) => {
      expect((await request(operation, generation)).status).toBe(
        operation.status,
      )
      expect(mocks.transaction).toHaveBeenCalledTimes(1)
      expect(mocks.branchForUpdate).toHaveBeenCalledWith(
        'eco',
        expect.anything(),
      )
      expect(mocks.query.mock.calls[0]?.[0]).toMatch(
        /from "branch_items".*for update/,
      )
      expect(mocks.query.mock.calls[1]?.[0]).toMatch(
        /from "work_instructions".*for update/,
      )
    },
  )

  it.each([...operations, ...steps, ...attachments])(
    '$method $url rejects missing and stale generations before writing',
    async (operation) => {
      expect((await request(operation)).status).toBe(409)
      mocks.checkout.generation = '9007199254740994'
      expect((await request(operation, generation)).status).toBe(409)
      expect(mocks.query).toHaveBeenCalledTimes(2)
      for (const [sql] of mocks.query.mock.calls) {
        expect(sql).toMatch(/^select .* from "branch_items"/)
      }
    },
  )

  it('moves the design and promotes the scoped output attachment in a single transaction', async () => {
    expect((await request(attachments[1], generation)).status).toBe(200)
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    const writes = mocks.query.mock.calls.filter(([sql]) =>
      String(sql).startsWith('update'),
    )
    expect(writes).toHaveLength(3)
    expect(writes[0]?.[0]).toMatch(
      /^update "work_instruction_part_attachments".*"work_instruction_id" =/,
    )
    expect(writes[1]?.[1]).toEqual([true, itemId, partId])
    expect(writes[2]?.[0]).toMatch(/^update "items" set .*"design_id" =/)
    expect(writes[2]?.[1]).toEqual(['editor', 'part-design', itemId])
  })

  it('rejects a queued attachment write when the instruction design has moved', async () => {
    mocks.attachment.instructionDesignId = 'new-design'
    expect((await request(attachments[1], generation)).status).toBe(409)
    expect(
      mocks.query.mock.calls.every(([sql]) => String(sql).startsWith('select')),
    ).toBe(true)
  })

  it('accepts DELETE with the part ID in the body and rejects malformed query IDs', async () => {
    expect(
      (
        await request(
          {
            method: 'DELETE',
            url: partsPath,
            body: { partId },
          },
          generation,
        )
      ).status,
    ).toBe(200)
    expect(
      (
        await request(
          {
            method: 'DELETE',
            url: `${partsPath}?partId=invalid`,
          },
          generation,
        )
      ).status,
    ).toBe(400)
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
  })

  it('uses the scoped unique key to keep retrying POST from adding a duplicate', async () => {
    expect((await request(attachments[0], generation)).status).toBe(201)
    expect((await request(attachments[0], generation)).status).toBe(400)
    const inserts = mocks.query.mock.calls.filter(([sql]) =>
      String(sql).startsWith('insert'),
    )
    expect(inserts).toHaveLength(2)
    for (const [sql] of inserts) {
      expect(sql).toContain(
        'on conflict ("work_instruction_id","part_id") do nothing',
      )
    }
  })

  it('scopes the item update, delete and reorder SQL to the instruction', async () => {
    for (const operation of [...operations.slice(1), ...steps.slice(1)]) {
      const firstCall = mocks.query.mock.calls.length
      await request(operation, generation)
      const writes = mocks.query.mock.calls
        .slice(firstCall)
        .filter(([sql]) => /^(update|delete)/.test(String(sql)))
      expect(writes).toHaveLength(operation.method === 'DELETE' ? 2 : 1)
      for (const [sql, params] of writes) {
        expect(sql).toMatch(/where .*"work_instruction_id" =/)
        expect(params).toContain(itemId)
      }
    }
  })

  it.each([
    { method: 'POST', url: stepsPath, body: { operationId, orderIndex: 0 } },
    { method: 'PUT', url: `${stepsPath}/${stepId}`, body: { operationId } },
  ])(
    '$method rejects an operation outside the instruction before writing',
    async (operation) => {
      expect((await request(operation, generation)).status).toBe(404)
      const [sql, params] = mocks.query.mock.calls[2] ?? []
      expect(sql).toMatch(
        /from "work_instruction_operations".*"work_instruction_id" =/,
      )
      expect(params).toEqual([operationId, itemId, 1])
      expect(mocks.query).toHaveBeenCalledTimes(3)
    },
  )

  it('keeps all reorder UPDATEs and the response read in one transaction', async () => {
    expect(
      (
        await request(
          {
            method: 'PUT',
            url: stepsPath,
            body: {
              steps: [
                { id: stepId, orderIndex: 1 },
                { id: operationId, orderIndex: 0 },
              ],
            },
          },
          generation,
        )
      ).status,
    ).toBe(200)
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(
      mocks.query.mock.calls.map(([sql]) => String(sql).split(' ')[0]),
    ).toEqual(['select', 'select', 'update', 'update', 'select'])
  })
})
