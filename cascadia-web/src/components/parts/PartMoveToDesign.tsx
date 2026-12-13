// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import type { operations } from '@/api/openapi-types.gen'
import { apiFetch } from '@/api/client'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui'
import {
  DesignSelector,
  getDesignDisplayText,
} from '@/components/versioning/DesignSelector'
import { useErrorHandler } from '@/hooks/useErrorHandler'
import { designListQuery, useResourceMutation } from '@/query'

type MoveOperation = operations['postApiV1PartsByIdMoveToDesign']
type MoveInput = MoveOperation['requestBody']['content']['application/json']
type MoveResponse =
  MoveOperation['responses'][200]['content']['application/json']

export function PartMoveToDesign({
  itemId,
  sourceDesignId,
  sourceDesignLabel,
}: {
  itemId: string
  sourceDesignId: string
  sourceDesignLabel: string
}) {
  const [source, setSource] = useState<{
    id: string
    label: string
  } | null>(null)
  const [targetId, setTargetId] = useState('')
  const [confirmation, setConfirmation] = useState<{
    id: string
    label: string
  } | null>(null)
  const designs = useQuery({ ...designListQuery(), enabled: source !== null })
  const { showSuccess } = useErrorHandler()
  const move = useResourceMutation({
    mutationFn: (body: MoveInput) =>
      apiFetch<MoveResponse>(`/api/v1/parts/${itemId}/move-to-design`, {
        method: 'POST',
        body: JSON.stringify(body),
        retry: false,
      }),
    invalidates: ['parts', 'branches'],
    onSuccess: () => {
      setSource(null)
      showSuccess('Part moved', 'The part now belongs to the selected Design.')
    },
  })

  const targets = (designs.data ?? []).filter(
    (design) =>
      design.id !== source?.id &&
      !design.isArchived &&
      design.designType !== 'Family',
  )
  const target = targets.find((design) => design.id === targetId)

  return (
    <Dialog
      open={source !== null}
      onOpenChange={(open) => {
        if (move.isPending) return
        setSource(
          open ? { id: sourceDesignId, label: sourceDesignLabel } : null,
        )
        setTargetId('')
        setConfirmation(null)
        move.reset()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">Move to Design</Button>
      </DialogTrigger>
      {source && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirmation ? 'Confirm Design transfer' : 'Move to Design'}
            </DialogTitle>
            <DialogDescription>
              {confirmation
                ? 'Confirm the source and destination before moving this part.'
                : 'Choose the Design that will own this part.'}
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] items-center gap-2 text-sm">
            <dt className="font-medium">Current Design</dt>
            <dd>{source.label}</dd>
            <dt className="font-medium">Target Design</dt>
            <dd>
              {confirmation ? (
                confirmation.label
              ) : (
                <DesignSelector
                  designs={targets}
                  value={targetId}
                  onChange={setTargetId}
                  placeholder="Select target Design"
                  required
                  disabled={targets.length === 0}
                />
              )}
            </dd>
          </dl>
          {designs.isPending && <p role="status">Loading Designs…</p>}
          {designs.isError && <p role="alert">{designs.error.message}</p>}
          {designs.isSuccess && targets.length === 0 && (
            <p>No target Designs are available.</p>
          )}
          {move.isError && (
            <div
              role="alert"
              className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100"
            >
              <p className="font-semibold">Part could not be moved</p>
              <p className="mt-1">{move.error.message}</p>
            </div>
          )}
          {move.isPending && (
            <p role="status" className="flex items-center gap-2 text-sm">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              Moving the part to the selected Design…
            </p>
          )}
          <DialogFooter>
            {confirmation ? (
              <>
                <Button
                  variant="outline"
                  disabled={move.isPending}
                  onClick={() => {
                    setConfirmation(null)
                    move.reset()
                  }}
                >
                  Back
                </Button>
                <Button
                  disabled={move.isPending}
                  onClick={() =>
                    move.mutate({
                      expectedSourceDesignId: source.id,
                      targetDesignId: confirmation.id,
                    })
                  }
                >
                  {move.isPending ? 'Moving…' : 'Confirm move'}
                </Button>
              </>
            ) : (
              <Button
                disabled={!target}
                onClick={() => {
                  if (target) {
                    setConfirmation({
                      id: target.id,
                      label: getDesignDisplayText(target),
                    })
                  }
                }}
              >
                Review move
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}
