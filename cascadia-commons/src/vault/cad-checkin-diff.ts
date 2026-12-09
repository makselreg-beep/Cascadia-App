// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { normalizeReferenceDesignator } from '../types/bom'
import { optionConditionKey } from '../types/variants'
import type { OptionCondition } from '../types/variants'
import type { CadCheckinManifest } from './cad-checkin'

/**
 * A normalized BOM line as seen by the CAD synchronization layer.
 *
 * Identities are master IDs so the comparison survives a Part revision or a
 * branch working-copy row changing. The API service resolves those masters
 * to the branch's concrete item IDs before writing relationships.
 */
export interface CadBomLine {
  parentMasterId: string
  childMasterId: string
  referenceDesignator: string | null
  option: OptionCondition | null
  targetMakeCode: string | null
  quantity: number
  findNumber: number | null
}

export interface UnresolvedCadOccurrence {
  occurrenceId: string
  name: string
  partNumber?: string
  reason: 'unmapped-part' | 'unmapped-parent'
}

export interface CadBomManifestIssue {
  reason: 'conflicting-find-number'
  parentMasterId: string
  childMasterId: string
  referenceDesignator: string | null
  option: OptionCondition | null
  targetMakeCode: string | null
  occurrenceIds: Array<string>
  findNumbers: Array<number | null>
}

export interface CadBomManifestResult {
  lines: Array<CadBomLine>
  unresolved: Array<UnresolvedCadOccurrence>
  issues: Array<CadBomManifestIssue>
}

export type CadBomChangeType = 'added' | 'removed' | 'modified'

export interface CadBomChange {
  type: CadBomChangeType
  before: CadBomLine | null
  after: CadBomLine | null
}

/** Identity of a BOM line, matching the PLM edge uniqueness dimensions. */
export function cadBomLineKey(line: CadBomLine): string {
  return [
    line.parentMasterId,
    line.childMasterId,
    normalizeReferenceDesignator(line.referenceDesignator) ?? '',
    optionConditionKey(line.option),
    line.targetMakeCode ?? '',
  ].join('\u0000')
}

/**
 * Turn the complete occurrence tree into the BOM it proposes.
 *
 * The manifest lists individual CAD instances. Repeated instances of the same
 * Part under the same parent become one BOM line with an aggregated quantity.
 * Suppressed occurrences, including their descendants, do not contribute.
 * Missing PLM identity is returned as an unresolved row; names and filenames
 * are deliberately not used to invent a match.
 */
export function buildCadBomManifest(
  manifest: CadCheckinManifest,
): CadBomManifestResult {
  const byId = new Map(
    manifest.occurrences.map((occurrence) => [
      occurrence.occurrenceId,
      occurrence,
    ]),
  )
  const activeById = new Map<string, boolean>()

  const isActive = (occurrenceId: string): boolean => {
    const cached = activeById.get(occurrenceId)
    if (cached !== undefined) return cached

    const chain: Array<string> = []
    let current = byId.get(occurrenceId)
    let active = true

    while (current) {
      const known = activeById.get(current.occurrenceId)
      if (known !== undefined) {
        active = known
        break
      }
      chain.push(current.occurrenceId)
      if (current.suppressed) {
        active = false
        break
      }
      if (current.parentOccurrenceId === null) break
      current = byId.get(current.parentOccurrenceId)
    }

    for (const id of chain) activeById.set(id, active)
    return active
  }

  const lineByKey = new Map<
    string,
    CadBomLine & { occurrenceIds: Array<string>; findNumbers: Set<number | null> }
  >()
  const unresolved: Array<UnresolvedCadOccurrence> = []

  for (const occurrence of manifest.occurrences) {
    if (!isActive(occurrence.occurrenceId)) continue

    const parentMasterId =
      occurrence.parentOccurrenceId === null
        ? manifest.checkout.rootItemMasterId
        : byId.get(occurrence.parentOccurrenceId)?.plmItemMasterId

    if (!occurrence.plmItemMasterId) {
      unresolved.push({
        occurrenceId: occurrence.occurrenceId,
        name: occurrence.name,
        partNumber: occurrence.partNumber,
        reason: 'unmapped-part',
      })
      continue
    }

    if (!parentMasterId) {
      unresolved.push({
        occurrenceId: occurrence.occurrenceId,
        name: occurrence.name,
        partNumber: occurrence.partNumber,
        reason: 'unmapped-parent',
      })
      continue
    }

    const referenceDesignator =
      normalizeReferenceDesignator(occurrence.referenceDesignator)
    const option = occurrence.option ?? null
    const targetMakeCode = occurrence.targetMakeCode ?? null
    const line: CadBomLine = {
      parentMasterId,
      childMasterId: occurrence.plmItemMasterId,
      referenceDesignator,
      option,
      targetMakeCode,
      quantity: 1,
      findNumber: occurrence.findNumber ?? null,
    }
    const key = cadBomLineKey(line)
    const existing = lineByKey.get(key)

    if (existing) {
      existing.quantity += 1
      existing.occurrenceIds.push(occurrence.occurrenceId)
      existing.findNumbers.add(line.findNumber)
    } else {
      lineByKey.set(key, {
        ...line,
        occurrenceIds: [occurrence.occurrenceId],
        findNumbers: new Set([line.findNumber]),
      })
    }
  }

  const lines: Array<CadBomLine> = []
  const issues: Array<CadBomManifestIssue> = []

  for (const line of lineByKey.values()) {
    const findNumbers = [...line.findNumbers]
    if (findNumbers.length > 1) {
      issues.push({
        reason: 'conflicting-find-number',
        parentMasterId: line.parentMasterId,
        childMasterId: line.childMasterId,
        referenceDesignator: line.referenceDesignator,
        option: line.option,
        targetMakeCode: line.targetMakeCode,
        occurrenceIds: [...line.occurrenceIds].sort(),
        findNumbers: [...findNumbers].sort(
          (a, b) => (a ?? -1) - (b ?? -1),
        ),
      })
    }
    lines.push({
      parentMasterId: line.parentMasterId,
      childMasterId: line.childMasterId,
      referenceDesignator: line.referenceDesignator,
      option: line.option,
      targetMakeCode: line.targetMakeCode,
      quantity: line.quantity,
      // A conflicting value is deliberately not selected as the winner.
      findNumber: findNumbers.length === 1 ? findNumbers[0]! : null,
    })
  }

  const compareText = (a: string, b: string): number =>
    a < b ? -1 : a > b ? 1 : 0

  lines.sort((a, b) => compareText(cadBomLineKey(a), cadBomLineKey(b)))
  unresolved.sort((a, b) => compareText(a.occurrenceId, b.occurrenceId))
  issues.sort((a, b) =>
    compareText(
      cadBomLineKey({
        parentMasterId: a.parentMasterId,
        childMasterId: a.childMasterId,
        referenceDesignator: a.referenceDesignator,
        option: a.option,
        targetMakeCode: a.targetMakeCode,
        quantity: 0,
        findNumber: null,
      }),
      cadBomLineKey({
        parentMasterId: b.parentMasterId,
        childMasterId: b.childMasterId,
        referenceDesignator: b.referenceDesignator,
        option: b.option,
        targetMakeCode: b.targetMakeCode,
        quantity: 0,
        findNumber: null,
      }),
    ),
  )

  return { lines, unresolved, issues }
}

/** Compare the manifest-derived BOM with a branch-aware PLM BOM snapshot. */
export function diffCadBomLines(
  current: Array<CadBomLine>,
  proposed: Array<CadBomLine>,
): Array<CadBomChange> {
  const currentByKey = new Map(
    current.map((line) => [cadBomLineKey(line), line]),
  )
  const proposedByKey = new Map(
    proposed.map((line) => [cadBomLineKey(line), line]),
  )
  const keys = [...new Set([...currentByKey.keys(), ...proposedByKey.keys()])]
    .sort()

  const changes: Array<CadBomChange> = []
  for (const key of keys) {
    const before = currentByKey.get(key) ?? null
    const after = proposedByKey.get(key) ?? null

    if (!before) {
      changes.push({ type: 'added', before: null, after })
    } else if (!after) {
      changes.push({ type: 'removed', before, after: null })
    } else if (
      before.quantity !== after.quantity ||
      before.findNumber !== after.findNumber
    ) {
      changes.push({ type: 'modified', before, after })
    }
  }

  return changes
}
