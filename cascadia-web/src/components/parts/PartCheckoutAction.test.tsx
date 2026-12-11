// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PartCheckoutAction } from './PartCheckoutAction'

afterEach(cleanup)
beforeEach(() => vi.clearAllMocks())

const props = {
  checkedOut: false,
  heldByMe: false,
  canCheckout: true,
  busy: false,
  onCheckout: vi.fn(),
  onCheckin: vi.fn(),
}

it('only changes Checkout to Check-in when a confirmed status is supplied', () => {
  const { rerender } = render(<PartCheckoutAction {...props} />)
  const checkout = screen.getByRole('button', { name: 'Checkout' })
  fireEvent.keyDown(checkout, { key: 'Enter' })
  expect(
    screen.getByRole('menuitem', { name: 'Checkout assembly' }),
  ).toBeDefined()
  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Checkout this part only' }),
  )
  expect(props.onCheckout).toHaveBeenCalledExactlyOnceWith('item')
  expect(screen.queryByRole('button', { name: 'Check-in' })).toBeNull()
  rerender(<PartCheckoutAction {...props} busy />)
  expect((checkout as HTMLButtonElement).disabled).toBe(true)
  rerender(<PartCheckoutAction {...props} checkedOut heldByMe />)
  fireEvent.click(screen.getByRole('button', { name: 'Check-in' }))
  expect(props.onCheckin).toHaveBeenCalledTimes(1)
})

it('lets the user choose assembly checkout from the menu or after checking out the root', () => {
  const { rerender } = render(<PartCheckoutAction {...props} />)
  fireEvent.keyDown(screen.getByRole('button', { name: 'Checkout' }), {
    key: 'Enter',
  })
  fireEvent.click(screen.getByRole('menuitem', { name: 'Checkout assembly' }))
  expect(props.onCheckout).toHaveBeenCalledExactlyOnceWith('assembly')
  rerender(<PartCheckoutAction {...props} checkedOut heldByMe />)
  fireEvent.click(screen.getByRole('button', { name: 'Checkout assembly' }))
  expect(props.onCheckout).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('button', { name: 'Check-in' })).toBeDefined()
})

it('shows the holder and prevents actions when another user has the lock', () => {
  render(<PartCheckoutAction {...props} checkedOut owner="Alex" />)
  expect(screen.getByText('Locked by Alex')).toBeDefined()
  expect(screen.queryByRole('button')).toBeNull()
})

it('hides checkout in a read-only version context', () => {
  render(<PartCheckoutAction {...props} canCheckout={false} />)
  expect(screen.queryByRole('button')).toBeNull()
})
