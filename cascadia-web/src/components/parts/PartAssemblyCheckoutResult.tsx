// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { Link } from '@tanstack/react-router'
import type { AssemblyCheckout } from '@/api/assembly-checkout'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui'

export interface AssemblyCheckoutSummary {
  acquired: number
  alreadyHeld: number
  libraryComponents: AssemblyCheckout['libraryComponents']
}

export function PartAssemblyCheckoutResult({
  summary,
  onClose,
}: {
  summary: AssemblyCheckoutSummary
  onClose: () => void
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Assembly checkout complete</DialogTitle>
          <DialogDescription>
            {summary.acquired} acquired · {summary.alreadyHeld} already held by
            you · {summary.libraryComponents.length} Library excluded
          </DialogDescription>
        </DialogHeader>
        {summary.libraryComponents.length > 0 && (
          <section aria-label="Library components">
            <p className="text-sm font-medium">
              Library components available without checkout
            </p>
            <ul className="mt-2 max-h-40 space-y-1 overflow-auto text-sm">
              {summary.libraryComponents.map(({ itemId, branchId }) => (
                <li key={`${branchId}:${itemId}`}>
                  <Link
                    className="text-primary underline underline-offset-2"
                    to="/parts/$id"
                    params={{ id: itemId }}
                    search={{ branch: branchId }}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {itemId}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
