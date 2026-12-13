// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SystemElementPortsPanel } from './SystemElementPortsPanel'
import { apiFetch } from '@/api/client'

vi.mock('@/api/client', () => ({ apiFetch: vi.fn().mockResolvedValue({}) }))
vi.mock('@/hooks/useErrorHandler', () => ({
  useErrorHandler: () => ({ handleError: vi.fn() }),
}))
vi.mock('@/query', () => ({
  useResourceMutation: ({
    mutationFn,
  }: {
    mutationFn: (request: { run: () => Promise<unknown> }) => Promise<unknown>
  }) => ({ mutate: mutationFn, isPending: false }),
}))

const generation = '9007199254740993'
const port = { id: 'port', name: 'Data', direction: 'inout' } as const
const props = {
  elementId: 'element',
  elementLabel: 'System',
  ports: [port],
  isEditable: true,
  branchId: 'eco',
  requiresCheckout: true,
  getCheckoutGeneration: () => generation,
}
const base = '/api/v1/system-elements/element/ports'
const headers = { 'checkout-generation': generation }

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function openNewPort() {
  fireEvent.click(screen.getByRole('button', { name: 'Add port' }))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.change(dialog.getByLabelText('Port name'), {
    target: { value: 'Power' },
  })
  return dialog
}

function openExistingPort() {
  fireEvent.click(screen.getByTitle('Edit port'))
  return within(screen.getByRole('dialog'))
}

describe('SystemElementPortsPanel checkout generation', () => {
  it('POST sends the captured generation and branch', () => {
    render(<SystemElementPortsPanel {...props} />)
    fireEvent.click(openNewPort().getByRole('button', { name: 'Add port' }))

    expect(apiFetch).toHaveBeenCalledWith(base, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Power',
        direction: 'inout',
        branchId: 'eco',
      }),
    })
  })

  it('PUT sends the open dialog generation after a new checkout', () => {
    const { rerender } = render(<SystemElementPortsPanel {...props} />)
    const dialog = openExistingPort()
    rerender(
      <SystemElementPortsPanel
        {...props}
        getCheckoutGeneration={() => '9007199254740994'}
      />,
    )
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))

    expect(apiFetch).toHaveBeenCalledWith(`${base}/port`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        name: port.name,
        direction: port.direction,
        branchId: 'eco',
      }),
    })
  })

  it('DELETE sends the captured generation and branch', () => {
    render(<SystemElementPortsPanel {...props} />)
    fireEvent.click(
      openExistingPort().getByRole('button', { name: 'Delete port' }),
    )

    expect(apiFetch).toHaveBeenCalledWith(`${base}/port?branchId=eco`, {
      method: 'DELETE',
      headers,
      body: undefined,
    })
  })

  it('blocks protected edits without a generation', () => {
    render(
      <SystemElementPortsPanel
        {...props}
        getCheckoutGeneration={() => undefined}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add port' }))
    fireEvent.click(screen.getByTitle('Edit port'))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('blocks an open tokenless dialog if checkout becomes required', () => {
    const unlocked = {
      ...props,
      branchId: undefined,
      requiresCheckout: false,
      getCheckoutGeneration: () => undefined,
    }
    const { rerender } = render(<SystemElementPortsPanel {...unlocked} />)
    const dialog = openExistingPort()
    rerender(<SystemElementPortsPanel {...unlocked} requiresCheckout />)
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Delete port' }))

    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('allows writes without a token when checkout is not required', () => {
    render(
      <SystemElementPortsPanel
        {...props}
        branchId={undefined}
        requiresCheckout={false}
        getCheckoutGeneration={() => undefined}
      />,
    )
    fireEvent.click(openNewPort().getByRole('button', { name: 'Add port' }))

    expect(apiFetch).toHaveBeenCalledWith(base, {
      method: 'POST',
      headers: undefined,
      body: JSON.stringify({ name: 'Power', direction: 'inout' }),
    })
  })
})
