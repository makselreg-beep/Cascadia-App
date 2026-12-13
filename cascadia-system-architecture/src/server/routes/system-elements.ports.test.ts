// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import routes from './system-elements'
import { SystemElementService } from '@/services/SystemElementService'

vi.mock('@/auth/credentials', () => ({
  resolveCredentials: vi.fn().mockResolvedValue({
    authMethod: 'api-key',
    user: { id: 'port-editor' },
  }),
}))
vi.mock('@/auth/permission-service', () => ({
  permissionService: { canUser: vi.fn().mockResolvedValue(true) },
}))
vi.mock('@/auth/access', () => ({
  requireBranchAccess: vi.fn(),
  requireItemAccess: vi.fn(),
}))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/items/registerItemTypes.server', () => ({}))
vi.mock('@/items/services/ItemService', () => ({ ItemService: {} }))
vi.mock('@/services/SystemElementService', () => ({
  SystemElementService: {
    addPort: vi.fn(),
    updatePort: vi.fn(),
    removePort: vi.fn(),
  },
}))

const elementId = '93c9a912-ae9a-4134-939c-04a2ccec8211'
const branchId = 'b19100d2-cf2e-4e6b-a502-75a0145baf41'
const portId = 'c76caa78-4ae5-4fa5-802a-eeecf0c30279'
const path = `/${elementId}/ports`
const generation = '9007199254740993'
const port = { id: portId, name: 'Data', direction: 'inout' } as const
const input = { name: port.name, direction: port.direction }
const app = new Hono().route('/', routes)

const operations = [
  {
    method: 'POST',
    url: path,
    body: { ...input, branchId },
    status: 201,
    service: SystemElementService.addPort,
    args: [elementId, input, 'port-editor'],
  },
  {
    method: 'PUT',
    url: `${path}/${portId}`,
    body: { ...input, branchId },
    status: 200,
    service: SystemElementService.updatePort,
    args: [elementId, portId, input, 'port-editor'],
  },
  {
    method: 'DELETE',
    url: `${path}/${portId}?branchId=${branchId}`,
    body: undefined,
    status: 200,
    service: SystemElementService.removePort,
    args: [elementId, portId, 'port-editor'],
  },
] as const

describe('port routes pass the checkout generation and branch to the service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(SystemElementService.addPort).mockResolvedValue(port)
    vi.mocked(SystemElementService.updatePort).mockResolvedValue(port)
  })

  it.each(operations)(
    '$method passes the original decimal string',
    async ({ method, url, body, status, service, args }) => {
      const response = await app.request(url, {
        method,
        headers: {
          'content-type': 'application/json',
          'checkout-generation': generation,
        },
        body: JSON.stringify(body),
      })

      expect(response.status).toBe(status)
      expect(service).toHaveBeenCalledWith(...args, {
        branchId,
        checkoutGeneration: generation,
      })
    },
  )

  it.each(operations)(
    '$method leaves an absent generation to the write guard',
    async ({ method, url, body, status, service, args }) => {
      const response = await app.request(url, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })

      expect(response.status).toBe(status)
      expect(service).toHaveBeenCalledWith(...args, {
        branchId,
        checkoutGeneration: undefined,
      })
    },
  )
})
