// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import checkout from './checkout'
import {
  PermissionDeniedError,
  ResourceLockedError,
  ValidationError,
} from '@/errors'

const mocks = vi.hoisted(() => ({
  assembly: vi.fn(),
  single: vi.fn(),
  copy: vi.fn(),
  permission: vi.fn(),
  itemAccess: vi.fn(),
  branchAccess: vi.fn(),
  findItem: vi.fn(),
  credentials: vi.fn(),
}))

vi.mock('@/services/BomCheckoutService', () => ({
  BomCheckoutService: { checkoutAssembly: mocks.assembly },
}))
vi.mock('@/services/CheckoutService', () => ({
  CheckoutService: {
    checkout: mocks.single,
    ensureRevisionWorkingCopy: mocks.copy,
  },
}))
vi.mock('@/services/BranchService', () => ({ BranchService: {} }))
vi.mock('@/items/services/ItemService', () => ({
  ItemService: { findById: mocks.findItem },
}))
vi.mock('@/items/branch-protection', () => ({ canEditOnMain: vi.fn() }))
vi.mock('@/auth/access', () => ({
  requireBranchAccess: mocks.branchAccess,
  requireItemAccess: mocks.itemAccess,
}))
vi.mock('@/auth/credentials', () => ({ resolveCredentials: mocks.credentials }))
vi.mock('@/auth/permission-service', () => ({
  permissionService: { canUser: mocks.permission },
}))
vi.mock('@/db', () => ({ db: { insert: () => ({ values: vi.fn() }) } }))
vi.mock('@/errors/ErrorLogService', () => ({
  ErrorLogService: { log: () => Promise.resolve() },
}))

const rootItemId = '00000000-0000-4000-8000-000000000001'
const branchId = '00000000-0000-4000-8000-000000000002'
const masterId = '00000000-0000-4000-8000-000000000003'
const libraryId = '00000000-0000-4000-8000-000000000004'
const libraryBranch = '00000000-0000-4000-8000-000000000005'
const userId = '00000000-0000-4000-8000-000000000006'
const app = new Hono().route('/api/v1/items', checkout)
const input = { rootItemId, branchId }
const item = { itemId: rootItemId, masterId, branchId }
const library = {
  itemId: libraryId,
  masterId: libraryId,
  branchId: libraryBranch,
}
const libraryOccurrence = { ...library, designType: 'Library', children: [] }
const plan = {
  root: {
    ...item,
    designType: 'Engineering',
    children: [libraryOccurrence, libraryOccurrence],
  },
}

function post(path: string, body: object) {
  return app.request(`/api/v1/items/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.credentials.mockReturnValue({
    user: { id: userId },
    authMethod: 'api_key',
  })
  mocks.permission.mockReturnValue(true)
  mocks.assembly.mockResolvedValue({
    plan,
    checkouts: [
      {
        ...item,
        status: 'acquired',
        checkoutGeneration: '9007199254740993',
        branchItemId: 'internal',
      },
    ],
  })
})

describe('POST /api/v1/items/checkout-assembly', () => {
  it('returns newly acquired checkouts and lists unique Library components separately', async () => {
    const response = await post('checkout-assembly', input)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      data: {
        checkouts: [
          {
            ...item,
            status: 'acquired',
            checkoutGeneration: '9007199254740993',
          },
        ],
        libraryComponents: [library],
      },
    })
    expect(mocks.permission).toHaveBeenCalledWith(userId, 'update', 'parts')
    expect(mocks.itemAccess).toHaveBeenCalledWith(userId, rootItemId)
    expect(mocks.branchAccess).toHaveBeenCalledWith(userId, branchId)
    expect(mocks.assembly).toHaveBeenCalledExactlyOnceWith(
      rootItemId,
      branchId,
      userId,
    )
  })

  it('returns a safe component conflict instead of a partial result', async () => {
    mocks.assembly.mockRejectedValue(
      new ResourceLockedError('Item', 'internal holder details', {
        itemMasterId: masterId,
        branchId,
        itemId: rootItemId,
        itemNumber: 'PN-123',
        checkoutGeneration: 'secret-generation',
      }),
    )
    const response = await post('checkout-assembly', input)
    expect(response.status).toBe(423)
    const body = await response.json()
    expect(body).toMatchObject({
      error: {
        code: 'RESOURCE_LOCKED',
        message: expect.stringContaining('PN-123'),
        component: {
          masterId,
          branchId,
          itemId: rootItemId,
          itemNumber: 'PN-123',
        },
      },
    })
    expect(body).not.toHaveProperty('data')
    expect(JSON.stringify(body)).not.toMatch(
      /secret-generation|internal holder details/,
    )
  })

  it('returns no generation in a repeated already-held checkout', async () => {
    const first = await post('checkout-assembly', input)
    expect(first.status).toBe(200)
    mocks.assembly.mockResolvedValue({
      plan,
      checkouts: [
        {
          ...item,
          status: 'alreadyHeld',
          checkoutGeneration: 'internal-token',
        },
      ],
    })
    const repeat = await post('checkout-assembly', input)
    expect(repeat.status).toBe(200)
    expect(await repeat.json()).toEqual({
      data: {
        checkouts: [{ ...item, status: 'alreadyHeld' }],
        libraryComponents: [library],
      },
    })
  })

  it('rejects a user without parts update permission', async () => {
    mocks.permission.mockReturnValue(false)
    expect((await post('checkout-assembly', input)).status).toBe(403)
    expect(mocks.assembly).not.toHaveBeenCalled()
  })

  it.each(['root item', 'branch'])(
    'rejects an inaccessible %s',
    async (resource) => {
      const guard =
        resource === 'root item' ? mocks.itemAccess : mocks.branchAccess
      guard.mockRejectedValue(new PermissionDeniedError(resource, 'read'))
      expect((await post('checkout-assembly', input)).status).toBe(403)
      expect(mocks.assembly).not.toHaveBeenCalled()
    },
  )

  it('rejects a malformed branch ID before calling the service', async () => {
    expect(
      (await post('checkout-assembly', { ...input, branchId: 'invalid' }))
        .status,
    ).toBe(400)
    expect(mocks.assembly).not.toHaveBeenCalled()
  })

  it('preserves a protected-main refusal', async () => {
    mocks.assembly.mockRejectedValue(
      new ValidationError('Cannot checkout on protected main'),
    )
    const response = await post('checkout-assembly', input)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringContaining('protected main') },
    })
  })

  it('keeps the existing single-item route and response', async () => {
    const source = { id: rootItemId, masterId }
    const row = { id: 'tracking-row', checkoutGeneration: '42' }
    mocks.findItem.mockResolvedValue(source)
    mocks.single.mockResolvedValue(row)
    const response = await post(`${rootItemId}/checkout`, { branchId })
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ data: { branchItem: row } })
    expect(mocks.copy).toHaveBeenCalledWith(source, branchId, userId)
    expect(mocks.single).toHaveBeenCalledWith(
      { itemMasterId: masterId, branchId },
      userId,
    )
    expect(mocks.assembly).not.toHaveBeenCalled()
  })
})
