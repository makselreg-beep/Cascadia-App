// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { ChevronDown, Lock, LockOpen } from 'lucide-react'
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui'

export type PartCheckoutMode = 'assembly' | 'item'

export function PartCheckoutAction({
  checkedOut,
  heldByMe,
  owner,
  canCheckout,
  busy,
  onCheckout,
  onCheckin,
}: {
  checkedOut: boolean
  heldByMe: boolean
  owner?: string
  canCheckout: boolean
  busy: boolean
  onCheckout: (mode: PartCheckoutMode) => void
  onCheckin: () => void
}) {
  if (checkedOut) {
    return heldByMe ? (
      <>
        {canCheckout && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onCheckout('assembly')}
          >
            <Lock className="mr-2 h-4 w-4" />
            Checkout assembly
          </Button>
        )}
        <Button variant="outline" disabled={busy} onClick={onCheckin}>
          <LockOpen className="h-4 w-4 mr-2" />
          Check-in
        </Button>
      </>
    ) : (
      <Badge variant="outline">
        <Lock className="h-3 w-3 mr-1" />
        Locked by {owner ?? 'another user'}
      </Badge>
    )
  }
  if (!canCheckout) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" disabled={busy}>
          <Lock className="mr-2 h-4 w-4" />
          Checkout
          <ChevronDown className="ml-2 h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onCheckout('assembly')}>
          Checkout assembly
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onCheckout('item')}>
          Checkout this part only
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
