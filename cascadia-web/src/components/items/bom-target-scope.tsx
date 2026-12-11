// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { entityQuery } from '@/query'
import {
  itemSearchQuery,
  itemTextSearchQuery,
} from '@/query/options/item-search'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'

/** The relationship type that carries BOM structure. */
export const BOM_RELATIONSHIP_TYPE = 'BOM'

/**
 * BOM lines are Part-to-Part — see the `BOM` entry in `partRelationships`
 * (`@/items/types/part`), whose `targetTypes` is `['Part']`.
 */
export const BOM_TARGET_ITEM_TYPE = 'Part'

/** Maximum number of Parts per browse query. */
export const BOM_TARGET_FETCH_LIMIT = 200

/**
 * How many items to list when browsing an unscoped relationship type.
 *
 * Unscoped there is no bounded set to fetch whole, so this is a sample of what
 * exists — most-recently-created first — not a searchable universe. Finding a
 * specific item is the search box's job, and it asks the server.
 */
const BROWSE_FETCH_LIMIT = 20

/**
 * How many matches a server-side search returns.
 *
 * Larger than the browse list because these rows all matched what the user
 * typed, and smaller than the BOM fetch because nothing filters them further
 * in the page.
 */
const SEARCH_FETCH_LIMIT = 50

/**
 * Shortest term worth sending. `searchByItemNumber` returns nothing below two
 * characters, so a one-character term narrows the browse list in the page
 * rather than making a request that is guaranteed to come back empty.
 */
const MIN_SERVER_SEARCH_CHARS = 2

/** The fields of the source item that decide what its BOM may point at. */
interface SourceItem {
  masterId: string
  designId?: string | null
}

/** A row in a relationship target picker, as the search endpoint returns it. */
export interface TargetItem {
  id: string
  masterId: string
  itemNumber: string
  revision: string
  itemType: string
  name: string
  state: string
  /** Design metadata the endpoint adds, relative to `contextDesignId`. */
  designCode?: string | null
  designName?: string | null
  isExternal?: boolean
}

export interface BomTargetScope {
  /** Whether the relationship is an assembly edge. */
  active: boolean
  /** Source Design for local results and external badges. */
  designId?: string
  /** Master ID of the source item, so a picker can drop it from its own list. */
  sourceMasterId?: string
  /** The scope is still resolving — hold the search rather than run it unscoped. */
  loading: boolean
}

/** Resolve the source Design to prioritize local candidates and label external ones. */
export function useBomTargetScope(
  itemId: string,
  relationshipType: string,
): BomTargetScope {
  const active =
    relationshipType === BOM_RELATIONSHIP_TYPE ||
    relationshipType === 'Child Part'

  const { data: source, isPending: sourcePending } = useQuery(
    entityQuery<SourceItem>('items', itemId, 'item', active),
  )
  const designId = source?.designId ?? undefined

  if (!active) {
    return { active: false, loading: false }
  }

  return {
    active: true,
    designId,
    sourceMasterId: source?.masterId,
    loading: sourcePending,
  }
}

/** Browse or search accessible Parts, prioritizing the source Design. */
export function useRelationshipTargets({
  itemId,
  relationshipType,
  itemType,
  search = '',
}: {
  itemId: string
  relationshipType: string
  /** The user's item-type choice. Ignored while BOM fixes the type to Part. */
  itemType: string
  /** Raw search box text. Debounced here; callers pass it through unchanged. */
  search?: string
}): { scope: BomTargetScope; candidates: Array<TargetItem>; loading: boolean } {
  const scope = useBomTargetScope(itemId, relationshipType)

  const debounced = useDebouncedValue(search.trim())
  // Below the server's own minimum the request would return nothing, so short
  // terms narrow the browse list in the page instead of asking about them.
  const searching = debounced.length >= MIN_SERVER_SEARCH_CHARS

  // --- Browsing ---
  const designBrowse = useQuery(
    itemSearchQuery<TargetItem>(
      {
        itemType: BOM_TARGET_ITEM_TYPE,
        limit: BOM_TARGET_FETCH_LIMIT,
        designScope: 'current',
        contextDesignId: scope.designId,
      },
      scope.active && !searching,
    ),
  )

  const allDesignsBrowse = useQuery(
    itemSearchQuery<TargetItem>(
      {
        itemType: BOM_TARGET_ITEM_TYPE,
        limit: BOM_TARGET_FETCH_LIMIT,
        designScope: 'all',
        contextDesignId: scope.designId,
      },
      scope.active && !searching,
    ),
  )

  const typeBrowse = useQuery(
    itemSearchQuery<TargetItem>(
      { itemType, limit: BROWSE_FETCH_LIMIT },
      !scope.active && !searching,
    ),
  )

  // --- Searching ---
  const designSearch = useQuery(
    itemTextSearchQuery<TargetItem>(
      {
        q: debounced,
        types: [BOM_TARGET_ITEM_TYPE],
        limit: SEARCH_FETCH_LIMIT,
        designScope: 'current',
        contextDesignId: scope.designId,
      },
      scope.active && searching && Boolean(scope.designId),
    ),
  )

  const allDesignsSearch = useQuery(
    itemTextSearchQuery<TargetItem>(
      {
        q: debounced,
        types: [BOM_TARGET_ITEM_TYPE],
        limit: SEARCH_FETCH_LIMIT,
        designScope: 'all',
        contextDesignId: scope.designId,
      },
      scope.active && searching,
    ),
  )

  const typeSearch = useQuery(
    itemTextSearchQuery<TargetItem>(
      { q: debounced, types: [itemType], limit: SEARCH_FETCH_LIMIT },
      !scope.active && searching,
    ),
  )

  const candidates = useMemo(() => {
    const sources = scope.active
      ? searching
        ? [designSearch.data, allDesignsSearch.data]
        : [designBrowse.data, allDesignsBrowse.data]
      : [searching ? typeSearch.data : typeBrowse.data]

    // A term too short to send still narrows what is on screen, so the list
    // reacts to the first keystroke instead of sitting still until the second.
    const narrow = !searching && debounced.length > 0
    const term = debounced.toLowerCase()

    // The all-Design results can repeat candidates from the source Design.
    const byId = new Map<string, TargetItem>()
    for (const item of sources.flatMap((rows) => rows ?? [])) {
      // An item is never its own BOM child — by masterId, so the copies it has
      // on other branches go too
      const isSelf = scope.sourceMasterId
        ? item.masterId === scope.sourceMasterId
        : item.id === itemId
      if (isSelf) continue
      if (
        narrow &&
        !item.itemNumber.toLowerCase().includes(term) &&
        !item.name.toLowerCase().includes(term)
      ) {
        continue
      }
      byId.set(item.id, item)
    }
    return [...byId.values()]
  }, [
    scope.active,
    scope.sourceMasterId,
    itemId,
    searching,
    debounced,
    designBrowse.data,
    allDesignsBrowse.data,
    typeBrowse.data,
    designSearch.data,
    allDesignsSearch.data,
    typeSearch.data,
  ])

  // `isLoading` rather than `isPending`, so a query still held back by its
  // `enabled` guard doesn't read as one in flight
  const loading =
    (scope.active
      ? scope.loading ||
        (searching
          ? designSearch.isLoading || allDesignsSearch.isLoading
          : designBrowse.isLoading || allDesignsBrowse.isLoading)
      : searching
        ? typeSearch.isLoading
        : typeBrowse.isLoading) ||
    // The settled term trailing the box is still work in progress from the
    // user's side, so the list reads as loading rather than as stale results
    search.trim() !== debounced

  return { scope, candidates, loading }
}

/** Explains why the target picker is showing these parts and no others. */
export function BomScopeNotice({ scope }: { scope: BomTargetScope }) {
  if (!scope.active) return null

  return (
    <div className="flex gap-3 p-3 bg-cyan-50 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-800 rounded-lg">
      <Info className="h-5 w-5 text-cyan-600 dark:text-cyan-400 flex-shrink-0 mt-0.5" />
      <div className="text-sm">
        <p className="font-medium text-cyan-900 dark:text-cyan-100">
          Child parts can belong to another Design
        </p>
        <p className="text-cyan-700 dark:text-cyan-300 mt-0.5">
          Search for a Part in any Design you can access.
        </p>
      </div>
    </div>
  )
}
