// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { BRANCH_TYPES } from '@cascadia/commons/versioning/branch-types'
import type { VersionContext } from '@/hooks/useVersionContext'
import type { BranchDetail } from '@/query/options/branches'
import { apiFetch } from '@/api/client'

export type ItemDeleteIntent =
  | { kind: 'item' }
  | { kind: 'branch'; branchId: string }
  | {
      kind: 'change-order'
      changeOrderId: string
      itemMasterId: string
    }

export interface ItemBranchActions {
  needsCheckout: boolean
  editButtonLabel: 'Edit' | 'Edit on Branch' | 'Revise'
  deleteButtonLabel: 'Delete' | 'Remove from ECO'
  deleteIntent: ItemDeleteIntent
  deleteTitle: string
  deleteDescription: string
}

/**
 * One policy for the action buttons shared by every version-aware Item page.
 * The server decides whether main is protected for the Item's configured
 * lifecycle; the client only translates that answer and the selected version
 * context into consistent labels and API intent.
 */
export function resolveItemBranchActions({
  itemLabel,
  itemNumber,
  itemMasterId,
  isCreateMode,
  isReleasedFamily,
  isMainProtected,
  existsOnMain,
  context,
  branch,
}: {
  itemLabel: string
  itemNumber?: string
  itemMasterId?: string
  isCreateMode: boolean
  isReleasedFamily: boolean
  isMainProtected: boolean
  existsOnMain?: boolean
  context: VersionContext
  branch?: BranchDetail
}): ItemBranchActions {
  const itemDisplay = itemNumber || `this ${itemLabel.toLowerCase()}`
  const needsCheckout =
    !isCreateMode && context.type === 'main' && isMainProtected
  const editButtonLabel = needsCheckout
    ? isReleasedFamily
      ? 'Revise'
      : 'Edit on Branch'
    : 'Edit'

  if (
    context.type === 'branch' &&
    context.branchId &&
    branch?.branchType === BRANCH_TYPES.changeOrder &&
    branch.changeOrderItemId &&
    itemMasterId
  ) {
    return {
      needsCheckout,
      editButtonLabel,
      deleteButtonLabel: 'Remove from ECO',
      deleteIntent: {
        kind: 'change-order',
        changeOrderId: branch.changeOrderItemId,
        itemMasterId,
      },
      deleteTitle: `Remove ${itemLabel} from ECO`,
      deleteDescription:
        `Remove ${itemDisplay} from ${branch.name}? ` +
        `Its unreleased changes and checkout on this ECO will be discarded. ` +
        (existsOnMain === false
          ? `This ${itemLabel.toLowerCase()} exists only on this ECO; there is no version on main to preserve.`
          : existsOnMain === true
            ? `The ${itemLabel} on main will not be deleted.`
            : `Confirm that you want to discard this ECO's version of the ${itemLabel.toLowerCase()}.`),
    }
  }

  if (context.type === 'branch' && context.branchId) {
    return {
      needsCheckout,
      editButtonLabel,
      deleteButtonLabel: 'Delete',
      deleteIntent: { kind: 'branch', branchId: context.branchId },
      deleteTitle: `Delete ${itemLabel} on Branch`,
      deleteDescription:
        `Delete ${itemDisplay} on ${branch?.name ?? 'this branch'}? ` +
        (existsOnMain === false
          ? `This ${itemLabel.toLowerCase()} exists only on this branch; there is no version on main to preserve.`
          : existsOnMain === true
            ? `The ${itemLabel} on main will not be deleted until the branch is formally applied.`
            : `The selected branch version of the ${itemLabel.toLowerCase()} will be discarded.`),
    }
  }

  return {
    needsCheckout,
    editButtonLabel,
    deleteButtonLabel: 'Delete',
    deleteIntent: { kind: 'item' },
    deleteTitle: `Delete ${itemLabel}`,
    deleteDescription: `Are you sure you want to delete ${itemDisplay}? This action cannot be undone.`,
  }
}

/** Execute the delete semantics selected by resolveItemBranchActions. */
export function deleteItemByIntent({
  itemId,
  mainDeletePath,
  intent,
  checkoutGeneration,
}: {
  itemId: string
  mainDeletePath: string
  checkoutGeneration?: string
  intent: ItemDeleteIntent
}): Promise<unknown> {
  if (intent.kind === 'change-order') {
    const query = new URLSearchParams({
      itemMasterId: intent.itemMasterId,
      discardBranchChanges: 'true',
    })
    return apiFetch(
      `/api/v1/change-orders/${intent.changeOrderId}/affected-items?${query}`,
      { method: 'DELETE' },
    )
  }

  if (intent.kind === 'branch') {
    const query = new URLSearchParams({ branchId: intent.branchId })
    return apiFetch(`/api/v1/items/${itemId}?${query}`, {
      method: 'DELETE',
      headers: checkoutGeneration
        ? { 'checkout-generation': checkoutGeneration }
        : undefined,
    })
  }

  return apiFetch(mainDeletePath, { method: 'DELETE' })
}
