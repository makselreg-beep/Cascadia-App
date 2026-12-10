// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachDiagramPort,
  captureDiagramPortScope,
  connectDiagramPorts,
  writeDiagramPort,
} from './port-writes'
import type { ItemEditContext } from '@/hooks/useEditLock'
import { rememberItemCheckout } from '@/hooks/useEditLock'
import { apiFetch } from '@/api/client'

vi.mock('@/api/client', () => ({ apiFetch: vi.fn() }))

const branchId = 'eco'
const itemId = 'element'
const values = { name: 'Data', direction: 'inout' } as const
const portPath = '/api/v1/system-elements/element/ports'
const loadContext = vi.fn<() => Promise<ItemEditContext | null>>()

afterEach(() => {
  sessionStorage.clear()
  vi.resetAllMocks()
})

describe('block diagram port writes', () => {
  it('sends the captured generation on POST, PUT and DELETE', async () => {
    rememberItemCheckout(itemId, branchId, '9007199254740993')
    rememberItemCheckout(itemId, 'another-eco', '12')
    const scope = await captureDiagramPortScope(
      [{ elementItemId: itemId }],
      branchId,
      loadContext,
    )
    rememberItemCheckout(itemId, branchId, '9007199254740994')
    await writeDiagramPort(scope, itemId, { method: 'POST', values })
    await writeDiagramPort(scope, itemId, {
      method: 'PUT',
      portId: 'p',
      values,
    })
    await writeDiagramPort(scope, itemId, { method: 'DELETE', portId: 'p' })

    const headers = { 'checkout-generation': '9007199254740993' }
    const body = JSON.stringify({ ...values, branchId })
    expect(apiFetch).toHaveBeenNthCalledWith(1, portPath, {
      method: 'POST',
      headers,
      body,
      retry: false,
    })
    expect(apiFetch).toHaveBeenNthCalledWith(2, `${portPath}/p`, {
      method: 'PUT',
      headers,
      body,
      retry: false,
    })
    expect(apiFetch).toHaveBeenNthCalledWith(3, `${portPath}/p?branchId=eco`, {
      method: 'DELETE',
      headers,
      body: undefined,
      retry: false,
    })
    expect(loadContext).not.toHaveBeenCalled()
  })

  it('requires a token for every new port before a connection can write', async () => {
    rememberItemCheckout(itemId, branchId, '9')
    rememberItemCheckout('other-element', 'another-eco', '11')
    await expect(
      captureDiagramPortScope(
        [{ elementItemId: itemId }, { elementItemId: 'other-element' }],
        branchId,
        loadContext,
      ),
    ).rejects.toThrow('check it out')
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('creates connection ports with their own generations and reuses returned ids', async () => {
    const first = { elementItemId: itemId }
    const second = { elementItemId: 'other-element' }
    rememberItemCheckout(itemId, branchId, '9')
    rememberItemCheckout(second.elementItemId, branchId, '11')
    const scope = await captureDiagramPortScope(
      [first, second],
      branchId,
      loadContext,
    )
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ data: { port: { id: 'new-first' } } })
      .mockResolvedValueOnce({ data: { port: { id: 'new-second' } } })
      .mockRejectedValueOnce(new Error('Connection failed'))
      .mockResolvedValueOnce({ data: { interfaceId: 'connected' } })

    const connectionPath = '/api/v1/designs/design/architecture/interfaces'
    const connect = () =>
      connectDiagramPorts(
        scope,
        connectionPath,
        [first, second, { elementItemId: 'third', portId: 'existing' }],
        { name: 'Link', kind: null, newPorts: [values, values, null] },
      )
    await expect(connect()).rejects.toThrow('Connection failed')
    await expect(connect()).resolves.toEqual({
      data: { interfaceId: 'connected' },
    })
    expect(apiFetch).toHaveBeenCalledTimes(4)
    expect(apiFetch).toHaveBeenNthCalledWith(
      1,
      portPath,
      expect.objectContaining({ headers: { 'checkout-generation': '9' } }),
    )
    expect(apiFetch).toHaveBeenNthCalledWith(
      2,
      '/api/v1/system-elements/other-element/ports',
      expect.objectContaining({ headers: { 'checkout-generation': '11' } }),
    )
    expect(apiFetch).toHaveBeenLastCalledWith(connectionPath, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Link',
        kind: null,
        ends: [
          { elementId: itemId, portId: 'new-first' },
          { elementId: second.elementItemId, portId: 'new-second' },
          { elementId: 'third', portId: 'existing' },
        ],
        branchId,
      }),
      retry: false,
    })
  })

  it('allows pre-release main edits without a token despite an old remembered one', async () => {
    const context: ItemEditContext = {
      lockBranchId: 'main',
      branchType: 'main',
      existsOnMain: true,
      isBranchLocked: false,
      isMainProtected: false,
      checkedOutBy: null,
      state: 'Draft',
      designId: 'design',
    }
    rememberItemCheckout(itemId, 'main', '7')
    loadContext.mockResolvedValue(context)
    const scope = await captureDiagramPortScope(
      [{ elementItemId: itemId }],
      undefined,
      loadContext,
    )
    await writeDiagramPort(scope, itemId, { method: 'POST', values })
    expect(apiFetch).toHaveBeenCalledWith(portPath, {
      method: 'POST',
      headers: undefined,
      body: JSON.stringify(values),
      retry: false,
    })
  })

  it('attaches an existing interface using the id of the fenced new port', async () => {
    const end = { elementItemId: itemId }
    rememberItemCheckout(itemId, branchId, '9')
    const scope = await captureDiagramPortScope([end], branchId, loadContext)
    vi.mocked(apiFetch).mockResolvedValueOnce({ data: { port: { id: 'new' } } })

    const path = '/api/v1/designs/design/architecture/interfaces/interface/ends'
    await attachDiagramPort(scope, path, end, values)

    expect(apiFetch).toHaveBeenNthCalledWith(
      1,
      portPath,
      expect.objectContaining({ headers: { 'checkout-generation': '9' } }),
    )
    expect(apiFetch).toHaveBeenNthCalledWith(2, path, {
      method: 'POST',
      body: JSON.stringify({
        end: { elementId: itemId, portId: 'new' },
        branchId,
      }),
      retry: false,
    })
  })
})
