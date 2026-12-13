// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import {
  partCheckoutLabel,
  partCheckoutStatusesQuery,
} from './part-checkout-statuses'

afterEach(() => vi.unstubAllGlobals())

it('labels the four server states without needing a generation', () => {
  expect(
    partCheckoutLabel({ itemId: 'a', status: 'available', ownerName: null }),
  ).toBe('Available')
  expect(
    partCheckoutLabel({ itemId: 'b', status: 'own', ownerName: null }),
  ).toBe('Checked out by you')
  expect(
    partCheckoutLabel({ itemId: 'c', status: 'other', ownerName: 'Alex' }),
  ).toBe('Checked out by Alex')
  expect(
    partCheckoutLabel({ itemId: 'd', status: 'library', ownerName: null }),
  ).toBe('Library')
})

it('reads a page in one request and leaves missing statuses unknown', async () => {
  const row = { itemId: 'second', status: 'own', ownerName: null }
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ data: { statuses: [row] } }))
  vi.stubGlobal('fetch', fetch)
  const options = partCheckoutStatusesQuery(
    ['second', 'first', 'second'],
    'eco',
  )
  const client = new QueryClient()
  const result = await client.fetchQuery(options)
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/parts/checkout-statuses',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ itemIds: ['first', 'second'], branchId: 'eco' }),
    }),
  )
  expect(result.get('second')).toEqual(row)
  expect(result.has('first')).toBe(false)
})
