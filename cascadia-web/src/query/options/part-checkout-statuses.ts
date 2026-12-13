// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { queryOptions } from '@tanstack/react-query'
import { qk } from '../keys'
import type { ApiData } from '@/api/typed'
import { apiFetch } from '@/api/client'

const endpoint = '/api/v1/parts/checkout-statuses'
type PartStatuses = ApiData<typeof endpoint, 'post'>
export type PartCheckoutStatus = PartStatuses['statuses'][number]

export function partCheckoutStatusesQuery(
  itemIds: Array<string>,
  branchId?: string,
) {
  const ids = [...new Set(itemIds)].sort()
  return queryOptions({
    queryKey: qk.list('branch-items', { partCheckoutIds: ids, branchId }),
    enabled: ids.length > 0,
    staleTime: 0,
    refetchInterval: 15_000,
    queryFn: async () => {
      const { data } = await apiFetch<{ data: PartStatuses }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ itemIds: ids, branchId }),
      })
      return new Map(data.statuses.map((row) => [row.itemId, row]))
    },
  })
}

export function partCheckoutLabel(row: PartCheckoutStatus): string {
  switch (row.status) {
    case 'library':
      return 'Library'
    case 'own':
      return 'Checked out by you'
    case 'other':
      return `Checked out by ${row.ownerName || 'another user'}`
    case 'available':
      return 'Available'
  }
}
