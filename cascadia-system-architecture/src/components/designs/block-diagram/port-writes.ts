// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import type { ItemEditContext } from '@/hooks/useEditLock'
import type { SystemPortDirection } from '@/items/types/system-element'
import type { ConnectFormValues } from './BlockDiagramDialogs'
import { rememberedItemCheckout } from '@/hooks/useEditLock'
import { apiFetch } from '@/api/client'

interface PortEnd {
  elementItemId: string
  portId?: string
}

interface PortValues {
  name: string
  direction: SystemPortDirection
}

export interface DiagramPortScope {
  branchId?: string
  generations: ReadonlyMap<string, string | undefined>
  createdPorts: Map<string, string>
}

export async function captureDiagramPortScope(
  ends: ReadonlyArray<PortEnd>,
  branchId: string | undefined,
  getEditContext: (itemId: string) => Promise<ItemEditContext | null>,
): Promise<DiagramPortScope> {
  const entries = await Promise.all(
    ends.map(async ({ elementItemId }) => {
      const context = branchId ? null : await getEditContext(elementItemId)
      if (
        !branchId &&
        (!context || context.isMainProtected || context.isBranchLocked)
      ) {
        throw new Error(
          'Open the element on an editable branch to edit its ports.',
        )
      }
      const requiresCheckout =
        branchId ||
        context?.checkedOutBy ||
        (context?.branchType && context.branchType !== 'main')
      const lockBranchId = branchId ?? context?.lockBranchId
      const generation =
        requiresCheckout && lockBranchId
          ? rememberedItemCheckout(elementItemId, lockBranchId)
          : undefined
      if (requiresCheckout && !generation) {
        throw new Error('Open the element and check it out to edit its ports.')
      }
      return [elementItemId, generation] as const
    }),
  )
  return { branchId, generations: new Map(entries), createdPorts: new Map() }
}

export function writeDiagramPort(
  scope: DiagramPortScope,
  elementItemId: string,
  operation:
    | { method: 'POST'; values: PortValues }
    | { method: 'PUT'; portId: string; values: PortValues }
    | { method: 'DELETE'; portId: string },
) {
  if (!scope.generations.has(elementItemId)) {
    throw new Error('Reopen the dialog to capture the element checkout.')
  }
  const generation = scope.generations.get(elementItemId)
  const base = `/api/v1/system-elements/${elementItemId}/ports`
  const path = 'portId' in operation ? `${base}/${operation.portId}` : base
  const { branchId } = scope
  return apiFetch<{ data: { port: { id: string } } }>(
    operation.method === 'DELETE' && branchId
      ? `${path}?${new URLSearchParams({ branchId })}`
      : path,
    {
      method: operation.method,
      headers: generation ? { 'checkout-generation': generation } : undefined,
      body:
        'values' in operation
          ? JSON.stringify({ ...operation.values, branchId })
          : undefined,
      retry: false,
    },
  )
}

async function resolveDiagramPortEnd(
  scope: DiagramPortScope,
  end: PortEnd,
  values: PortValues | null,
) {
  const elementId = end.elementItemId
  const existing = end.portId ?? scope.createdPorts.get(elementId)
  if (existing) return { elementId, portId: existing }
  if (!values) throw new Error('Provide a name and direction for the new port.')
  const { data } = await writeDiagramPort(scope, elementId, {
    method: 'POST',
    values,
  })
  scope.createdPorts.set(elementId, data.port.id)
  return { elementId, portId: data.port.id }
}

export async function attachDiagramPort(
  scope: DiagramPortScope,
  path: string,
  end: PortEnd,
  values: PortValues,
) {
  const resolved = await resolveDiagramPortEnd(scope, end, values)
  return apiFetch(path, {
    method: 'POST',
    body: JSON.stringify({ end: resolved, branchId: scope.branchId }),
    retry: false,
  })
}

export async function connectDiagramPorts(
  scope: DiagramPortScope,
  path: string,
  ends: ReadonlyArray<PortEnd>,
  { name, kind, newPorts }: ConnectFormValues,
) {
  const resolvedEnds = []
  for (const [index, end] of ends.entries()) {
    resolvedEnds.push(
      await resolveDiagramPortEnd(scope, end, newPorts[index] ?? null),
    )
  }
  return apiFetch(path, {
    method: 'POST',
    body: JSON.stringify({
      name,
      kind,
      ends: resolvedEnds,
      branchId: scope.branchId,
    }),
    retry: false,
  })
}
