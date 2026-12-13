// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PartAssemblyCheckoutResult } from './PartAssemblyCheckoutResult'
import type { ReactNode } from 'react'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    params,
    search,
  }: {
    children: ReactNode
    params: { id: string }
    search: { branch: string }
  }) => <a href={`/parts/${params.id}?branch=${search.branch}`}>{children}</a>,
}))

it('shows acquisition totals and Library components as available without checkout', () => {
  const close = vi.fn()
  render(
    <PartAssemblyCheckoutResult
      summary={{
        acquired: 2,
        alreadyHeld: 1,
        libraryComponents: [
          { itemId: 'part-a', masterId: 'master-a', branchId: 'lib-main' },
        ],
      }}
      onClose={close}
    />,
  )
  expect(
    screen.getByText('2 acquired · 1 already held by you · 1 Library excluded'),
  ).toBeDefined()
  expect(
    screen.getByText('Library components available without checkout'),
  ).toBeDefined()
  expect(
    screen.getByRole('link', { name: 'part-a' }).getAttribute('href'),
  ).toBe('/parts/part-a?branch=lib-main')
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(close).toHaveBeenCalledOnce()
})
