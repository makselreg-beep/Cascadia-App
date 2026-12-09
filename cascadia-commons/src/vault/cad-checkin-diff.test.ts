// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import {
  buildCadBomManifest,
  diffCadBomLines,
} from './cad-checkin-diff'
import { cadCheckinManifestSchema } from './cad-checkin'

const ids = {
  branch: '00000000-0000-4000-8000-000000000002',
  root: '00000000-0000-4000-8000-000000000003',
  rootMaster: '00000000-0000-4000-8000-000000000004',
  childMaster: '00000000-0000-4000-8000-000000000006',
  subassemblyMaster: '00000000-0000-4000-8000-000000000007',
}

function manifest(occurrences: Array<Record<string, unknown>>) {
  return cadCheckinManifestSchema.parse({
    protocolVersion: 1,
    checkout: {
      checkoutId: '00000000-0000-4000-8000-000000000001',
      branchId: ids.branch,
      rootItemId: ids.root,
      rootItemMasterId: ids.rootMaster,
    },
    source: { application: 'Test CAD' },
    files: [],
    occurrences,
    deletedFiles: [],
  })
}

function occurrence(
  occurrenceId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    occurrenceId,
    parentOccurrenceId: null,
    plmItemMasterId: ids.childMaster,
    name: occurrenceId,
    path: [occurrenceId],
    suppressed: false,
    ...overrides,
  }
}

describe('buildCadBomManifest', () => {
  it('aggregates repeated component occurrences into one quantity line', () => {
    const result = buildCadBomManifest(
      manifest([
        occurrence('bolt-1'),
        occurrence('bolt-2'),
        occurrence('bolt-3'),
      ]),
    )

    expect(result.unresolved).toEqual([])
    expect(result.issues).toEqual([])
    expect(result.lines).toHaveLength(1)
    expect(result.lines[0]).toMatchObject({
      parentMasterId: ids.rootMaster,
      childMasterId: ids.childMaster,
      quantity: 3,
    })
  })

  it('uses the mapped parent Part for nested BOM lines', () => {
    const result = buildCadBomManifest(
      manifest([
        occurrence('subassembly', {
          plmItemMasterId: ids.subassemblyMaster,
        }),
        occurrence('bearing', {
          parentOccurrenceId: 'subassembly',
        }),
      ]),
    )

    expect(result.lines).toHaveLength(2)
    expect(result.lines[1]).toMatchObject({
      parentMasterId: ids.subassemblyMaster,
      childMasterId: ids.childMaster,
      quantity: 1,
    })
  })

  it('omits suppressed occurrences and all their descendants', () => {
    const result = buildCadBomManifest(
      manifest([
        occurrence('suppressed-subassembly', {
          plmItemMasterId: ids.subassemblyMaster,
          suppressed: true,
        }),
        occurrence('hidden-bearing', {
          parentOccurrenceId: 'suppressed-subassembly',
        }),
        occurrence('visible-bearing'),
      ]),
    )

    expect(result.lines).toHaveLength(1)
    expect(result.lines[0]).toMatchObject({
      parentMasterId: ids.rootMaster,
      childMasterId: ids.childMaster,
      quantity: 1,
    })
  })

  it('reports unmapped components and components whose parent is unmapped', () => {
    const result = buildCadBomManifest(
      manifest([
        occurrence('unmapped-parent', {
          plmItemMasterId: undefined,
        }),
        occurrence('mapped-child', {
          parentOccurrenceId: 'unmapped-parent',
        }),
      ]),
    )

    expect(result.lines).toEqual([])
    expect(result.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          occurrenceId: 'unmapped-parent',
          reason: 'unmapped-part',
        }),
        expect.objectContaining({
          occurrenceId: 'mapped-child',
          reason: 'unmapped-parent',
        }),
      ]),
    )
  })

  it('does not silently choose between conflicting find numbers', () => {
    const result = buildCadBomManifest(
      manifest([
        occurrence('bolt-a', { findNumber: 10 }),
        occurrence('bolt-b', { findNumber: 20 }),
      ]),
    )

    expect(result.lines[0]?.quantity).toBe(2)
    expect(result.lines[0]?.findNumber).toBeNull()
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]?.reason).toBe('conflicting-find-number')
  })
})

describe('diffCadBomLines', () => {
  it('reports additions, removals, and quantity changes deterministically', () => {
    const current = [
      {
        parentMasterId: ids.rootMaster,
        childMasterId: ids.childMaster,
        referenceDesignator: null,
        option: null,
        targetMakeCode: null,
        quantity: 2,
        findNumber: 10,
      },
      {
        parentMasterId: ids.rootMaster,
        childMasterId: ids.subassemblyMaster,
        referenceDesignator: null,
        option: null,
        targetMakeCode: null,
        quantity: 1,
        findNumber: 20,
      },
    ]
    const proposed = [
      { ...current[0]!, quantity: 3 },
      {
        parentMasterId: ids.rootMaster,
        childMasterId: '00000000-0000-4000-8000-000000000008',
        referenceDesignator: null,
        option: null,
        targetMakeCode: null,
        quantity: 1,
        findNumber: 30,
      },
    ]

    const changes = diffCadBomLines(current, proposed)

    expect(changes.map((change) => change.type).sort()).toEqual([
      'added',
      'modified',
      'removed',
    ])
    expect(changes.find((change) => change.type === 'modified')).toMatchObject({
      before: { quantity: 2 },
      after: { quantity: 3 },
    })
  })

  it('does not report a change when only the array order differs', () => {
    const first = {
      parentMasterId: ids.rootMaster,
      childMasterId: ids.childMaster,
      referenceDesignator: null,
      option: null,
      targetMakeCode: null,
      quantity: 2,
      findNumber: 10,
    }
    const second = {
      ...first,
      childMasterId: ids.subassemblyMaster,
    }

    expect(diffCadBomLines([first, second], [second, first])).toEqual([])
  })
})
