// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { rememberItemCheckout, useEditLock } from './useEditLock'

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

beforeEach(() => {
  sessionStorage.clear()
  mocks.fetch.mockReset()
  mocks.refetch.mockReset().mockResolvedValue({ data: null })
})

function useBranchLock(branchId: string) {
  return useEditLock({
    itemId: 'item',
    context: { type: 'branch', branchId },
    currentUserId: 'user',
    editContext: null,
  })
}

it('adopts an explicit assembly response only in the matching mounted lock', () => {
  const { result } = renderHook(() => useBranchLock('first'))
  result.current.captureConfirmedCheckout('other-item', 'first', '99')
  result.current.captureConfirmedCheckout('item', 'second', '20')
  expect(result.current.getGeneration()).toBeUndefined()
  result.current.captureConfirmedCheckout('item', 'first', '10')
  expect(result.current.getGeneration()).toBe('10')
})

it('preserves the acquired generation for save and check-in after polling a later one', async () => {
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

it('retains a confirmed generation after remount and scopes it to the selected branch', async () => {
  mocks.fetch.mockResolvedValueOnce({
    data: { branchItem: { checkoutGeneration: '10', currentItemId: 'item' } },
  })
  const first = renderHook(() => useBranchLock('first'))
  await act(async () => {
    await first.result.current.acquire()
  })
  first.unmount()
  const refreshed = renderHook(({ branchId }) => useBranchLock(branchId), {
    initialProps: { branchId: 'first' },
  })
  expect(refreshed.result.current.getGeneration()).toBe('10')
  refreshed.rerender({ branchId: 'second' })
  expect(refreshed.result.current.getGeneration()).toBeUndefined()
  refreshed.rerender({ branchId: 'first' })
  expect(refreshed.result.current.getGeneration()).toBe('10')
  mocks.fetch.mockResolvedValueOnce({})
  await act(() => refreshed.result.current.checkin())
  expect(mocks.fetch).toHaveBeenLastCalledWith('/api/v1/items/item/checkin', {
    method: 'POST',
    body: JSON.stringify({ branchId: 'first', checkoutGeneration: '10' }),
  })
  mocks.fetch.mockResolvedValueOnce({
    data: { branchItem: { checkoutGeneration: '11', currentItemId: 'item' } },
  })
  await act(async () => {
    await refreshed.result.current.acquire()
  })
  expect(refreshed.result.current.getGeneration()).toBe('11')
})

it('does not record a rejected checkout or lose a previously confirmed token', async () => {
  const { result } = renderHook(() => useBranchLock('first'))
  const conflict = new Error('Part is checked out by Alex')
  mocks.fetch.mockRejectedValueOnce(conflict)
  await expect(result.current.acquire()).rejects.toBe(conflict)
  expect(result.current.getGeneration()).toBeUndefined()
  mocks.fetch.mockResolvedValueOnce({
    data: { branchItem: { checkoutGeneration: '10', currentItemId: 'item' } },
  })
  await result.current.acquire()
  mocks.fetch.mockRejectedValueOnce(conflict)
  await expect(result.current.acquire()).rejects.toBe(conflict)
  expect(result.current.getGeneration()).toBe('10')
})

it('does not replace the second branch token when the first branch responds late', async () => {
  rememberItemCheckout('item', 'second', '20')
  let confirm!: (value: unknown) => void
  mocks.fetch.mockReturnValueOnce(
    new Promise((resolve) => {
      confirm = resolve
    }),
  )
  const { result, rerender } = renderHook(
    ({ branchId }) => useBranchLock(branchId),
    {
      initialProps: { branchId: 'first' },
    },
  )
  const pending = result.current.acquire()
  rerender({ branchId: 'second' })
  confirm({
    data: { branchItem: { checkoutGeneration: '10', currentItemId: 'item' } },
  })
  await pending
  expect(result.current.getGeneration()).toBe('20')
  rerender({ branchId: 'first' })
  expect(result.current.getGeneration()).toBe('10')
})
