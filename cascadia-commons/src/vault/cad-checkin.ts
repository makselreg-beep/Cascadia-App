// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { z } from 'zod'
import { checkoutGenerationSchema } from '../services/types/checkout-generation'
import { optionConditionSchema } from '../types/variants'

/**
 * Versioned wire contract between a CAD adapter and Cascadia PLM.
 *
 * This is intentionally a manifest contract, not a file-upload API: the
 * prepare/transfer/finalize endpoints own the transport and session lifecycle.
 * Client hashes are hints only; the server recomputes SHA-256 from received
 * bytes before deciding whether a new vault File Version is required.
 */
export const CAD_CHECKIN_PROTOCOL_VERSION = 1 as const

const uuidSchema = z.string().uuid()
const sha256Schema = z
  .string()
  .regex(/^[a-f0-9]{64}$/i, 'Expected SHA-256 hex')
  .transform((value) => value.toLowerCase())

export const CAD_CHECKIN_FILE_ROLES = [
  'native-cad',
  'neutral-cad',
  'mesh',
  'drawing',
  'document',
  'other',
] as const

export const cadCheckinFileBaseSchema = z.object({
  fileId: uuidSchema,
  fileVersion: z.number().int().positive(),
  checkoutGeneration: checkoutGenerationSchema.optional(),
  sha256: sha256Schema,
})

export const cadCheckinFileSchema = z.object({
  /** Stable only within this manifest; used to match upload parts to entries. */
  clientFileId: z.string().trim().min(1).max(160),
  /** PLM owner identity. masterId survives Part revisions. */
  plmItemMasterId: uuidSchema,
  /** Branch-specific item row; optional until the branch row is resolved. */
  plmItemId: uuidSchema.optional(),
  /** Present when this file already exists in the checked-out vault scope. */
  base: cadCheckinFileBaseSchema.optional(),
  fileName: z.string().trim().min(1).max(512),
  /** Relative to the CAD workspace root; absolute paths are not accepted. */
  relativePath: z.string().trim().min(1).max(2048),
  mimeType: z.string().trim().min(1).max(200),
  sizeBytes: z.number().int().nonnegative(),
  sha256: sha256Schema,
  role: z.enum(CAD_CHECKIN_FILE_ROLES),
})

export const cadCheckinDeletedFileSchema = z.object({
  fileId: uuidSchema,
  fileVersion: z.number().int().positive(),
})

const cadBomStateSchema = z.enum([
  'leaf',
  'assembly_partial',
  'assembly_complete',
])

export const cadCheckinOccurrenceSchema = z.object({
  /** Stable identity of this occurrence in the native CAD document. */
  occurrenceId: z.string().trim().min(1).max(512),
  /** Stable identity of the referenced CAD component definition, if exposed. */
  sourceComponentId: z.string().trim().min(1).max(512).optional(),
  /** Parent occurrence; null means a direct child of the checkout root. */
  parentOccurrenceId: z.string().trim().min(1).max(512).nullable(),
  /** Completeness of this occurrence's own BOM, independent of its parent. */
  bomState: cadBomStateSchema.optional(),
  /** Existing PLM identity. Names and paths below are never identity. */
  plmItemMasterId: uuidSchema.optional(),
  plmItemId: uuidSchema.optional(),
  plmRelationshipId: uuidSchema.optional(),
  /** Links this occurrence to a file entry in this manifest. */
  clientFileId: z.string().trim().min(1).max(160).optional(),
  /** Existing viewer node key, when the adapter is working from a converted model. */
  nodeKey: z.string().trim().min(1).max(512).optional(),
  name: z.string().trim().min(1).max(512),
  partNumber: z.string().trim().max(160).optional(),
  path: z.array(z.string().trim().min(1).max(512)).min(1).max(64),
  referenceDesignator: z.string().trim().max(160).optional(),
  findNumber: z.number().int().positive().optional(),
  option: optionConditionSchema.nullable().optional(),
  targetMakeCode: z.string().trim().min(1).max(50).nullable().optional(),
  /** Suppressed occurrences are present in the document but not in the BOM. */
  suppressed: z.boolean().default(false),
})

export const cadCheckinManifestSchema = z
  .object({
    protocolVersion: z.literal(CAD_CHECKIN_PROTOCOL_VERSION),
    checkout: z.object({
      /** Opaque session ID issued by the PLM checkout/prepare endpoint. */
      checkoutId: uuidSchema,
      checkoutGeneration: checkoutGenerationSchema.optional(),
      branchId: uuidSchema,
      rootItemId: uuidSchema,
      rootItemMasterId: uuidSchema,
      baseCommitId: uuidSchema.optional(),
    }),
    rootBomState: cadBomStateSchema.optional(),
    source: z.object({
      application: z.string().trim().min(1).max(120),
      version: z.string().trim().max(120).optional(),
      documentId: z.string().trim().max(512).optional(),
    }),
    files: z.array(cadCheckinFileSchema).max(10_000),
    occurrences: z.array(cadCheckinOccurrenceSchema).max(50_000),
    /** Deletion is explicit; absence from files never means delete. */
    deletedFiles: z.array(cadCheckinDeletedFileSchema).max(10_000).default([]),
  })
  .superRefine((manifest, context) => {
    const fileIds = new Set<string>()
    const baseFileIds = new Set<string>()
    const paths = new Set<string>()

    for (const [index, file] of manifest.files.entries()) {
      if (fileIds.has(file.clientFileId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['files', index, 'clientFileId'],
          message: 'clientFileId must be unique within a manifest',
        })
      }
      fileIds.add(file.clientFileId)

      if (file.base) {
        if (baseFileIds.has(file.base.fileId)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['files', index, 'base', 'fileId'],
            message: 'A base file may appear only once in a manifest',
          })
        }
        baseFileIds.add(file.base.fileId)
      }

      // CAD workspaces commonly live on Windows and macOS; reject paths that
      // collide on a case-insensitive filesystem before upload starts.
      const normalizedPath = file.relativePath
        .replaceAll('\\', '/')
        .toLowerCase()
      if (
        normalizedPath.startsWith('/') ||
        normalizedPath.split('/').some((segment) => segment === '..') ||
        /^[a-z]:/i.test(normalizedPath)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['files', index, 'relativePath'],
          message: 'relativePath must stay inside the CAD workspace',
        })
      }
      if (paths.has(normalizedPath)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['files', index, 'relativePath'],
          message: 'relativePath must be unique (case-insensitive)',
        })
      }
      paths.add(normalizedPath)
    }

    const occurrenceById = new Map<string, number>()
    for (const [index, occurrence] of manifest.occurrences.entries()) {
      if (occurrenceById.has(occurrence.occurrenceId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['occurrences', index, 'occurrenceId'],
          message: 'occurrenceId must be unique within a manifest',
        })
      }
      occurrenceById.set(occurrence.occurrenceId, index)

      if (occurrence.plmItemId && !occurrence.plmItemMasterId) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['occurrences', index, 'plmItemMasterId'],
          message: 'plmItemMasterId is required when plmItemId is supplied',
        })
      }

      if (occurrence.clientFileId && !fileIds.has(occurrence.clientFileId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['occurrences', index, 'clientFileId'],
          message: 'clientFileId must reference a file in this manifest',
        })
      }
    }

    for (const [index, occurrence] of manifest.occurrences.entries()) {
      const directParentIndex =
        occurrence.parentOccurrenceId === null
          ? undefined
          : occurrenceById.get(occurrence.parentOccurrenceId)
      const parentState =
        occurrence.parentOccurrenceId === null
          ? manifest.rootBomState
          : directParentIndex === undefined
            ? undefined
            : manifest.occurrences[directParentIndex]?.bomState
      if (parentState === 'leaf') {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['occurrences', index, 'parentOccurrenceId'],
          message: 'A leaf cannot have component occurrences',
        })
      }
      if (
        occurrence.parentOccurrenceId !== null &&
        !occurrenceById.has(occurrence.parentOccurrenceId)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['occurrences', index, 'parentOccurrenceId'],
          message:
            'parentOccurrenceId must reference an occurrence in this manifest',
        })
        continue
      }

      // A parent chain must terminate at the checkout root. Cycles make the
      // submitted CAD structure impossible to compare deterministically.
      const visited = new Set<string>([occurrence.occurrenceId])
      let parentId = occurrence.parentOccurrenceId
      while (parentId !== null) {
        if (visited.has(parentId)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['occurrences', index, 'parentOccurrenceId'],
            message: 'Occurrence parent relationships must not contain cycles',
          })
          break
        }
        visited.add(parentId)
        const parentIndex = occurrenceById.get(parentId)
        if (parentIndex === undefined) break
        parentId = manifest.occurrences[parentIndex]!.parentOccurrenceId
      }
    }

    const deletedIds = new Set<string>()
    for (const [index, deleted] of manifest.deletedFiles.entries()) {
      if (baseFileIds.has(deleted.fileId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['deletedFiles', index, 'fileId'],
          message: 'A file cannot be present and deleted in the same manifest',
        })
      }
      if (deletedIds.has(deleted.fileId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['deletedFiles', index, 'fileId'],
          message: 'A file may be deleted only once per manifest',
        })
      }
      deletedIds.add(deleted.fileId)
    }
  })

export type CadCheckinFile = z.infer<typeof cadCheckinFileSchema>
export type CadCheckinOccurrence = z.infer<typeof cadCheckinOccurrenceSchema>
export type CadCheckinManifest = z.infer<typeof cadCheckinManifestSchema>
