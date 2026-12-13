// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { z } from 'zod'
import { ApiError, apiErrorFromResponse, apiFetch } from './client'
import type { ApiData, ApiJson } from './typed'
import type { paths } from './openapi-types.gen'
import type { CheckoutStatus } from '@cascadia/commons/services/types/checkout'

const path = '/api/v1/items/checkout-assembly'
type CheckoutInput =
  paths[typeof path]['post']['requestBody']['content']['application/json']
export type AssemblyCheckout = ApiData<typeof path, 'post'>

const lockedComponent = z.object({
  error: z.object({
    component: z.object({
      itemId: z.string().uuid(),
      branchId: z.string().uuid(),
    }),
  }),
})

async function checkoutError(response: Response): Promise<ApiError> {
  if (response.status !== 423) return apiErrorFromResponse(response)

  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null)
  const error = await apiErrorFromResponse(response)
  const parsed = lockedComponent.safeParse(body)
  if (!parsed.success) return error

  const { itemId, branchId } = parsed.data.error.component
  // The regular checkout status endpoint controls whether the caller can
  // see a holder. The conflict remains useful if that read is refused.
  const status = await apiFetch<{ data: { status: CheckoutStatus } }>(
    `/api/v1/items/${itemId}/checkout?branchId=${branchId}`,
    { retry: false },
  ).catch(() => undefined)
  const holder = status?.data.status.checkedOutBy
  const name = holder?.name || holder?.email
  if (!name) return error

  return new ApiError(
    error.code,
    `${error.message} Current holder: ${name}.`,
    error.httpStatus,
    error.fieldErrors,
    error.requestId,
  )
}

export async function requestAssemblyCheckout(
  input: CheckoutInput,
): Promise<AssemblyCheckout> {
  // A response lost after commit may be followed by alreadyHeld. Repeating
  // this POST automatically would hide the lost generation from the caller.
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw await checkoutError(response)
  const result = (await response.json()) as ApiJson<typeof path, 'post'>
  return result.data
}
