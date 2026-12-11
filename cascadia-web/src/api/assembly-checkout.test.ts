// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { afterEach, expect, it, vi } from 'vitest'
import { requestAssemblyCheckout } from './assembly-checkout'

const rootItemId = '00000000-0000-4000-8000-000000000001'
const itemId = '00000000-0000-4000-8000-000000000002'
const branchId = '00000000-0000-4000-8000-000000000003'
const failure = {
  error: {
    code: 'RESOURCE_LOCKED',
    message: 'Component PN-200 is locked.',
    component: { itemId, branchId },
  },
}

afterEach(() => vi.unstubAllGlobals())

it('uses the assembly endpoint with the exact root and branch IDs', async () => {
  const data = { checkouts: [], libraryComponents: [] }
  const fetch = vi.fn().mockResolvedValue(Response.json({ data }))
  vi.stubGlobal('fetch', fetch)
  await expect(
    requestAssemblyCheckout({ rootItemId, branchId }),
  ).resolves.toEqual(data)
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/items/checkout-assembly',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootItemId, branchId }),
    },
  )
})

it.each([true, false])(
  'shows the part number and only a permitted holder (%s)',
  async (permitted) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(failure, { status: 423 }))
      .mockResolvedValueOnce(
        permitted
          ? Response.json({
              data: {
                status: { isCheckedOut: true, checkedOutBy: { name: 'Alex' } },
              },
            })
          : Response.json(
              { error: { code: 'PERMISSION_DENIED' } },
              { status: 403 },
            ),
      )
    vi.stubGlobal('fetch', fetch)
    await expect(
      requestAssemblyCheckout({ rootItemId, branchId }),
    ).rejects.toMatchObject({
      httpStatus: 423,
      message: permitted
        ? 'Component PN-200 is locked. Current holder: Alex.'
        : failure.error.message,
    })
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      `/api/v1/items/${itemId}/checkout?branchId=${branchId}`,
      expect.anything(),
    )
    expect(fetch).toHaveBeenCalledTimes(2)
  },
)
