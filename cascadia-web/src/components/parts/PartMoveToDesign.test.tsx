// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PartMoveToDesign } from './PartMoveToDesign'
import type { Design } from '@cascadia/commons/types/design'
import { entityQuery, qk } from '@/query'

const { invalidate, showSuccess } = vi.hoisted(() => ({
  invalidate: vi.fn(),
  showSuccess: vi.fn(),
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ invalidate }),
}))
vi.mock('@/hooks/useErrorHandler', () => ({
  useErrorHandler: () => ({ showSuccess }),
}))
vi.mock('@/components/versioning/DesignSelector', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/components/versioning/DesignSelector')
  >()),
  DesignSelector: ({
    designs,
    value,
    onChange,
  }: {
    designs: Array<Design>
    value: string
    onChange: (id: string) => void
  }) => (
    <select
      aria-label="Target Design"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">Select a Design</option>
      {designs.map((design) => (
        <option key={design.id} value={design.id}>
          {design.name}
        </option>
      ))}
    </select>
  ),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const itemId = 'part-id'
const source = {
  id: 'source',
  code: 'SRC',
  name: 'Source Design',
  designType: 'Engineering',
}
const target = {
  id: 'target',
  code: 'DST',
  name: 'Destination Design',
  designType: 'Engineering',
}
const partUrl = `/api/v1/parts/${itemId}`
const moveUrl = `${partUrl}/move-to-design`

function renderPart(failure?: { status: number; message: string }) {
  let design = source
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const listKey = qk.list('items', { itemType: 'Part' })
  client.setQueryData(listKey, [source.id])
  const fetchMock = vi.fn((url: string, _options?: RequestInit) => {
    if (url === '/api/v1/designs') {
      return Promise.resolve(
        Response.json({ data: { designs: [source, target] } }),
      )
    }
    if (url === partUrl) {
      return Promise.resolve(Response.json({ data: { part: design } }))
    }
    if (url === moveUrl) {
      if (failure) {
        return Promise.resolve(
          Response.json(
            { error: { message: failure.message } },
            { status: failure.status },
          ),
        )
      }
      design = target
      return Promise.resolve(
        Response.json({ data: { id: itemId, designId: target.id } }),
      )
    }
    throw new Error(`Unexpected request ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  function Card() {
    const { data } = useQuery(
      entityQuery<typeof source>('parts', itemId, 'part'),
    )
    if (!data) return null
    return (
      <>
        <p data-testid="card-design">{data.name}</p>
        <PartMoveToDesign
          itemId={itemId}
          sourceDesignId={data.id}
          sourceDesignLabel={data.name}
        />
      </>
    )
  }

  render(
    <QueryClientProvider client={client}>
      <Card />
    </QueryClientProvider>,
  )
  return { client, listKey, fetchMock }
}

async function reviewMove() {
  fireEvent.click(await screen.findByRole('button', { name: 'Move to Design' }))
  await screen.findByRole('option', { name: target.name })
  fireEvent.change(screen.getByRole('combobox', { name: 'Target Design' }), {
    target: { value: target.id },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Review move' }))
}

it('confirms both Designs, sends the requested move and refreshes the card and Parts list', async () => {
  const { client, listKey, fetchMock } = renderPart()
  await reviewMove()
  const dialog = screen.getByRole('dialog', { name: 'Confirm Design transfer' })
  expect(dialog.textContent).toContain(source.name)
  expect(dialog.textContent).toContain(target.name)
  expect(fetchMock.mock.calls.some(([url]) => url === moveUrl)).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))
  await waitFor(() =>
    expect(screen.getByTestId('card-design').textContent).toBe(target.name),
  )
  expect(fetchMock).toHaveBeenCalledWith(
    moveUrl,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        expectedSourceDesignId: source.id,
        targetDesignId: target.id,
      }),
    }),
  )
  await waitFor(() => expect(showSuccess).toHaveBeenCalledOnce())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(client.getQueryState(listKey)?.isInvalidated).toBe(true)
})

it.each([
  { status: 403, message: 'You do not have access to the target Design' },
  {
    status: 409,
    message: 'The source Design changed. Refresh the part and try again.',
  },
  {
    status: 409,
    message:
      'The part is tracked in an existing branch. The part has linked files. The part has commit history that cannot be moved.',
  },
])(
  'keeps the card intact and displays the server refusal for $message',
  async (failure) => {
    const { client, listKey } = renderPart(failure)
    await reviewMove()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Part could not be moved')
    expect(alert.textContent).toContain(failure.message)
    expect(screen.getByTestId('card-design').textContent).toBe(source.name)
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(false)
    expect(showSuccess).not.toHaveBeenCalled()
  },
)

it('shows progress and disables confirmation while the server is responding', async () => {
  const { fetchMock } = renderPart()
  await reviewMove()
  let finish!: (response: Response) => void
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))
  expect((await screen.findByRole('status')).textContent).toContain(
    'Moving the part',
  )
  expect(
    screen.getByRole('button', { name: 'Moving…' }).hasAttribute('disabled'),
  ).toBe(true)
  finish(
    Response.json(
      {
        error: {
          code: 'RESOURCE_CONFLICT',
          message: 'The part has linked files.',
        },
      },
      { status: 409 },
    ),
  )
  expect((await screen.findByRole('alert')).textContent).toContain(
    'The part has linked files.',
  )
  expect(screen.queryByRole('status')).toBeNull()
})
