// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CadCheckinService } from './CadCheckinService'
import {
  branchItems,
  cadCheckinSessions,
  itemRelationships,
  items,
} from '@/db/schema'
import { ConflictError, ValidationError } from '@/errors'

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  getBranch: vi.fn(),
  findItem: vi.fn(),
  getBranchItems: vi.fn(),
  getFile: vi.fn(),
  requireFileMutation: vi.fn(),
}))

vi.mock('@/db', () => {
  const db = {
    select: mocks.select,
    insert: mocks.insert,
    update: mocks.update,
    transaction: (callback: (tx: unknown) => unknown): unknown => callback(db),
  }
  return { db }
})
vi.mock('@/auth/access', () => ({ requireBranchAccess: mocks.getBranch }))
vi.mock('@/vault/file-mutation-policy', () => ({
  requireItemFileMutation: vi.fn(),
  requireFileMutation: mocks.requireFileMutation,
}))
vi.mock('@/vault/services/FileService', () => ({
  FileService: { getFileMetadata: mocks.getFile },
}))
vi.mock('@/items/services/ItemService', () => ({
  ItemService: { findById: mocks.findItem },
}))
vi.mock('@/services/VersionResolver', () => ({
  VersionResolver: { getBranchItems: mocks.getBranchItems },
}))
vi.mock('@/services/BranchService', () => ({
  BranchService: {
    getMainBranch: vi.fn(),
    getByIdForUpdate: async () => (await mocks.getBranch()).branch,
  },
}))
vi.mock('@/services/CheckoutService', () => ({ CheckoutService: {} }))
vi.mock('@/services/CommitService', () => ({ CommitService: {} }))

const userId = randomUUID()
const branchId = randomUUID()
const checkoutId = randomUUID()
const root = { id: randomUUID(), masterId: randomUUID(), itemType: 'Part' }
const child = { id: randomUUID(), masterId: randomUUID(), isDeleted: false }
const fileId = randomUUID()
const manifest = {
  protocolVersion: 1,
  checkout: {
    checkoutId,
    checkoutGeneration: '1',
    branchId,
    rootItemId: root.id,
    rootItemMasterId: root.masterId,
  },
  source: { application: 'Test CAD' },
  files: [],
  occurrences: [],
  deletedFiles: [],
}
const branch = { id: branchId, branchType: 'workspace', headCommitId: null }
const checkout = {
  id: checkoutId,
  checkoutGeneration: '1',
  branchId,
  itemMasterId: root.masterId,
  currentItemId: root.id,
  checkedOutBy: userId,
}
const file = {
  id: fileId,
  itemId: root.id,
  branchId,
  fileVersion: 1,
  isLatestVersion: true,
  isCheckedOut: false,
  deletedAt: null,
}

function prepare(input: unknown) {
  return CadCheckinService.prepare(
    new Request('http://localhost'),
    userId,
    input,
  )
}

describe('CAD check-in prepare safeguards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getBranch.mockResolvedValue({ branch })
    mocks.findItem.mockResolvedValue(root)
    mocks.getBranchItems.mockResolvedValue({ items: [root] })
    mocks.getFile.mockResolvedValue(file)
    const rows = new Map<unknown, Array<unknown>>([
      [branchItems, [checkout]],
      [
        itemRelationships,
        [{ sourceId: root.id, targetId: child.id, quantity: '1' }],
      ],
      [items, [child]],
      [cadCheckinSessions, []],
    ])
    mocks.select.mockReturnValue({
      from: (table: unknown) => ({
        where: () => {
          const result = rows.get(table) ?? []
          return Object.assign(Promise.resolve(result), {
            limit: () => Promise.resolve(result),
            for: () => Promise.resolve(result),
          })
        },
      }),
    })
    mocks.insert.mockReturnValue({
      values: () => ({
        returning: () =>
          Promise.resolve([{ id: randomUUID(), status: 'prepared' }]),
      }),
    })
    mocks.update.mockReturnValue({
      set: () => ({
        where: () => ({
          returning: () =>
            Promise.resolve([{ id: randomUUID(), status: 'prepared' }]),
        }),
      }),
    })
  })

  it('rejects main before reading the checkout or touching a session', async () => {
    mocks.getBranch.mockResolvedValue({
      branch: { ...branch, branchType: 'main' },
    })

    await expect(prepare(manifest)).rejects.toThrow(ConflictError)
    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('rejects upload to a previously prepared session on main', async () => {
    const session = {
      id: randomUUID(),
      branchId,
      createdBy: userId,
      status: 'prepared',
      expiresAt: new Date(Date.now() + 60_000),
    }
    mocks.getBranch.mockResolvedValue({
      branch: { ...branch, branchType: 'main' },
    })
    mocks.select.mockReturnValue({
      from: () => ({
        where: () => ({ limit: () => Promise.resolve([session]) }),
      }),
    })

    await expect(
      CadCheckinService.upload(session.id, 'file', userId, Buffer.alloc(0)),
    ).rejects.toThrow('CAD check-in requires a working branch')
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('refuses to stage a file for a legacy session without a root generation', async () => {
    const session = {
      id: randomUUID(),
      branchId,
      createdBy: userId,
      status: 'prepared',
      rootCheckoutGeneration: null,
      expiresAt: new Date(Date.now() + 60_000),
    }
    mocks.select.mockReturnValue({
      from: () => ({
        where: () => ({ limit: () => Promise.resolve([session]) }),
      }),
    })
    await expect(
      CadCheckinService.upload(session.id, 'file', userId, Buffer.alloc(0)),
    ).rejects.toThrow('checkout generation')
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it.each([undefined, 'assembly_complete'])(
    'rejects an empty %s BOM that would remove existing edges',
    async (rootBomState) => {
      await expect(prepare({ ...manifest, rootBomState })).rejects.toThrow(
        'CAD check-in cannot modify BOM',
      )
      expect(mocks.insert).not.toHaveBeenCalled()
    },
  )

  it.each(['leaf', 'assembly_partial'])(
    'leaves existing BOM alone for %s',
    async (rootBomState) => {
      await expect(
        prepare({ ...manifest, rootBomState }),
      ).resolves.toMatchObject({
        status: 'prepared',
        bom: { changes: [] },
      })
    },
  )

  it.each([
    { branchId: randomUUID() },
    { branchId: null },
    { itemId: randomUUID() },
  ])(
    'rejects tombstones outside the exact branch item (%j)',
    async (override) => {
      mocks.getFile.mockResolvedValue({ ...file, ...override })

      await expect(
        prepare({
          ...manifest,
          rootBomState: 'assembly_partial',
          deletedFiles: [{ fileId, fileVersion: 1 }],
        }),
      ).rejects.toThrow(ValidationError)
      expect(mocks.requireFileMutation).not.toHaveBeenCalled()
      expect(mocks.insert).not.toHaveBeenCalled()
    },
  )

  it('rejects a stale tombstone version', async () => {
    await expect(
      prepare({
        ...manifest,
        rootBomState: 'assembly_partial',
        deletedFiles: [{ fileId, fileVersion: 2 }],
      }),
    ).rejects.toThrow(ConflictError)
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('blocks a stored legacy BOM replacement on finalize', async () => {
    const session = {
      id: randomUUID(),
      branchId,
      createdBy: userId,
      status: 'prepared',
      rootCheckoutGeneration: '1',
      expiresAt: new Date(Date.now() + 60_000),
      manifest,
      filePlan: {
        files: [],
        deletedFiles: [],
        bomParentMasterIds: [],
        bomBefore: [],
        bomAfter: [],
        bomChanges: [{ change: 'remove' }],
      },
    }
    mocks.select.mockReturnValue({
      from: (table: unknown) => ({
        where: () =>
          table === cadCheckinSessions
            ? { limit: () => Promise.resolve([session]) }
            : Promise.resolve([]),
      }),
    })
    await expect(
      CadCheckinService.finalize(
        new Request('http://localhost'),
        session.id,
        userId,
      ),
    ).rejects.toThrow('CAD check-in cannot modify BOM')
    expect(mocks.getBranch).not.toHaveBeenCalled()
    expect(mocks.getFile).not.toHaveBeenCalled()
  })
})
