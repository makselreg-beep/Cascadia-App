// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PartAttachmentPanel } from './PartAttachmentPanel'
import type { ReactNode } from 'react'
import { apiFetch } from '@/api/client'

const mocks = vi.hoisted(() => ({
  rows: [
    {
      id: 'link',
      partId: 'attached',
      isOutput: false,
      inheritToMBOM: false,
      part: {
        id: 'attached',
        itemNumber: 'P-01',
        name: 'Housing',
        revision: 'A',
      },
    },
  ],
  candidates: [{ id: 'new', itemNumber: 'P-02', name: 'Cover', revision: 'A' }],
}))
vi.mock('@/api/client', () => ({ apiFetch: vi.fn().mockResolvedValue({}) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (kind: string) => ({
    data: kind === 'parts' ? mocks.rows : mocks.candidates,
  }),
}))
vi.mock('@/query', () => ({
  entitySubQuery: () => 'parts',
  itemTextSearchQuery: () => 'search',
  useInvalidateResources: () => vi.fn().mockResolvedValue(undefined),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('keeps the old editor generation for POST, PATCH and DELETE after props refresh', async () => {
  const { rerender } = render(
    <PartAttachmentPanel workInstructionId="wi" checkoutGeneration="10" />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Attach Part' }))
  rerender(
    <PartAttachmentPanel workInstructionId="wi" checkoutGeneration="11" />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  fireEvent.click(screen.getByTitle('Click to enable MBOM inheritance'))
  fireEvent.click(screen.getByRole('button', { name: 'Set as output' }))
  fireEvent.click(screen.getByRole('button', { name: 'Detach part' }))

  const path = '/api/v1/work-instructions/wi/parts'
  const headers = { 'checkout-generation': '10' }
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(4))
  expect(apiFetch).toHaveBeenNthCalledWith(1, path, {
    method: 'POST',
    headers,
    body: JSON.stringify({ partId: 'new' }),
  })
  expect(apiFetch).toHaveBeenNthCalledWith(2, path, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ partId: 'attached', inheritToMBOM: true }),
  })
  expect(apiFetch).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ partId: 'attached', isOutput: true }),
  })
  expect(apiFetch).toHaveBeenNthCalledWith(4, `${path}?partId=attached`, {
    method: 'DELETE',
    headers,
  })
})
