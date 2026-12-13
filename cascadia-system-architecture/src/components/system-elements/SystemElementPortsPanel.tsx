// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC
/**
 * The ports of a system element, on the element's own page: its named
 * connection points, which the design's interfaces attach to. The same
 * list the block diagram draws down the block's edges, and edited through
 * the same endpoints.
 *
 * A port is a field of the element's row, so the panel edits the row the
 * page is showing — the working copy when the page is on a branch — and is
 * editable exactly when the element is.
 */
import { useState } from 'react'
import { Pencil, Plus } from 'lucide-react'
import type { SystemPort } from '@/items/types/system-element'
import { SYSTEM_PORT_DIRECTION_LABELS } from '@/items/types/system-element'
import { apiFetch } from '@/api/client'
import { PortDialog } from '@/components/designs/block-diagram/BlockDiagramDialogs'
import { useErrorHandler } from '@/hooks/useErrorHandler'
import { useResourceMutation } from '@/query'
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui'

interface SystemElementPortsPanelProps {
  elementId: string
  /** "SE-000001 Power", for the dialogs. */
  elementLabel: string
  ports: Array<SystemPort>
  branchId?: string
  getCheckoutGeneration: () => string | undefined
  requiresCheckout: boolean
  isEditable?: boolean
}

interface PortEdit {
  port: SystemPort | null
  elementId: string
  branchId?: string
  checkoutGeneration?: string
}

export function SystemElementPortsPanel({
  elementId,
  elementLabel,
  ports,
  branchId,
  getCheckoutGeneration,
  requiresCheckout,
  isEditable = false,
}: SystemElementPortsPanelProps) {
  const { handleError } = useErrorHandler()
  const [editing, setEditing] = useState<PortEdit | null>(null)
  const write = useResourceMutation({
    mutationFn: (request: { title: string; run: () => Promise<unknown> }) =>
      request.run(),
    invalidates: ['system-elements'],
    onSuccess: () => setEditing(null),
    onError: (error, request) => handleError(error, { title: request.title }),
  })
  const sorted = [...ports].sort((a, b) => a.name.localeCompare(b.name))

  const canWrite = (checkoutGeneration: string | undefined) => {
    if (!isEditable) return false
    if (requiresCheckout && !checkoutGeneration) {
      handleError(new Error('Reopen the element checkout to edit its ports.'), {
        title: 'Checkout required',
      })
      return false
    }
    return true
  }

  const openEditor = (port: SystemPort | null) => {
    const checkoutGeneration = getCheckoutGeneration()
    if (!canWrite(checkoutGeneration)) return
    setEditing({ port, elementId, branchId, checkoutGeneration })
  }

  const submit = (
    method: 'POST' | 'PUT' | 'DELETE',
    title: string,
    values?: { name: string; direction: SystemPort['direction'] },
  ) => {
    if (
      !editing ||
      editing.elementId !== elementId ||
      editing.branchId !== branchId ||
      !canWrite(editing.checkoutGeneration)
    ) {
      return
    }

    const base = `/api/v1/system-elements/${editing.elementId}/ports`
    const path = editing.port ? `${base}/${editing.port.id}` : base
    const url =
      method === 'DELETE' && editing.branchId
        ? `${path}?${new URLSearchParams({ branchId: editing.branchId })}`
        : path
    write.mutate({
      title,
      run: () =>
        apiFetch(url, {
          method,
          headers: editing.checkoutGeneration
            ? { 'checkout-generation': editing.checkoutGeneration }
            : undefined,
          body: values
            ? JSON.stringify({ ...values, branchId: editing.branchId })
            : undefined,
        }),
    })
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle>Ports</CardTitle>
            <CardDescription>
              The connection points interfaces attach to
            </CardDescription>
          </div>
          {isEditable && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => openEditor(null)}
            >
              <Plus className="h-4 w-4 mr-2" />
              Add port
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {sorted.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            This element has no ports yet
          </p>
        ) : (
          <ul className="divide-y">
            {sorted.map((port) => (
              <li
                key={port.id}
                className="flex items-center justify-between py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm">{port.name}</span>
                  <Badge variant="outline" className="text-xs">
                    {SYSTEM_PORT_DIRECTION_LABELS[port.direction]}
                  </Badge>
                  {port.description && (
                    <span className="text-sm text-slate-600 dark:text-slate-400">
                      {port.description}
                    </span>
                  )}
                </div>
                {isEditable && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => openEditor(port)}
                    title="Edit port"
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      {editing && (
        <PortDialog
          title={editing.port ? `Port ${editing.port.name}` : 'Add port'}
          elementLabel={elementLabel}
          existing={editing.port ?? undefined}
          submitLabel={editing.port ? 'Save' : 'Add port'}
          busy={write.isPending}
          onClose={() => setEditing(null)}
          onSubmit={(values) =>
            editing.port
              ? submit('PUT', 'Could not update the port', values)
              : submit('POST', 'Could not add the port', values)
          }
          onDelete={
            editing.port
              ? () => submit('DELETE', 'Could not delete the port')
              : undefined
          }
        />
      )}
    </Card>
  )
}
