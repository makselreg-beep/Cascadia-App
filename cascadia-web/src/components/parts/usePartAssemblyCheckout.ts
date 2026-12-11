// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import type { AssemblyCheckoutSummary } from './PartAssemblyCheckoutResult'
import { requestAssemblyCheckout } from '@/api/assembly-checkout'
import { apiFetch } from '@/api/client'
import { forgetItemCheckout, rememberItemCheckout } from '@/hooks/useEditLock'
import { useInvalidateResources } from '@/query'
import type { AssemblyCheckout } from '@/api/assembly-checkout'

type Claim = Extract<
  AssemblyCheckout['checkouts'][number],
  { status: 'acquired' }
>

function assemblyKey(masterId: string, branchId: string) {
  return `cascadia:assembly-checkout:${branchId}:${masterId}`
}

export function assemblyCheckoutClaims(
  masterId: string,
  branchId: string,
): Array<Claim> {
  const stored = sessionStorage.getItem(assemblyKey(masterId, branchId))
  return stored ? (JSON.parse(stored) as Array<Claim>) : []
}

export async function checkinPartAssembly(masterId: string, branchId: string) {
  const key = assemblyKey(masterId, branchId)
  const claims = assemblyCheckoutClaims(masterId, branchId)
  let failure: unknown
  for (const claim of claims) {
    try {
      await apiFetch(`/api/v1/items/${claim.itemId}/checkin`, {
        method: 'POST',
        body: JSON.stringify({
          branchId: claim.branchId,
          checkoutGeneration: claim.checkoutGeneration,
        }),
      })
      forgetItemCheckout(claim.itemId, claim.branchId, claim.checkoutGeneration)
      const remaining = assemblyCheckoutClaims(masterId, branchId).filter(
        (held) => held.checkoutGeneration !== claim.checkoutGeneration,
      )
      if (remaining.length > 0)
        sessionStorage.setItem(key, JSON.stringify(remaining))
      else sessionStorage.removeItem(key)
    } catch (error) {
      failure ??= error
    }
  }
  if (failure) throw failure
}

export function usePartAssemblyCheckout() {
  const invalidate = useInvalidateResources()
  return async (
    rootItemId: string,
    rootMasterId: string | undefined,
    branchId: string,
    captureRoot: (itemId: string, branchId: string, generation: string) => void,
  ): Promise<{ currentItemId?: string; summary: AssemblyCheckoutSummary }> => {
    const result = await requestAssemblyCheckout({ rootItemId, branchId })
    const root = result.checkouts.find(
      (row) =>
        row.branchId === branchId &&
        (row.masterId === rootMasterId || row.itemId === rootItemId),
    )
    let acquired = 0
    const newClaims: Array<Claim> = []
    for (const row of result.checkouts) {
      if (row.status !== 'acquired') continue
      rememberItemCheckout(row.itemId, row.branchId, row.checkoutGeneration)
      newClaims.push(row)
      acquired++
    }
    if (root?.status === 'acquired') {
      captureRoot(rootItemId, branchId, root.checkoutGeneration)
    }
    if (newClaims.length > 0) {
      const masterId = rootMasterId ?? root?.masterId ?? rootItemId
      const previous = assemblyCheckoutClaims(masterId, branchId)
      const claims = new Map(
        previous.map((row) => [`${row.branchId}:${row.masterId}`, row]),
      )
      for (const row of newClaims)
        claims.set(`${row.branchId}:${row.masterId}`, row)
      sessionStorage.setItem(
        assemblyKey(masterId, branchId),
        JSON.stringify([...claims.values()]),
      )
    }

    // This also invalidates status queries for components whose pages have
    // already been visited, including alternate versions of the root.
    void invalidate('branch-items', 'parts', 'change-orders')
    return {
      currentItemId: root?.itemId,
      summary: {
        acquired,
        alreadyHeld: result.checkouts.length - acquired,
        libraryComponents: result.libraryComponents,
      },
    }
  }
}
