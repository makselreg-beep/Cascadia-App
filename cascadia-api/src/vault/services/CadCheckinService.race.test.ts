// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { CadCheckinService } from './CadCheckinService'
import { FileService } from './FileService'
import { ConcurrentTestDatabase } from '@/__tests__/helpers/concurrent-db'
import { cadCheckinSessions } from '@/db/schema'
import { BranchService } from '@/services/BranchService'
import { CheckoutService } from '@/services/CheckoutService'
import { LocalFileStorage } from '@/vault/storage'

// These tests exercise committed lock and session transitions independently
// of HTTP authentication. The normal branch-access check still runs.
vi.mock('@/vault/file-mutation-policy', () => ({
  requireItemFileMutation: vi.fn(),
}))

describe('CAD checkout generation races', () => {
  const concurrent = new ConcurrentTestDatabase()
  const request = new Request('http://localhost')
  const storage = new LocalFileStorage('unused-cad-race-vault')

  beforeAll(() => concurrent.setup())
  afterEach(() => concurrent.cleanup())
  afterAll(() => concurrent.teardown())

  async function contender() {
    const { user, designId } = await concurrent.seedScope('cad-fence')
    const branch = await BranchService.createWorkspaceBranch(
      designId,
      user.id,
      'CAD',
    )
    const { item } = await CheckoutService.createOnBranch(
      { designId, itemNumber: 'CAD-ROOT', itemType: 'Part', name: 'CAD root' },
      branch.id,
      'Create CAD root',
      user.id,
    )
    const checkout = await CheckoutService.checkout(
      {
        itemMasterId: item.masterId,
        branchId: branch.id,
      },
      user.id,
    )
    const manifest = {
      protocolVersion: 1,
      checkout: {
        checkoutId: checkout.id,
        checkoutGeneration: checkout.checkoutGeneration,
        branchId: branch.id,
        rootItemId: item.id,
        rootItemMasterId: item.masterId,
      },
      rootBomState: 'assembly_partial',
      source: { application: 'CAD race test' },
      occurrences: [],
      files: [],
    }
    return { user, manifest }
  }

  it('serializes two different prepare requests for one checkout generation', async () => {
    const { user, manifest } = await contender()
    const outcomes = await Promise.allSettled([
      CadCheckinService.prepare(request, user.id, manifest),
      CadCheckinService.prepare(request, user.id, {
        ...manifest,
        source: { application: 'Other CAD document' },
      }),
    ])
    expect(
      outcomes.filter((outcome) => outcome.status === 'fulfilled'),
    ).toHaveLength(1)
    expect(
      outcomes.filter((outcome) => outcome.status === 'rejected'),
    ).toHaveLength(1)
  })

  it('serializes abort against finalize', async () => {
    const { user, manifest } = await contender()
    vi.spyOn(FileService, 'getStorage').mockResolvedValue(storage)
    const { sessionId } = await CadCheckinService.prepare(
      request,
      user.id,
      manifest,
    )
    const outcomes = await Promise.allSettled([
      CadCheckinService.finalize(request, sessionId, user.id),
      CadCheckinService.abort(sessionId, user.id),
    ])
    expect(
      outcomes.filter((outcome) => outcome.status === 'fulfilled'),
    ).toHaveLength(1)
    const [session] = await concurrent.db
      .select()
      .from(cadCheckinSessions)
      .where(eq(cadCheckinSessions.id, sessionId))
    expect(['aborted', 'finalized']).toContain(session?.status)
  })

  it('rejects a prepared session after the root is checked out again by the same user', async () => {
    const { user, manifest } = await contender()
    const { sessionId } = await CadCheckinService.prepare(
      request,
      user.id,
      manifest,
    )
    const { rootItemMasterId, branchId, checkoutGeneration } = manifest.checkout
    await CheckoutService.checkin(
      rootItemMasterId,
      branchId,
      user.id,
      checkoutGeneration!,
    )
    const current = await CheckoutService.checkout(
      { itemMasterId: rootItemMasterId, branchId },
      user.id,
    )
    expect(current.checkoutGeneration).not.toBe(checkoutGeneration)
    await expect(
      CadCheckinService.finalize(request, sessionId, user.id),
    ).rejects.toThrow('Checkout generation changed')
    await expect(CadCheckinService.abort(sessionId, user.id)).rejects.toThrow(
      'CAD root checkout generation changed',
    )
    const status = await CheckoutService.getCheckoutStatus(
      rootItemMasterId,
      branchId,
    )
    expect(status.branchItem?.checkoutGeneration).toBe(
      current.checkoutGeneration,
    )
  })

  it('prevents a displaced finalize from publishing or resetting its successor', async () => {
    const { user, manifest } = await contender()
    const { sessionId } = await CadCheckinService.prepare(
      request,
      user.id,
      manifest,
    )
    let enter!: () => void
    let resume!: () => void
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    const paused = new Promise<void>((resolve) => {
      resume = resolve
    })
    vi.spyOn(FileService, 'getStorage')
      .mockImplementationOnce(async () => {
        enter()
        await paused
        return storage
      })
      .mockResolvedValue(storage)
    const old = CadCheckinService.finalize(request, sessionId, user.id)
    const rejected = expect(old).rejects.toThrow()
    try {
      await Promise.race([entered, old])
      await concurrent.db
        .update(cadCheckinSessions)
        .set({ updatedAt: new Date(Date.now() - 31 * 60_000) })
        .where(eq(cadCheckinSessions.id, sessionId))
      await expect(
        CadCheckinService.finalize(request, sessionId, user.id),
      ).resolves.toMatchObject({ success: true, checkoutReleased: true })
    } finally {
      resume()
      await rejected
    }
    const [session] = await concurrent.db
      .select()
      .from(cadCheckinSessions)
      .where(eq(cadCheckinSessions.id, sessionId))
    expect(session?.status).toBe('finalized')
  })
})
