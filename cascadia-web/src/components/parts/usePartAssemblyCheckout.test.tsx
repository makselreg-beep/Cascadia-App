// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  assemblyCheckoutClaims,
  checkinPartAssembly,
  usePartAssemblyCheckout,
} from './usePartAssemblyCheckout'
import type { ReactNode } from 'react'
import { requestAssemblyCheckout } from '@/api/assembly-checkout'
import {
  rememberItemCheckout,
  rememberedItemCheckout,
} from '@/hooks/useEditLock'
import { itemCheckoutQuery } from '@/query/options/checkout'

vi.mock('@/api/assembly-checkout', () => ({ requestAssemblyCheckout: vi.fn() }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRouter: () => ({ invalidate: () => Promise.resolve() }),
}))

beforeEach(() => {
  sessionStorage.clear()
  vi.resetAllMocks()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function fixture() {
  const client = new QueryClient()
  const { result } = renderHook(usePartAssemblyCheckout, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  return { result, client }
}

it('preserves individual generations and refreshes every checkout status', async () => {
  const { result, client } = fixture()
  const root = { itemId: 'root-copy', masterId: 'root-master', branchId: 'eco' }
  const child = {
    itemId: 'child-copy',
    masterId: 'child-master',
    branchId: 'external',
  }
  const held = { itemId: 'held', masterId: 'held-master', branchId: 'eco' }
  const otherHeld = { itemId: 'other-held', masterId: 'other', branchId: 'eco' }
  const library = { itemId: 'library', masterId: 'lib-master', branchId: 'lib' }
  rememberItemCheckout(held.itemId, held.branchId, '19')
  rememberItemCheckout(child.itemId, 'eco', '37')
  const statusKeys = [root, child, held].map(
    ({ itemId, branchId }) => itemCheckoutQuery(itemId, branchId).queryKey,
  )
  for (const key of statusKeys)
    client.setQueryData(key, { isCheckedOut: false })
  vi.mocked(requestAssemblyCheckout).mockResolvedValue({
    checkouts: [
      { ...root, status: 'acquired', checkoutGeneration: '9007199254740993' },
      { ...child, status: 'acquired', checkoutGeneration: '42' },
      { ...held, status: 'alreadyHeld' },
      { ...otherHeld, status: 'alreadyHeld' },
    ],
    libraryComponents: [library],
  })
  const capture = vi.fn(rememberItemCheckout)
  const resultSummary = await result.current(
    'root-original',
    root.masterId,
    root.branchId,
    capture,
  )

  expect(resultSummary).toEqual({
    currentItemId: root.itemId,
    summary: { acquired: 2, alreadyHeld: 2, libraryComponents: [library] },
  })
  expect(capture).toHaveBeenCalledExactlyOnceWith(
    'root-original',
    'eco',
    '9007199254740993',
  )
  expect(rememberedItemCheckout('root-original', 'eco')).toBe(
    '9007199254740993',
  )
  expect(rememberedItemCheckout(root.itemId, root.branchId)).toBe(
    '9007199254740993',
  )
  expect(rememberedItemCheckout(child.itemId, child.branchId)).toBe('42')
  expect(rememberedItemCheckout(child.itemId, 'eco')).toBe('37')
  expect(rememberedItemCheckout(held.itemId, held.branchId)).toBe('19')
  expect(
    rememberedItemCheckout(otherHeld.itemId, otherHeld.branchId),
  ).toBeUndefined()
  expect(
    rememberedItemCheckout(library.itemId, library.branchId),
  ).toBeUndefined()
  for (const key of statusKeys)
    expect(client.getQueryState(key)?.isInvalidated).toBe(true)
  const fetch = vi
    .fn()
    .mockImplementation(() => Promise.resolve(Response.json({ data: {} })))
  vi.stubGlobal('fetch', fetch)
  await checkinPartAssembly(root.masterId, root.branchId)
  expect(
    fetch.mock.calls.map(([url, args]) => [url, JSON.parse(String(args.body))]),
  ).toEqual([
    [
      '/api/v1/items/root-copy/checkin',
      { branchId: 'eco', checkoutGeneration: '9007199254740993' },
    ],
    [
      '/api/v1/items/child-copy/checkin',
      { branchId: 'external', checkoutGeneration: '42' },
    ],
  ])
  expect(assemblyCheckoutClaims(root.masterId, root.branchId)).toEqual([])
  expect(rememberedItemCheckout(held.itemId, held.branchId)).toBe('19')
})

it('does not capture a generation for an already-held root', async () => {
  const { result } = fixture()
  const capture = vi.fn()
  vi.mocked(requestAssemblyCheckout).mockResolvedValue({
    checkouts: [
      {
        itemId: 'root',
        masterId: 'master',
        branchId: 'eco',
        status: 'alreadyHeld',
      },
    ],
    libraryComponents: [],
  })
  await result.current('root', 'master', 'eco', capture)
  expect(capture).not.toHaveBeenCalled()
  expect(rememberedItemCheckout('root', 'eco')).toBeUndefined()
})
