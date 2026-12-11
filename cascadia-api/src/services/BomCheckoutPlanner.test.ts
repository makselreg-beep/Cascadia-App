// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { NotFoundError, PermissionDeniedError } from '../errors'
import { BomCheckoutPlanner } from './BomCheckoutPlanner'
import type { SQL } from 'drizzle-orm'

const mocks = vi.hoisted(() => ({
  branchAccess: vi.fn(),
  itemAccess: vi.fn(),
  mainBranch: vi.fn(),
  design: vi.fn(),
  workingVersion: vi.fn(),
  where: vi.fn(),
}))

vi.mock('../auth/access', () => ({
  requireBranchAccess: mocks.branchAccess,
  requireItemAccess: mocks.itemAccess,
}))
vi.mock('./BranchService', () => ({
  BranchService: { getMainBranch: mocks.mainBranch },
}))
vi.mock('./DesignService', () => ({
  DesignService: { getById: mocks.design },
}))
vi.mock('./VersionResolver', () => ({
  VersionResolver: { getWorkingVersion: mocks.workingVersion },
}))
vi.mock('../db', () => ({
  db: { select: () => ({ from: () => ({ where: mocks.where }) }) },
}))

function item(id: string, designId = 'engineering', masterId = id) {
  return { id, masterId, designId, itemType: 'Part', isDeleted: false }
}

function line(id: string, sourceId: string, targetId: string) {
  return {
    id,
    sourceId,
    targetId,
    relationshipType: 'BOM',
    quantity: '2.500',
    findNumber: 10,
    referenceDesignator: 'R1',
    option: { finish: ['painted'] },
    targetMakeCode: 'MK2',
    metadata: { note: 'Installed in pairs' },
  }
}

const root = item('root')
const child = item('child')
const parts = new Map<string, ReturnType<typeof item>>()
const lines = new Map<string, Array<ReturnType<typeof line>>>()
const userId = 'engineer'
const plan = () =>
  BomCheckoutPlanner.plan({ rootItemId: root.id, branchId: 'eco' }, userId)

beforeEach(() => {
  vi.resetAllMocks()
  parts.clear()
  parts.set(root.id, root)
  parts.set(child.id, child)
  lines.clear()
  lines.set(root.id, [line('line-1', root.id, child.id)])
  mocks.branchAccess.mockImplementation((_userId, branchId) => ({
    designId: branchId === 'external-main' ? 'external' : 'engineering',
  }))
  mocks.itemAccess.mockImplementation((_userId, id) => {
    if (typeof id !== 'string') return id
    const found = parts.get(id)
    if (!found) throw new NotFoundError('Item', id)
    return found
  })
  mocks.mainBranch.mockReturnValue({ id: 'external-main' })
  mocks.design.mockReturnValue({ designType: 'Engineering' })
  mocks.workingVersion.mockImplementation((masterId) => parts.get(masterId))
  mocks.where.mockImplementation((predicate: SQL) => {
    const { params } = new PgDialect().sqlToQuery(predicate)
    expect(params.slice(1)).toEqual(['BOM', 'Child Part'])
    return {
      orderBy: () =>
        (lines.get(String(params.at(0))) ?? []).filter((edge) =>
          params.slice(1).includes(edge.relationshipType),
        ),
    }
  })
})

describe('BomCheckoutPlanner', () => {
  it('follows nested Child Part links and excludes Library at any depth', async () => {
    const library = item('library', 'external')
    parts.set(library.id, library)
    mocks.design.mockImplementation((id: string) => ({
      designType: id === 'external' ? 'Library' : 'Engineering',
    }))
    lines.set(root.id, [
      { ...line('link', root.id, child.id), relationshipType: 'Child Part' },
    ])
    lines.set(child.id, [
      {
        ...line('nested', child.id, library.id),
        relationshipType: 'Child Part',
      },
    ])
    const result = await plan()
    expect(result.candidates.map(({ itemId }) => itemId)).toEqual([
      root.id,
      child.id,
    ])
    expect(result.root.children[0]?.children[0]).toMatchObject({
      itemId: library.id,
      designType: 'Library',
    })
  })
  it('preserves the complete BOM line and includes the assembly and component', async () => {
    const result = await plan()
    expect(result.root).toMatchObject({
      itemId: root.id,
      line: null,
      children: [
        { itemId: child.id, line: lines.get(root.id)?.at(0), children: [] },
      ],
    })
    expect(result.candidates.map(({ masterId }) => masterId)).toEqual([
      root.id,
      child.id,
    ])
  })

  it('reads the BOM from the resolved version of each nested assembly', async () => {
    const working = item('child-working', 'engineering', child.id)
    const nested = item('nested')
    parts.set(nested.id, nested)
    lines.set(working.id, [line('line-2', working.id, nested.id)])
    mocks.workingVersion.mockImplementation((masterId) =>
      masterId === child.id ? working : parts.get(masterId),
    )
    expect((await plan()).root.children).toMatchObject([
      { itemId: working.id, children: [{ itemId: nested.id }] },
    ])
    expect(mocks.itemAccess).toHaveBeenCalledWith(userId, working, undefined)
  })

  it('preserves repeated occurrences and produces one candidate per branch and master', async () => {
    const other = item('other')
    parts.set(other.id, other)
    lines.set(root.id, [
      line('line-1', root.id, child.id),
      line('line-2', root.id, child.id),
      line('line-3', root.id, other.id),
    ])
    lines.set(other.id, [line('line-4', other.id, child.id)])
    const result = await plan()
    expect(result.root.children).toMatchObject([
      { itemId: child.id, line: { id: 'line-1' } },
      { itemId: child.id, line: { id: 'line-2' } },
      { itemId: other.id, children: [{ itemId: child.id }] },
    ])
    expect(
      result.candidates.filter(({ masterId }) => masterId === child.id),
    ).toEqual([
      {
        itemId: child.id,
        masterId: child.id,
        designId: 'engineering',
        branchId: 'eco',
      },
    ])
  })

  it('keeps Library occurrences and their descendants while omitting Library candidates', async () => {
    parts.set(child.id, item(child.id, 'external'))
    const nested = item('nested')
    parts.set(nested.id, nested)
    lines.set(child.id, [line('line-2', child.id, nested.id)])
    mocks.design.mockImplementation((id) => ({
      designType: id === 'external' ? 'Library' : 'Engineering',
    }))
    const result = await plan()
    expect(result.root.children).toMatchObject([
      {
        itemId: child.id,
        designType: 'Library',
        children: [{ itemId: nested.id, branchId: 'eco' }],
      },
    ])
    expect(result.candidates.map(({ itemId }) => itemId)).toEqual([
      root.id,
      nested.id,
    ])
  })

  it('includes Purchase components in non-Library Designs', async () => {
    const purchase = { ...child, partType: 'Purchase' }
    parts.set(child.id, purchase)
    expect((await plan()).candidates).toContainEqual(
      expect.objectContaining({ itemId: purchase.id }),
    )
  })

  it('rejects a cycle by masterId even if the references use different version IDs', async () => {
    const historical = item('root-old', 'engineering', root.id)
    parts.set(historical.id, historical)
    lines.set(child.id, [line('line-2', child.id, historical.id)])
    await expect(plan()).rejects.toThrow('BOM cycle detected')
  })

  it('rejects a component deleted from the working branch', async () => {
    mocks.workingVersion.mockImplementation((masterId) =>
      masterId === child.id ? null : parts.get(masterId),
    )
    await expect(plan()).rejects.toBeInstanceOf(NotFoundError)
    expect(mocks.workingVersion).toHaveBeenCalledWith(
      child.id,
      'eco',
      undefined,
    )
  })

  it('rejects the entire plan when a component is inaccessible', async () => {
    const denied = new PermissionDeniedError('item', 'read')
    mocks.itemAccess.mockImplementation((_userId, id) => {
      if (id === child.id) throw denied
      return root
    })
    await expect(plan()).rejects.toBe(denied)
    expect(mocks.workingVersion).not.toHaveBeenCalledWith(
      child.id,
      'eco',
      undefined,
    )
  })

  it('resolves an external Engineering Design on its own main branch', async () => {
    parts.set(child.id, item(child.id, 'external'))
    const result = await plan()
    expect(mocks.mainBranch).toHaveBeenCalledWith('external', undefined)
    expect(mocks.branchAccess).toHaveBeenCalledWith(
      userId,
      'external-main',
      undefined,
    )
    expect(mocks.workingVersion).toHaveBeenCalledWith(
      child.id,
      'external-main',
      undefined,
    )
    expect(result.candidates).toContainEqual({
      itemId: child.id,
      masterId: child.id,
      designId: 'external',
      branchId: 'external-main',
    })
  })

  it('propagates BOM read errors instead of returning a partial plan', async () => {
    const failure = new Error('BOM read failed')
    mocks.where.mockImplementationOnce(() => ({
      orderBy: () => lines.get(root.id),
    }))
    mocks.where.mockImplementationOnce(() => {
      throw failure
    })
    await expect(plan()).rejects.toBe(failure)
  })
})
