// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import {
  CAD_CHECKIN_PROTOCOL_VERSION,
  cadCheckinManifestSchema,
} from './cad-checkin'

const ids = {
  checkout: '00000000-0000-4000-8000-000000000001',
  branch: '00000000-0000-4000-8000-000000000002',
  root: '00000000-0000-4000-8000-000000000003',
  rootMaster: '00000000-0000-4000-8000-000000000004',
  child: '00000000-0000-4000-8000-000000000005',
  childMaster: '00000000-0000-4000-8000-000000000006',
}

function manifest() {
  return {
    protocolVersion: CAD_CHECKIN_PROTOCOL_VERSION,
    checkout: {
      checkoutId: ids.checkout,
      branchId: ids.branch,
      rootItemId: ids.root,
      rootItemMasterId: ids.rootMaster,
    },
    source: { application: 'SolidWorks', version: '2026 SP1' },
    files: [
      {
        clientFileId: 'file-child',
        plmItemMasterId: ids.childMaster,
        plmItemId: ids.child,
        fileName: 'bracket.sldprt',
        relativePath: 'parts/bracket.sldprt',
        mimeType: 'application/octet-stream',
        sizeBytes: 4096,
        sha256: 'a'.repeat(64),
        role: 'native-cad' as const,
      },
    ],
    occurrences: [
      {
        occurrenceId: 'occurrence-1',
        sourceComponentId: 'component-bracket',
        parentOccurrenceId: null,
        plmItemMasterId: ids.childMaster,
        plmItemId: ids.child,
        clientFileId: 'file-child',
        name: 'Bracket',
        partNumber: 'PN-001',
        path: ['Assembly', 'Bracket'],
        suppressed: false,
      },
    ],
    deletedFiles: [],
  }
}

describe('cadCheckinManifestSchema', () => {
  it.each(['leaf', 'assembly_partial', 'assembly_complete'])(
    'represents %s explicitly for an empty root',
    (rootBomState) => {
      const result = cadCheckinManifestSchema.parse({
        ...manifest(),
        occurrences: [],
        rootBomState,
      })
      expect(result.rootBomState).toBe(rootBomState)
    },
  )

  it('rejects components under a root declared as a leaf', () => {
    expect(
      cadCheckinManifestSchema.safeParse({
        ...manifest(),
        rootBomState: 'leaf',
      }).success,
    ).toBe(false)
  })

  it('accepts a mapped assembly manifest with file and occurrence identity', () => {
    const parsed = cadCheckinManifestSchema.safeParse(manifest())
    expect(parsed.success).toBe(true)
  })

  it('rejects a manifest from an unsupported protocol version', () => {
    const input = { ...manifest(), protocolVersion: 2 }
    expect(cadCheckinManifestSchema.safeParse(input).success).toBe(false)
  })

  it('rejects duplicate client file IDs and case-insensitive path collisions', () => {
    const input = manifest()
    input.files.push({
      ...input.files[0]!,
      relativePath: 'PARTS/BRACKET.SLDPRT',
    })

    const parsed = cadCheckinManifestSchema.safeParse(input)
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((issue) =>
          issue.path.includes('clientFileId'),
        ),
      ).toBe(true)
      expect(
        parsed.error.issues.some((issue) =>
          issue.path.includes('relativePath'),
        ),
      ).toBe(true)
    }
  })

  it('rejects an occurrence that references an unknown parent', () => {
    const base = manifest()
    const input = {
      ...base,
      occurrences: [
        { ...base.occurrences[0]!, parentOccurrenceId: 'missing-parent' },
      ],
    }

    const parsed = cadCheckinManifestSchema.safeParse(input)
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((issue) =>
          issue.path.includes('parentOccurrenceId'),
        ),
      ).toBe(true)
    }
  })

  it('rejects cyclic occurrence trees', () => {
    const base = manifest()
    const input = {
      ...base,
      occurrences: [
        { ...base.occurrences[0]!, parentOccurrenceId: 'occurrence-2' },
        {
          occurrenceId: 'occurrence-2',
          parentOccurrenceId: 'occurrence-1',
          name: 'Nested',
          path: ['Assembly', 'Bracket', 'Nested'],
          suppressed: false,
        },
      ],
    }

    const parsed = cadCheckinManifestSchema.safeParse(input)
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((issue) => issue.message.includes('cycles')),
      ).toBe(true)
    }
  })

  it('rejects an absolute path and a path escaping the workspace', () => {
    for (const relativePath of [
      '/tmp/bracket.sldprt',
      'C:\\CAD\\bracket.sldprt',
      '../outside/bracket.sldprt',
    ]) {
      const input = manifest()
      input.files[0]!.relativePath = relativePath
      expect(cadCheckinManifestSchema.safeParse(input).success).toBe(false)
    }
  })

  it('requires a stable Part master ID whenever a branch item ID is supplied', () => {
    const base = manifest()
    const withoutMaster = {
      ...base.occurrences[0]!,
    } as Record<string, unknown>
    delete withoutMaster.plmItemMasterId
    const input = { ...base, occurrences: [withoutMaster] }

    expect(cadCheckinManifestSchema.safeParse(input).success).toBe(false)
  })

  it('rejects a component file reference that is absent from the file inventory', () => {
    const base = manifest()
    const input = {
      ...base,
      occurrences: [{ ...base.occurrences[0]!, clientFileId: 'missing-file' }],
    }

    expect(cadCheckinManifestSchema.safeParse(input).success).toBe(false)
  })
})
