// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { CheckoutDialog } from './CheckoutDialog'
import type { ReactNode } from 'react'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  close: vi.fn(),
  complete: vi.fn(),
  assemble: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock('@tanstack/react-query', () => ({
  queryOptions: (options: unknown) => options,
  useQuery: () => ({
    data: [
      {
        id: 'eco',
        name: 'ECO-01',
        branchType: 'eco',
        isLocked: false,
        isArchived: false,
      },
    ],
  }),
  useQueries: () => [],
}))
vi.mock('@/api/client', () => ({ apiFetch: mocks.fetch }))
vi.mock('@/query', () => ({ useInvalidateResources: () => mocks.invalidate }))
vi.mock('@/hooks/useErrorHandler', () => ({
  useErrorHandler: () => ({ showSuccess: vi.fn(), handleError: vi.fn() }),
}))
vi.mock('@/components/workspaces/CreateWorkspaceDialog', () => ({
  CreateWorkspaceDialog: () => null,
}))
vi.mock('@/components/ui/Select', () => ({
  Select: ({
    children,
    value,
    onValueChange,
  }: {
    children: ReactNode
    value: string
    onValueChange: (value: string) => void
  }) => (
    <select
      aria-label="Working branch"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      <option value="">Choose</option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectLabel: () => null,
  SelectGroup: ({ children }: { children: ReactNode }) => children,
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: ({ value }: { value: string }) => (
    <option value={value}>{value}</option>
  ),
}))

beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
})

it.each([true, false])(
  'uses the selected working branch in assembly mode (%s)',
  async (assembly) => {
    mocks.fetch.mockResolvedValue({
      data: {
        branchItem: {
          currentItemId: 'working-version',
          checkoutGeneration: '42',
        },
      },
    })
    render(
      <CheckoutDialog
        open
        onOpenChange={mocks.close}
        itemId="root"
        itemNumber="PN-100"
        designId="design"
        checkoutAssembly={assembly ? mocks.assemble : undefined}
        onCheckoutComplete={mocks.complete}
      />,
    )

    fireEvent.change(screen.getByRole('combobox', { name: 'Working branch' }), {
      target: { value: 'eco' },
    })
    fireEvent.click(screen.getByTestId('checkout-confirm'))
    await waitFor(() => expect(mocks.close).toHaveBeenCalledWith(false))
    if (assembly) {
      expect(mocks.assemble).toHaveBeenCalledExactlyOnceWith('eco')
      expect(mocks.fetch).not.toHaveBeenCalled()
    } else {
      expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(
        '/api/v1/items/root/checkout',
        {
          method: 'POST',
          body: JSON.stringify({ branchId: 'eco' }),
        },
      )
      expect(mocks.complete).toHaveBeenCalledWith('eco', 'working-version')
    }
  },
)
