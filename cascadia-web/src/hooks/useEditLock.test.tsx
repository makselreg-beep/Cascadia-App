// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useEditLock } from './useEditLock'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  refetch: vi.fn(),
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ refetch: mocks.refetch }),
}))
vi.mock('@/api/client', () => ({ apiFetch: mocks.fetch }))
vi.mock('@/query', () => ({
  authSessionQuery: () => ({}),
  itemEditContextQuery: () => ({}),
}))
vi.mock('@/query/options/checkout', () => ({ itemCheckoutQuery: () => ({}) }))

it('preserves the acquired generation for save and check-in after polling a later one', async () => {
  sessionStorage.clear()
  mocks.fetch
    .mockResolvedValueOnce({
      data: { branchItem: { checkoutGeneration: '10', currentItemId: 'item' } },
    })
    .mockResolvedValueOnce({})
  mocks.refetch.mockResolvedValue({
    data: { isCheckedOut: true, branchItem: { checkoutGeneration: '11' } },
  })
  const { result } = renderHook(() =>
    useEditLock({
      itemId: 'item',
      context: { type: 'branch', branchId: 'branch' },
      currentUserId: 'user',
      editContext: null,
    }),
  )

  await act(() => result.current.acquire())
  expect(result.current.getGeneration()).toBe('10')
  await act(() => result.current.checkin())
  expect(mocks.fetch).toHaveBeenLastCalledWith('/api/v1/items/item/checkin', {
    method: 'POST',
    body: JSON.stringify({ branchId: 'branch', checkoutGeneration: '10' }),
  })
  expect(result.current.getGeneration()).toBeUndefined()
})
