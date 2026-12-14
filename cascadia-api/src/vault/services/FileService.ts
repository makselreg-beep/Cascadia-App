// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm'
import {
  FILE_CATEGORY_VALUES,
  THUMBNAIL_FILE_CATEGORY,
  isFileCategory,
} from '@cascadia/commons/vault/file-categories'
import {
  applicabilityMatches,
  findUndeclared,
  optionApplicabilitySchema,
} from '@cascadia/commons/types/variants'
import { db } from '../../db'
import { commitAncestorSetCte } from '../../db/commit-ancestry'
import {
  assertCheckoutGeneration,
  checkoutFence,
  nextCheckoutGeneration,
  recordCheckoutRelease,
  releasedCheckout,
} from '../../services/checkout-locks'
import {
  FILE_CHECKED_IN,
  FILE_DELETED,
  FILE_RESTORED,
  FILE_UPLOADED,
  publishDomainEvent,
} from '../../events'
import {
  branches,
  commits,
  designs,
  itemFieldChanges,
  itemVersions,
  items,
  parts,
  users,
  cadPartEmbodiments,
  vaultFileHistory,
  vaultFiles,
  vaultFileTransferPlacements,
} from '../../db/schema'
import { StorageFactory } from '../storage'
import {
  canonicalizeItemFileName,
  detectFileCategory,
  extractFileMetadata,
  generateFileHash,
  generateStoragePath,
  getAllowedExtensions,
  getFileExtension,
  getThumbnailImageExtensions,
  isFileTypeAllowed,
  isThumbnailableImage,
  nativeCadNamingMode,
  sanitizeFilename,
  validateFileSize,
} from '../utils'
import { CommitService } from '../../services/CommitService'
import { BranchService } from '../../services/BranchService'
import { VersionResolver } from '../../services/VersionResolver'
import { ItemService } from '../../items/services/ItemService'
import type {
  CategorySource,
  FileCategory,
} from '@cascadia/commons/vault/file-categories'
import type { SQL } from 'drizzle-orm'
import type { TransactionClient } from '../../db'
import type { FileUploadMetadata, VaultStorage } from '../storage'
import { requireFileAccess } from '@/auth/access'
import { requireItemFileMutation } from '@/vault/file-mutation-policy'
import type { AccessScope } from '@/db/filters'
import type {
  FileRecord,
  FileRecordWithItem,
} from '@cascadia/commons/vault/types'
import type { OptionApplicability } from '@cascadia/commons/types/variants'
import { vaultLogger } from '@/logging/logger'
import { accessScopeCondition, notDeleted } from '@/db/filters'
import { takeFirst } from '@/db/take-first'
import { asPostgresError, constraintOf, isUniqueViolation } from '@/errors/pg'
import {
  AlreadyExistsError,
  ConflictError,
  FileTooLargeError,
  FileTypeNotAllowedError,
  InternalError,
  NotFoundError,
  PermissionDeniedError,
  ResourceLockedError,
  ValidationError,
} from '@/errors'

/**
 * How a file's bytes were read, as recorded in `vault_file_history`.
 *
 * `view` is the in-app viewer rendering a file; `download` is a copy leaving
 * the system. Auditors care about the distinction, so the two never collapse
 * into one another.
 */
export type FileAccessAction = 'download' | 'view'
// Wire types live in commons so the web can name them; re-exported so
// server callers keep importing them from here.
export type {
  CadMetadata,
  FileRecord,
  FileRecordWithItem,
} from '@cascadia/commons/vault/types'

export interface UploadFileOptions {
  itemId: string
  branchId?: string
  file: Buffer
  metadata: FileUploadMetadata
  uploadedBy: string
  maxSizeBytes?: number
  allowDuplicates?: boolean
  /** Defer history commit creation to a compound operation. */
  skipCommit?: boolean
  /** Optional stable id supplied by an idempotent compound upload. */
  fileId?: string
  guard?: (tx: TransactionClient) => Promise<void>
  /** Designate this upload as the item's thumbnail (image files only) */
  isItemThumbnail?: boolean
  /** Null/omitted means common to every execution of the owning Part. */
  applicability?: OptionApplicability | null
}

export interface CheckoutInfo {
  fileId: string
  userId: string
}

/**
 * The version context an item's files are listed in. A vault file is visible
 * everywhere when its `branchId` is null (legacy and promoted files), on main
 * and every branch when it is the main branch's, and only on its own branch
 * when it is a change-order or workspace branch's.
 *
 * Naming neither branch is no context at all, and every file shows — the
 * listing's behaviour for a caller that sends no version context.
 */
export interface FileVisibilityContext {
  branchId?: string
  mainBranchId?: string
}

/**
 * What `fileSummary` reports for one item: the files its listing shows,
 * counted once each.
 *
 * `total` is the number of files `GET /items/:id/files` shows in the same
 * context, counting each file at its latest version: the listing also returns
 * a file's earlier versions as rows of their own, and a PDF checked in three
 * times is still one PDF. `byCategory` carries every category in the vocabulary, zero when
 * absent; `byExtension` only the extensions present, lowercased and without
 * the dot. A file with no category in the vocabulary, or no extension, counts
 * toward `total` alone, so either breakdown can sum to less than it.
 */
export interface ItemFileSummary {
  total: number
  byCategory: Record<FileCategory, number>
  byExtension: Record<string, number>
}

/**
 * Item ids per summary query: well under Postgres's 65,535 bind parameters.
 * The item list's `limit` is uncapped, so a page is not bounded by anything
 * smaller.
 */
const FILE_SUMMARY_CHUNK = 10_000

/**
 * The conditions, beside the item's own, that decide which of its files a
 * listing shows in a version context.
 *
 * The one statement of the rule. `listItemFilesAtContext` lists with it and
 * `summarizeItemFiles` counts with it, because the summary's promise is to
 * count the files the listing would show — and a second copy of this rule is
 * how that promise would quietly stop being kept.
 */
function listedFileConditions(
  context: FileVisibilityContext,
  includeDeleted: boolean,
): Array<SQL | undefined> {
  const conditions: Array<SQL | undefined> = [
    // Generated thumbnails are system-managed and never listed.
    or(
      isNull(vaultFiles.fileCategory),
      ne(vaultFiles.fileCategory, THUMBNAIL_FILE_CATEGORY),
    ),
  ]

  if (!includeDeleted) {
    conditions.push(isNull(vaultFiles.deletedAt))
  }

  if (context.branchId || context.mainBranchId) {
    const visible = [isNull(vaultFiles.branchId)]
    if (context.mainBranchId) {
      visible.push(eq(vaultFiles.branchId, context.mainBranchId))
    }
    if (context.branchId && context.branchId !== context.mainBranchId) {
      visible.push(eq(vaultFiles.branchId, context.branchId))
    }
    conditions.push(or(...visible))
  }

  return conditions
}

function emptyFileSummary(): {
  total: number
  byCategory: Record<FileCategory, number>
  byExtension: Map<string, number>
} {
  return {
    total: 0,
    byCategory: Object.fromEntries(
      FILE_CATEGORY_VALUES.map((category) => [category, 0]),
    ) as Record<FileCategory, number>,
    // A Map rather than an object while counting: an extension is whatever
    // follows the last dot of a stored name, and `constructor` or `__proto__`
    // would read an inherited member out of a plain object.
    byExtension: new Map(),
  }
}

/**
 * Service layer for vault file operations
 * Handles file upload, download, versioning, check-out/check-in
 */
const MAX_FILE_CHECKOUT_HOURS = parseInt(
  process.env.MAX_FILE_CHECKOUT_HOURS || '24',
  10,
)

class BoundCadDocumentError extends ConflictError {
  constructor() {
    super('Shared or pinned CAD content requires coordinated document editing')
  }
}

export class FileService {
  /**
   * Get storage instance from database settings (with fallback to env)
   */
  static async getStorage(): Promise<VaultStorage> {
    return StorageFactory.createFromSettings()
  }

  /**
   * The name an uploaded or checked-in file is stored under, plus the name it
   * was submitted as (`sourceFileName`) when the two differ.
   *
   * Under the default `VAULT_NATIVE_CAD_NAMING=preserve` this is the submitted
   * name, always. Under `itemNumber`, a native CAD authoring file is stored as
   * `<itemNumber>.<ext>` (`canonicalizeItemFileName`); the submitted name is
   * kept in the file's metadata, where `GET /items/by-filename` still finds
   * it. Neutral, mesh and non-CAD files are never renamed.
   *
   * The item-number name is only taken while it is free. When another current
   * file on the item, visible in the same branch context, already has it —
   * compared case-insensitively, as the Windows and macOS filesystems CAD
   * workspaces live on do — the file keeps its submitted name rather than
   * becoming a second attachment no workspace could hold beside the first.
   * `replacingFileId` is the version chain a check-in extends; a new version
   * of the canonical file is never a clash with itself.
   */
  private static async resolveStoredFileName(args: {
    item: { id: string; itemNumber: string }
    submittedFileName: string
    branchId: string | null
    replacingFileId?: string
  }): Promise<{ originalFileName: string; sourceFileName?: string }> {
    const { item, submittedFileName, branchId, replacingFileId } = args
    const submitted = { originalFileName: submittedFileName }

    if (nativeCadNamingMode() !== 'itemNumber') return submitted

    const canonical = canonicalizeItemFileName(
      item.itemNumber,
      submittedFileName,
    )
    if (canonical === submittedFileName) return submitted

    const clash = await db
      .select({ id: vaultFiles.id })
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, item.id),
          eq(vaultFiles.isLatestVersion, true),
          isNull(vaultFiles.deletedAt),
          eq(
            sql`lower(${vaultFiles.originalFileName})`,
            canonical.toLowerCase(),
          ),
          replacingFileId ? ne(vaultFiles.id, replacingFileId) : undefined,
          await this.sharesBranchContextWith(branchId),
        ),
      )
      .limit(1)
    if (clash.length > 0) return submitted

    return { originalFileName: canonical, sourceFileName: submittedFileName }
  }

  /**
   * Files that some branch context lists together with a file on `branchId`,
   * by the visibility rule `listItemFilesAtContext` applies: a file on no
   * branch is visible everywhere, a file on the design's main branch is
   * visible on every branch, and a file on any other branch only there.
   * `undefined` when that is every file.
   */
  private static async sharesBranchContextWith(
    branchId: string | null,
  ): Promise<SQL | undefined> {
    if (!branchId) return undefined

    const branch = (
      await db
        .select({ mainBranchId: designs.defaultBranchId })
        .from(branches)
        .innerJoin(designs, eq(designs.id, branches.designId))
        .where(eq(branches.id, branchId))
        .limit(1)
    ).at(0)
    const mainBranchId = branch?.mainBranchId ?? null
    if (branchId === mainBranchId) return undefined

    return or(
      isNull(vaultFiles.branchId),
      eq(vaultFiles.branchId, branchId),
      mainBranchId ? eq(vaultFiles.branchId, mainBranchId) : undefined,
    )
  }

  /**
   * Upload a file to the vault
   */
  static async uploadFile(options: UploadFileOptions): Promise<FileRecord> {
    const {
      itemId,
      branchId,
      file,
      metadata: submitted,
      uploadedBy,
      maxSizeBytes = 100 * 1024 * 1024, // 100MB default
      allowDuplicates = true, // Opt-in: set false to reject files with duplicate SHA-256 hashes per item
      skipCommit = false,
      fileId: requestedFileId,
      isItemThumbnail = false,
      applicability = null,
    } = options

    // Validate file size
    if (!validateFileSize(file.length, maxSizeBytes)) {
      throw new FileTooLargeError(maxSizeBytes, file.length)
    }

    // Validate file type
    if (!isFileTypeAllowed(submitted.originalFileName, submitted.mimeType)) {
      const ext = getFileExtension(submitted.originalFileName)
      throw new FileTypeNotAllowedError(
        ext || submitted.mimeType,
        getAllowedExtensions(),
      )
    }

    // Reject a non-image thumbnail request before storing any bytes
    if (
      isItemThumbnail &&
      !isThumbnailableImage(submitted.originalFileName, submitted.mimeType)
    ) {
      throw new ValidationError(
        `Only image files can be used as an item thumbnail (${getThumbnailImageExtensions().join(', ')})`,
      )
    }

    // Get item to validate it exists and get masterId
    const result = await db
      .select()
      .from(items)
      .where(eq(items.id, itemId))
      .limit(1)

    const item = result.at(0)

    if (!item) {
      throw new NotFoundError('Item', itemId)
    }

    // The submitted name, unless this deployment names native CAD files
    // after their item (VAULT_NATIVE_CAD_NAMING=itemNumber).
    const metadata: FileUploadMetadata = {
      ...submitted,
      ...(await this.resolveStoredFileName({
        item,
        submittedFileName: submitted.originalFileName,
        branchId: branchId ?? null,
      })),
    }

    const normalizedApplicability = await this.normalizeApplicability(
      itemId,
      applicability,
    )

    if (isItemThumbnail && normalizedApplicability) {
      throw new ValidationError(
        'The item thumbnail must be common to every execution',
        [
          {
            field: 'applicability',
            message:
              'A configuration-specific file cannot be the item thumbnail',
            code: 'THUMBNAIL_NOT_COMMON',
          },
        ],
      )
    }

    // Generate file hash
    const fileHash = await generateFileHash(file)

    // A compound CAD check-in supplies a stable file id so a retried finalize
    // can discover the already-created row instead of creating a duplicate.
    if (requestedFileId) {
      const existing = await this.getFileMetadata(requestedFileId)
      if (existing) {
        if (
          existing.itemId !== itemId ||
          existing.branchId !== (branchId ?? null) ||
          existing.fileHash !== fileHash ||
          !existing.isLatestVersion ||
          existing.deletedAt
        ) {
          throw new ConflictError(
            'The idempotent upload id is already associated with different file content',
            { operation: 'FileService.uploadFile', fileId: requestedFileId },
          )
        }
        return existing
      }
    }

    // Check for duplicates if not allowed
    if (!allowDuplicates) {
      const existing = await db
        .select()
        .from(vaultFiles)
        .where(
          and(
            eq(vaultFiles.itemId, itemId),
            eq(vaultFiles.fileHash, fileHash),
            isNull(vaultFiles.deletedAt),
          ),
        )
        .limit(1)

      if (existing.length > 0) {
        throw new AlreadyExistsError('File', metadata.originalFileName)
      }
    }

    // Generate unique file ID
    const fileId = requestedFileId ?? crypto.randomUUID()

    // Sanitize filename
    const sanitized = sanitizeFilename(metadata.originalFileName)

    // Generate storage path
    const storagePath = generateStoragePath(
      item.masterId,
      item.revision,
      options.guard ? crypto.randomUUID() : fileId,
      1, // Initial version
      sanitized,
    )

    // Store file in vault
    const storage = await this.getStorage()
    await storage.store(storagePath, file)

    // Verify file was stored correctly
    const storedSize = await storage.getSize(storagePath)
    if (storedSize !== file.length) {
      // Rollback - delete the file
      await storage.delete(storagePath)
      throw new InternalError(
        'File storage verification failed: stored size does not match upload size',
      )
    }

    // Everything from here through the row insert can throw: metadata
    // extraction reads the buffer, and the thumbnail clear and the insert both
    // touch the database. The bytes are already in the vault by then, so a
    // failure past this point would leave a blob no row names — drop it before
    // letting the error out.
    let fileRecord: typeof vaultFiles.$inferSelect
    try {
      // Extract additional metadata
      const extractedMetadata = await extractFileMetadata(
        metadata.originalFileName,
        metadata.mimeType,
        file,
      )

      const combinedMetadata = {
        ...extractedMetadata,
        description: metadata.description,
        ...metadata,
      }

      // Detect file category
      const fileCategory = detectFileCategory(
        metadata.originalFileName,
        metadata.mimeType,
      )

      // Check if this is the first CAD model for this item (auto-mark as primary)
      let isPrimaryModel = false
      if (fileCategory === 'cad_model') {
        const existingCadFiles = await db
          .select()
          .from(vaultFiles)
          .where(
            and(
              eq(vaultFiles.itemId, itemId),
              eq(vaultFiles.fileCategory, 'cad_model'),
              normalizedApplicability
                ? eq(vaultFiles.applicability, normalizedApplicability)
                : isNull(vaultFiles.applicability),
              isNull(vaultFiles.deletedAt),
            ),
          )
          .limit(1)

        // If no existing CAD files, mark this as primary
        isPrimaryModel = existingCadFiles.length === 0
      }

      // Insert file record
      fileRecord = await db.transaction(async (tx) => {
        await options.guard?.(tx)
        const [owner] = await tx
          .select({ designId: items.designId })
          .from(items)
          .where(eq(items.id, itemId))
          .for('share')
        if (!owner || owner.designId !== item.designId) {
          throw new ConflictError(
            'The item Design changed during upload. Refresh and retry.',
          )
        }
        if (isItemThumbnail) await this.clearItemThumbnailFlag(itemId, tx)
        return recordFileEvent(
          tx,
          FILE_UPLOADED,
          uploadedBy,
          null,
          takeFirst(
            await tx
              .insert(vaultFiles)
              .values({
                id: fileId,
                itemId,
                branchId: branchId ?? null,
                fileName: sanitized,
                originalFileName: metadata.originalFileName,
                fileSize: file.length,
                mimeType: metadata.mimeType,
                fileHash,
                storageType: (process.env.VAULT_TYPE as string) || 'local',
                storagePath,
                fileVersion: 1,
                isLatestVersion: true,
                isCheckedOut: false,
                uploadedBy,
                metadata: combinedMetadata,
                applicability: normalizedApplicability,
                fileCategory,
                isPrimaryModel,
                isItemThumbnail,
              })
              .returning(),
          ),
        )
      })
    } catch (error) {
      await this.discardOrphanedBlob(storagePath)
      throw error
    }

    // Log upload action
    await this.logAction({
      fileId,
      action: 'upload',
      performedBy: uploadedBy,
      details: {
        originalFileName: metadata.originalFileName,
        fileSize: file.length,
        mimeType: metadata.mimeType,
        isItemThumbnail,
        applicability: normalizedApplicability,
      },
    })

    if (isItemThumbnail) {
      await this.logAction({
        fileId,
        action: 'set_thumbnail',
        performedBy: uploadedBy,
        details: { itemId, fileName: metadata.originalFileName },
      })
    }

    // Track file attachment in commit history
    if (item.designId && !skipCommit) {
      try {
        // Determine which branch to commit to
        const branchInfo = await ItemService.getItemBranchInfo(itemId)
        let targetBranchId: string | null = branchId ?? null

        if (!targetBranchId) {
          if (branchInfo) {
            targetBranchId = branchInfo.branchId
          } else {
            const mainBranch = await BranchService.getMainBranch(item.designId)
            targetBranchId = mainBranch?.id || null
          }
        }

        const historyBranchId = targetBranchId
        if (historyBranchId) {
          await db.transaction(async (tx) => {
            const branch = await BranchService.getByIdForUpdate(
              historyBranchId,
              tx,
            )
            const [owner] = await tx
              .select({ designId: items.designId })
              .from(items)
              .where(eq(items.id, itemId))
              .for('share')
            if (
              !branch ||
              !owner ||
              owner.designId !== item.designId ||
              branch.designId !== owner.designId
            )
              return
            await CommitService.create(
              {
                branchId: historyBranchId,
                message: `File attached to ${item.itemNumber || 'item'}: ${metadata.originalFileName}`,
                itemChanges: [
                  {
                    itemId,
                    changeType: 'modified',
                    fieldChanges: [
                      {
                        fieldName: 'file_attached',
                        fieldPath: 'files',
                        oldValue: null,
                        newValue: {
                          fileId,
                          fileName: metadata.originalFileName,
                          fileSize: file.length,
                          mimeType: metadata.mimeType,
                          applicability: normalizedApplicability,
                        },
                        fieldCategory: 'attribute',
                      },
                    ],
                  },
                ],
              },
              uploadedBy,
              tx,
            )
          })
        }
      } catch (error) {
        vaultLogger.warn(
          { err: error },
          'Failed to create commit for file upload',
        )
      }
    }

    return fileRecord as FileRecord
  }

  /**
   * Upload multiple files at once
   */
  static async uploadFiles(
    itemId: string,
    files: Array<{ data: Buffer; metadata: FileUploadMetadata }>,
    uploadedBy: string,
  ): Promise<Array<FileRecord>> {
    const results: Array<FileRecord> = []

    for (const file of files) {
      const result = await this.uploadFile({
        itemId,
        file: file.data,
        metadata: file.metadata,
        uploadedBy,
      })
      results.push(result)
    }

    return results
  }

  /**
   * Download a file from the vault
   *
   * `access` records why the bytes were read. Reading a controlled document in
   * the in-app viewer is a different event from taking a copy of it, and the
   * audit trail has to be able to tell them apart.
   */
  static async downloadFile(
    fileId: string,
    userId: string,
    access: FileAccessAction = 'download',
  ): Promise<Buffer> {
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (file.deletedAt) {
      throw new ValidationError('File has been deleted')
    }

    // Get file from storage
    const storage = await this.getStorage()
    const data = await storage.retrieve(file.storagePath)

    // Log the access
    await this.logAction({
      fileId,
      action: access,
      performedBy: userId,
      details: {
        fileSize: data.length,
      },
    })

    return data
  }

  /**
   * Create a read stream for a file (for large file downloads)
   */
  static async createFileStream(
    fileId: string,
    userId: string,
    access: FileAccessAction = 'download',
  ): Promise<ReadableStream> {
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (file.deletedAt) {
      throw new ValidationError('File has been deleted')
    }

    // Get stream from storage
    const storage = await this.getStorage()
    const stream = await storage.createReadStream(file.storagePath)

    // Log the access
    await this.logAction({
      fileId,
      action: access,
      performedBy: userId,
      details: {
        fileSize: file.fileSize,
        streaming: true,
      },
    })

    return stream
  }

  /**
   * Get file metadata without downloading
   */
  static async getFileMetadata(fileId: string): Promise<FileRecord | null> {
    const [file] = await db
      .select()
      .from(vaultFiles)
      .where(eq(vaultFiles.id, fileId))
      .limit(1)

    return file as FileRecord | null
  }

  /**
   * Canonicalise file applicability and prove every referenced option belongs
   * to the owning Part version. Non-Part items deliberately have no variant
   * vocabulary and may only keep common files.
   */
  static async normalizeApplicability(
    itemId: string,
    applicability: OptionApplicability | null | undefined,
    tx?: TransactionClient,
  ): Promise<OptionApplicability | null> {
    if (!applicability) return null

    const parsed = optionApplicabilitySchema.safeParse(applicability)
    if (!parsed.success) {
      throw new ValidationError('Invalid file applicability', [
        {
          field: 'applicability',
          message:
            parsed.error.issues[0]?.message ?? 'Invalid file applicability',
          code: 'APPLICABILITY_INVALID',
        },
      ])
    }

    const [part] = await (tx ?? db)
      .select({ optionModel: parts.optionModel })
      .from(parts)
      .where(eq(parts.itemId, itemId))
      .limit(1)

    if (!part?.optionModel) {
      throw new ValidationError(
        'Only a Part with an option model can have configuration-specific files',
        [
          {
            field: 'applicability',
            message: 'The owning Part has no option model',
            code: 'NO_OPTION_MODEL',
          },
        ],
      )
    }

    const fieldErrors = parsed.data.any.flatMap((condition, index) => {
      const problem = findUndeclared(part.optionModel!, condition)
      return problem
        ? [
            {
              field: `applicability.any.${index}`,
              message: problem,
              code: 'OPTION_NOT_DECLARED',
            },
          ]
        : []
    })
    if (fieldErrors.length > 0) {
      throw new ValidationError(fieldErrors[0]!.message, fieldErrors)
    }

    return parsed.data
  }

  /** Change which configurations use a file without changing its bytes. */
  static async setFileApplicability(
    fileId: string,
    applicability: OptionApplicability | null,
    userId: string,
  ): Promise<FileRecord> {
    const file = await this.getFileMetadata(fileId)
    if (!file) throw new NotFoundError('File', fileId)
    if (file.deletedAt) {
      throw new ValidationError('Cannot change applicability of a deleted file')
    }
    if (!file.isLatestVersion) {
      throw new ValidationError(
        'Cannot change applicability of a historical file version',
      )
    }
    if (file.fileCategory === THUMBNAIL_FILE_CATEGORY) {
      throw new ValidationError(
        'Generated thumbnails inherit applicability from their source file',
      )
    }

    const normalized = await this.normalizeApplicability(
      file.itemId,
      applicability,
    )
    if (file.isItemThumbnail && normalized) {
      throw new ValidationError(
        'The item thumbnail must be common to every execution',
      )
    }

    const updated = await db.transaction(async (tx) => {
      // A Part may have one primary CAD model in each applicability scope.
      // Moving a primary file into a scope therefore replaces that scope's
      // existing primary without disturbing primaries for other executions.
      if (file.isPrimaryModel) {
        await tx
          .update(vaultFiles)
          .set({ isPrimaryModel: false })
          .where(
            and(
              eq(vaultFiles.itemId, file.itemId),
              ne(vaultFiles.id, fileId),
              eq(vaultFiles.isPrimaryModel, true),
              normalized
                ? eq(vaultFiles.applicability, normalized)
                : isNull(vaultFiles.applicability),
            ),
          )
      }

      const [row] = await tx
        .update(vaultFiles)
        .set({ applicability: normalized })
        .where(eq(vaultFiles.id, fileId))
        .returning()

      // The generated thumbnail is an implementation detail of this model,
      // so it follows the same configuration automatically.
      if (file.thumbnailFileId) {
        await tx
          .update(vaultFiles)
          .set({ applicability: normalized })
          .where(eq(vaultFiles.id, file.thumbnailFileId))
      }
      return row
    })

    if (!updated) throw new NotFoundError('File', fileId)

    await this.logAction({
      fileId,
      action: 'set_applicability',
      performedBy: userId,
      details: {
        itemId: file.itemId,
        fileName: file.originalFileName,
        from: file.applicability,
        to: normalized,
      },
    })

    try {
      const [item] = await db
        .select({
          designId: items.designId,
          itemNumber: items.itemNumber,
        })
        .from(items)
        .where(eq(items.id, file.itemId))
        .limit(1)
      if (item?.designId) {
        const branchInfo = await ItemService.getItemBranchInfo(file.itemId)
        const targetBranchId = file.branchId ?? branchInfo?.branchId ?? null
        if (targetBranchId) {
          await CommitService.create(
            {
              branchId: targetBranchId,
              message: `File applicability changed on ${item.itemNumber || 'item'}: ${file.originalFileName}`,
              itemChanges: [
                {
                  itemId: file.itemId,
                  changeType: 'modified',
                  fieldChanges: [
                    {
                      fieldName: 'file_applicability',
                      fieldPath: `files.${fileId}.applicability`,
                      oldValue: file.applicability,
                      newValue: normalized,
                      fieldCategory: 'attribute',
                    },
                  ],
                },
              ],
            },
            userId,
          )
        }
      }
    } catch (error) {
      vaultLogger.warn(
        { err: error, fileId },
        'Failed to create commit for file applicability change',
      )
    }

    return updated as FileRecord
  }

  /**
   * List all files for an item
   */
  static async listItemFiles(
    itemId: string,
    includeDeleted: boolean = false,
    /**
     * Read on the caller's transaction rather than the pool. The superseded
     * watermark extension needs it: a consumer run *is* a transaction, and a
     * read outside it answers from a different snapshot than the cursor the
     * run is about to advance.
     */
    tx?: TransactionClient,
  ): Promise<Array<FileRecord>> {
    const files = await (tx ?? db)
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          ...listedFileConditions({}, includeDeleted),
        ),
      )
      .orderBy(desc(vaultFiles.uploadedAt))

    return files as Array<FileRecord>
  }

  /**
   * List files for an item filtered by version context (branch)
   * - Files with branchId = null are visible everywhere (legacy files)
   * - Files with branchId = mainBranchId are visible on main and all branches
   * - Files with branchId = branchId are visible on that specific branch
   * - With neither branch given, every file is listed
   */
  static async listItemFilesAtContext(
    itemId: string,
    context: FileVisibilityContext & {
      commitId?: string
      selections?: Record<string, string>
    },
    includeDeleted: boolean = false,
  ): Promise<Array<FileRecord>> {
    const placed = await this.getFileReadPlacement(itemId, context)
    if (!placed) return []
    const { placement, visibility, commit } = placed
    const scope = and(
      eq(vaultFiles.itemId, itemId),
      commit
        ? sql`${vaultFiles.uploadedAt} <= (SELECT created_at FROM commits WHERE id = ${commit.id})`
        : undefined,
    )
    if (placement) {
      const sourceBranch = vaultFileTransferPlacements.sourceBranchId
      const historical = await db
        .select({ file: vaultFiles, branchId: sourceBranch })
        .from(vaultFiles)
        .innerJoin(
          vaultFileTransferPlacements,
          eq(vaultFileTransferPlacements.fileId, vaultFiles.id),
        )
        .where(
          and(
            scope,
            ...listedFileConditions({}, includeDeleted),
            eq(vaultFileTransferPlacements.sourceExitCommitId, placement.id),
            or(
              isNull(sourceBranch),
              eq(sourceBranch, placement.branchId),
              visibility.branchId
                ? eq(sourceBranch, visibility.branchId)
                : undefined,
            ),
          ),
        )
        .orderBy(
          desc(vaultFiles.uploadedAt),
          desc(vaultFiles.fileVersion),
          asc(vaultFiles.id),
        )
      const latest = new Map<string, number>()
      for (const { file } of historical) {
        latest.set(
          file.fileName,
          Math.max(file.fileVersion, latest.get(file.fileName) ?? 0),
        )
      }
      const records = historical.map(({ file, branchId }) => ({
        ...file,
        branchId,
        isLatestVersion: file.fileVersion === latest.get(file.fileName),
      })) as Array<FileRecord>
      return records.filter(
        (file) =>
          !context.selections ||
          applicabilityMatches(file.applicability, context.selections),
      )
    }

    const files = await db
      .select()
      .from(vaultFiles)
      .where(and(scope, ...listedFileConditions(visibility, includeDeleted)))
      .orderBy(desc(vaultFiles.uploadedAt))

    const records = files as Array<FileRecord>
    return context.selections
      ? records.filter((file) =>
          applicabilityMatches(file.applicability, context.selections!),
        )
      : records
  }

  private static async getFileReadPlacement(
    itemId: string,
    context: FileVisibilityContext & { commitId?: string },
  ) {
    if (!context.commitId && !context.branchId && !context.mainBranchId) {
      return { visibility: context }
    }
    const [item] = await db
      .select({ masterId: items.masterId, designId: items.designId })
      .from(items)
      .where(eq(items.id, itemId))
    if (!item) return null
    const commit = context.commitId
      ? await CommitService.getById(context.commitId)
      : null
    if (context.commitId && !commit) return null
    if (
      commit &&
      (await VersionResolver.getItemAtCommit(item.masterId, commit.id))?.id !==
        itemId
    ) {
      return null
    }
    const branchId =
      commit?.branchId ?? context.branchId ?? context.mainBranchId
    const branch = branchId ? await BranchService.getById(branchId) : null
    if (!branch) return null
    const designId = commit?.designId ?? branch.designId

    if (commit || designId !== item.designId) {
      const [placement] = await db
        .select({
          id: commits.id,
          branchId: commits.branchId,
          createdAt: commits.createdAt,
        })
        .from(itemVersions)
        .innerJoin(items, eq(items.id, itemVersions.itemId))
        .innerJoin(commits, eq(commits.id, itemVersions.commitId))
        .innerJoin(
          itemFieldChanges,
          and(
            eq(itemFieldChanges.itemVersionId, itemVersions.id),
            eq(itemFieldChanges.fieldName, 'filePlacementSnapshot'),
          ),
        )
        .where(
          and(
            eq(items.masterId, item.masterId),
            eq(itemVersions.changeType, 'deleted'),
            eq(commits.designId, designId),
            commit
              ? sql`${commits.createdAt} >= (SELECT created_at FROM commits WHERE id = ${commit.id})`
              : sql`${commits.createdAt} >= (SELECT created_at FROM branches WHERE id = ${branch.id})`,
            commit
              ? sql`${commits.id} NOT IN (WITH RECURSIVE ${commitAncestorSetCte(commit.id)}
                SELECT id FROM commit_ancestors)`
              : undefined,
          ),
        )
        .orderBy(
          commit ? asc(commits.createdAt) : desc(commits.createdAt),
          asc(commits.id),
        )
        .limit(1)
      if (placement) return { placement, commit, visibility: { branchId } }
      if (commit && designId !== item.designId) return null
    }
    const main =
      designId === item.designId
        ? await BranchService.getMainBranch(designId)
        : null
    return {
      commit,
      visibility: { branchId, mainBranchId: main?.id ?? context.mainBranchId },
    }
  }

  /** Record every original File Version placement before changing its live branch. */
  static async transferFilePlacements(
    tx: TransactionClient,
    files: ReadonlyArray<{ id: string; branchId: string | null }>,
    context: {
      sourceMainBranchId: string
      destinationMainBranchId: string
      sourceExitCommitId: string
    },
  ): Promise<void> {
    const { sourceMainBranchId, destinationMainBranchId, sourceExitCommitId } =
      context
    const scoped = files.filter((file) => file.branchId !== null)
    if (scoped.some((file) => file.branchId !== sourceMainBranchId)) {
      throw new ConflictError(
        'A File Version has an unsupported working-branch placement',
      )
    }
    await tx.insert(vaultFileTransferPlacements).values(
      files.map((file) => ({
        fileId: file.id,
        sourceBranchId: file.branchId,
        sourceExitCommitId,
      })),
    )
    if (scoped.length === 0) return
    const moved = await tx
      .update(vaultFiles)
      .set({ branchId: destinationMainBranchId })
      .where(
        and(
          eq(vaultFiles.branchId, sourceMainBranchId),
          inArray(
            vaultFiles.id,
            scoped.map((file) => file.id),
          ),
        ),
      )
      .returning({ id: vaultFiles.id })
    if (moved.length !== scoped.length) {
      throw new ConflictError('A File Version changed branch during transfer')
    }
  }

  /**
   * Count each listed item's files, for a whole page of items at once.
   *
   * Each item's files are the ones `listItemFilesAtContext` would list in the
   * context its detail page reads it in, each counted once at its latest
   * version (a check-in keeps the file's branch, so the latest version is on
   * the same branch as the rest of its chain): against its own design's main
   * branch, plus `context.branchId` when the page was read on a branch. That
   * is what keeps a file uploaded on an open change-order branch out of the
   * item's summary on main. Item ids alone cannot: an unreleased item checked
   * out to a branch is still main's row there until its first save, so an
   * upload on the branch lands on the very row main lists.
   *
   * An item with no design is read with no context, as its listing is.
   *
   * One query for the designs' main branches and one for the files, per
   * `FILE_SUMMARY_CHUNK` items — never one per item. Every item given has an
   * entry in the result, zeroed when it has no files.
   */
  static async summarizeItemFiles(
    rows: ReadonlyArray<{ id?: string; designId?: string | null }>,
    context: { branchId?: string } = {},
  ): Promise<Record<string, ItemFileSummary>> {
    const summaries = new Map<string, ReturnType<typeof emptyFileSummary>>()
    const designOf = new Map<string, string | null>()
    for (const row of rows) {
      if (!row.id) continue
      summaries.set(row.id, emptyFileSummary())
      designOf.set(row.id, row.designId ?? null)
    }

    const itemIds = [...summaries.keys()]
    for (let i = 0; i < itemIds.length; i += FILE_SUMMARY_CHUNK) {
      const chunk = itemIds.slice(i, i + FILE_SUMMARY_CHUNK)

      const designIds = [
        ...new Set(
          chunk
            .map((id) => designOf.get(id))
            .filter((id): id is string => Boolean(id)),
        ),
      ]
      const mainBranchOf = new Map(
        designIds.length === 0
          ? []
          : (
              await db
                .select({
                  designId: designs.id,
                  mainBranchId: designs.defaultBranchId,
                })
                .from(designs)
                .where(inArray(designs.id, designIds))
            ).map((d) => [d.designId, d.mainBranchId ?? undefined]),
      )

      // Items that share a main branch share a visibility rule, so a page of
      // one design is one group and a cross-design page one per design.
      const groups = new Map<string | undefined, Array<string>>()
      for (const id of chunk) {
        const designId = designOf.get(id)
        const mainBranchId = designId ? mainBranchOf.get(designId) : undefined
        const group = groups.get(mainBranchId)
        if (group) group.push(id)
        else groups.set(mainBranchId, [id])
      }

      const files = await db
        .select({
          itemId: vaultFiles.itemId,
          fileCategory: vaultFiles.fileCategory,
          originalFileName: vaultFiles.originalFileName,
        })
        .from(vaultFiles)
        .where(
          or(
            ...[...groups].map(([mainBranchId, ids]) =>
              and(
                inArray(vaultFiles.itemId, ids),
                eq(vaultFiles.isLatestVersion, true),
                ...listedFileConditions(
                  { branchId: context.branchId, mainBranchId },
                  false,
                ),
              ),
            ),
          ),
        )

      for (const file of files) {
        const summary = summaries.get(file.itemId)
        if (!summary) continue
        summary.total += 1
        if (isFileCategory(file.fileCategory)) {
          summary.byCategory[file.fileCategory] += 1
        }
        // The vault's own notion of an extension — the one the upload
        // allowlist and category detection read — without its dot.
        const extension = getFileExtension(file.originalFileName).slice(1)
        if (extension) {
          summary.byExtension.set(
            extension,
            (summary.byExtension.get(extension) ?? 0) + 1,
          )
        }
      }
    }

    return Object.fromEntries(
      [...summaries].map(([itemId, summary]) => [
        itemId,
        {
          total: summary.total,
          byCategory: summary.byCategory,
          byExtension: Object.fromEntries(
            [...summary.byExtension].sort(([a], [b]) => a.localeCompare(b)),
          ),
        },
      ]),
    )
  }

  /**
   * The CAD model files each of several items shows on its own design's main
   * branch, newest first, each file once at its latest version.
   *
   * The batch form of what the part page reads one item at a time: the same
   * visibility rule (`listedFileConditions`), against each item's own main
   * branch, for the `cad_model` category the 3D viewer lists. Grouped by main
   * branch the way `summarizeItemFiles` is, so a hundred parts of one design
   * are two queries, not a hundred. Every item given has an entry, empty when
   * it has no such file.
   */
  static async listCadModelFilesOnMain(
    rows: ReadonlyArray<{ id: string; designId?: string | null }>,
  ): Promise<Map<string, Array<FileRecord>>> {
    const byItem = new Map<string, Array<FileRecord>>()
    for (const row of rows) byItem.set(row.id, [])
    if (byItem.size === 0) return byItem

    const designIds = [
      ...new Set(
        rows.map((row) => row.designId).filter((id): id is string => !!id),
      ),
    ]
    const mainBranchOf = new Map(
      designIds.length === 0
        ? []
        : (
            await db
              .select({
                designId: designs.id,
                mainBranchId: designs.defaultBranchId,
              })
              .from(designs)
              .where(inArray(designs.id, designIds))
          ).map((d) => [d.designId, d.mainBranchId ?? undefined]),
    )

    const groups = new Map<string | undefined, Array<string>>()
    for (const row of rows) {
      const mainBranchId = row.designId
        ? mainBranchOf.get(row.designId)
        : undefined
      const group = groups.get(mainBranchId)
      if (group) group.push(row.id)
      else groups.set(mainBranchId, [row.id])
    }

    const files = await db
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.fileCategory, 'cad_model'),
          eq(vaultFiles.isLatestVersion, true),
          or(
            ...[...groups].map(([mainBranchId, ids]) =>
              and(
                inArray(vaultFiles.itemId, ids),
                ...listedFileConditions({ mainBranchId }, false),
              ),
            ),
          ),
        ),
      )
      .orderBy(desc(vaultFiles.uploadedAt))

    for (const file of files as Array<FileRecord>) {
      byItem.get(file.itemId)?.push(file)
    }
    return byItem
  }

  /**
   * Promote files from a branch to main (set branchId to null)
   * Called when an ECO is released/merged to make branch files visible everywhere
   */
  static async promoteFilesToMain(
    branchId: string,
    tx?: TransactionClient,
  ): Promise<number> {
    const result = await (tx ?? db)
      .update(vaultFiles)
      .set({
        branchId: null,
        isCheckedOut: false,
        checkedOutBy: null,
        checkedOutAt: null,
        checkoutGeneration: null,
        checkoutExpiresAt: null,
      })
      .where(eq(vaultFiles.branchId, branchId))
      .returning({ id: vaultFiles.id })

    return result.length
  }

  /**
   * Carry an item version's files onto another version of that item.
   *
   * A file row belongs to one item *version*, so every place that mints a new
   * version - a working copy on an ECO branch, the released revision at merge -
   * starts with no files unless they are brought across. Left alone, a part's
   * CAD and attachments vanish the moment the new row becomes the one listings
   * resolve to.
   *
   * The rows are copied, not moved: the version being superseded keeps owning
   * its own attachments, which is what lets the SUPERSEDED watermark stamp the
   * old revision's PDFs without touching the new one. Copies reference the same
   * `storagePath` rather than duplicating bytes - safe because a rewrite
   * (`replaceContent`) always writes a fresh path and never mutates a blob in
   * place, so the two versions can never scribble on each other.
   *
   * Only the latest non-deleted version of each file comes across. Superseded
   * file versions stay with the row they happened on; the new item version
   * starts from the file as it stands, not its editing history.
   */
  static async copyFilesToItem(args: {
    sourceItemId: string
    targetItemId: string
    /** Where the copies are visible; null means everywhere (i.e. released). */
    branchId?: string | null
    tx?: TransactionClient
  }): Promise<number> {
    const { sourceItemId, targetItemId, branchId = null, tx } = args

    // Promotion in place - the files already hang off the target.
    if (sourceItemId === targetItemId) return 0
    if (!tx)
      return db.transaction((client) =>
        this.copyFilesToItem({ ...args, tx: client }),
      )

    const client = tx

    const sourceFiles = await client
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, sourceItemId),
          eq(vaultFiles.isLatestVersion, true),
          isNull(vaultFiles.deletedAt),
        ),
      )

    const sourceBindings = await client
      .select()
      .from(cadPartEmbodiments)
      .where(eq(cadPartEmbodiments.partId, sourceItemId))
    if (sourceBindings.length)
      await client
        .insert(cadPartEmbodiments)
        .values(
          sourceBindings.map((link) => ({ ...link, partId: targetItemId })),
        )
        .onConflictDoNothing()
    if (sourceFiles.length === 0) return 0

    // Ids are minted up front so a CAD file's generated thumbnail can be
    // re-pointed at the copied thumbnail rather than the old version's.
    const newIds = new Map<string, string>()
    for (const file of sourceFiles) {
      newIds.set(file.id, crypto.randomUUID())
    }

    await client.insert(vaultFiles).values(
      sourceFiles.map((file) => ({
        id: newIds.get(file.id)!,
        documentRootId: file.documentRootId ?? file.id,
        itemId: targetItemId,
        branchId,
        fileName: file.fileName,
        originalFileName: file.originalFileName,
        fileSize: file.fileSize,
        mimeType: file.mimeType,
        fileHash: file.fileHash,
        storageType: file.storageType,
        storagePath: file.storagePath,
        fileVersion: file.fileVersion,
        isLatestVersion: true,
        // A held edit lock belongs to the version it was taken on.
        isCheckedOut: false,
        // Provenance is the upload, not this copy: the file was not re-uploaded
        // by whoever released the change, and listings order on uploadedAt.
        uploadedBy: file.uploadedBy,
        uploadedAt: file.uploadedAt,
        metadata: file.metadata,
        applicability: file.applicability,
        fileCategory: file.fileCategory,
        categorySource: file.categorySource,
        isPrimaryModel: file.isPrimaryModel,
        isItemThumbnail: file.isItemThumbnail,
        cadMetadata: file.cadMetadata,
        thumbnailFileId: file.thumbnailFileId
          ? (newIds.get(file.thumbnailFileId) ?? null)
          : null,
      })),
    )

    return sourceFiles.length
  }

  /**
   * Delete a file (soft delete)
   */
  static async deleteFile(
    fileId: string,
    userId: string,
    options: { skipCommit?: boolean } = {},
  ): Promise<void> {
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (file.deletedAt) {
      throw new ValidationError('File is already deleted')
    }

    // Check if file is checked out
    if (file.isCheckedOut) {
      throw new ResourceLockedError('File', 'Cannot delete a checked-out file')
    }

    // Get item for tracking
    const item = await db
      .select()
      .from(items)
      .where(eq(items.id, file.itemId))
      .limit(1)
      .then((r) => r.at(0))

    // Soft delete, with its fact in the same transaction.
    await db.transaction(async (tx) => {
      await this.guardDocumentEdit(tx, fileId, true)
      const deleted = (
        await tx
          .update(vaultFiles)
          .set({
            deletedAt: new Date(),
            deletedBy: userId,
          })
          .where(
            and(
              eq(vaultFiles.id, fileId),
              eq(vaultFiles.itemId, file.itemId),
              file.branchId === null
                ? isNull(vaultFiles.branchId)
                : eq(vaultFiles.branchId, file.branchId),
              eq(vaultFiles.isCheckedOut, false),
              checkoutFence(vaultFiles.checkoutGeneration),
              isNull(vaultFiles.deletedAt),
            ),
          )
          .returning()
      ).at(0)
      if (!deleted) {
        throw new ConflictError(
          'The file changed or was checked out before deletion',
        )
      }
      await recordFileEvent(tx, FILE_DELETED, userId, null, deleted)
    })

    // Log delete action
    await this.logAction({
      fileId,
      action: 'delete',
      performedBy: userId,
      details: {
        originalFileName: file.originalFileName,
      },
    })

    // Track file removal in commit history
    if (item?.designId && !options.skipCommit) {
      try {
        // Determine which branch to commit to
        const branchInfo = await ItemService.getItemBranchInfo(file.itemId)
        let targetBranchId: string | null = file.branchId

        if (!targetBranchId) {
          if (branchInfo) {
            targetBranchId = branchInfo.branchId
          } else {
            const mainBranch = await BranchService.getMainBranch(item.designId)
            targetBranchId = mainBranch?.id || null
          }
        }

        if (targetBranchId) {
          await CommitService.create(
            {
              branchId: targetBranchId,
              message: `File removed from ${item.itemNumber || 'item'}: ${file.originalFileName}`,
              itemChanges: [
                {
                  itemId: file.itemId,
                  changeType: 'modified',
                  fieldChanges: [
                    {
                      fieldName: 'file_removed',
                      fieldPath: 'files',
                      oldValue: {
                        fileId,
                        fileName: file.originalFileName,
                        fileSize: file.fileSize,
                        mimeType: file.mimeType,
                      },
                      newValue: null,
                      fieldCategory: 'attribute',
                    },
                  ],
                },
              ],
            },
            userId,
          )
        }
      } catch (error) {
        vaultLogger.warn(
          { err: error },
          'Failed to create commit for file deletion',
        )
      }
    }
  }

  /** Record a CAD tombstone and its audit history in the caller's transaction. */
  static async deleteCadFile(
    tx: TransactionClient,
    expected: {
      fileId: string
      itemId: string
      branchId: string
      fileVersion: number
    },
    userId: string,
  ) {
    await this.guardDocumentEdit(tx, expected.fileId, true)
    const [deleted] = await tx
      .update(vaultFiles)
      .set({ deletedAt: new Date(), deletedBy: userId })
      .where(
        and(
          eq(vaultFiles.id, expected.fileId),
          eq(vaultFiles.itemId, expected.itemId),
          eq(vaultFiles.branchId, expected.branchId),
          eq(vaultFiles.fileVersion, expected.fileVersion),
          eq(vaultFiles.isLatestVersion, true),
          eq(vaultFiles.isCheckedOut, false),
          isNull(vaultFiles.deletedAt),
        ),
      )
      .returning()
    if (!deleted) {
      throw new ConflictError(
        'The CAD tombstone no longer matches an unlocked current File Version',
        {
          fileId: expected.fileId,
        },
      )
    }
    await recordFileEvent(tx, FILE_DELETED, userId, null, deleted)
    await tx.insert(vaultFileHistory).values({
      fileId: deleted.id,
      action: 'delete',
      performedBy: userId,
      details: { originalFileName: deleted.originalFileName },
    })
    return deleted
  }

  /**
   * Restore a deleted file
   */
  static async restoreFile(fileId: string, userId: string): Promise<void> {
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (!file.deletedAt) {
      throw new ValidationError('File is not deleted')
    }

    // The restore and its fact commit together, conditional on the row still
    // being deleted, so two restores racing record one restoration.
    const restored = await db.transaction(async (tx) => {
      const row = (
        await tx
          .update(vaultFiles)
          .set({
            deletedAt: null,
            deletedBy: null,
          })
          .where(
            and(eq(vaultFiles.id, fileId), isNotNull(vaultFiles.deletedAt)),
          )
          .returning()
      ).at(0)
      if (!row) return false
      await recordFileEvent(tx, FILE_RESTORED, userId, null, row)
      return true
    })
    if (!restored) {
      throw new ValidationError('File is not deleted')
    }

    // Log restore action
    await this.logAction({
      fileId,
      action: 'restore',
      performedBy: userId,
      details: {
        originalFileName: file.originalFileName,
      },
    })
  }

  /**
   * Name the holder of a file's edit lock, and refuse.
   *
   * Every way of losing the lock ends here, so what a loser is told does not
   * depend on which way they lost. The holder is named as a person rather
   * than as the raw user id the message used to carry: `getFileLockStatus`
   * already discloses that person's name and email to anyone who can see the
   * file, so this reveals nothing new and reads like an answer.
   */
  private static async refuseLockedByAnother(
    fileId: string,
    holderId: string | null,
  ): Promise<never> {
    const holder = holderId
      ? await db
          .select({ name: users.name, email: users.email })
          .from(users)
          .where(eq(users.id, holderId))
          .limit(1)
      : []

    throw new ResourceLockedError(
      'File',
      `already checked out by ${holder.at(0)?.name || holder.at(0)?.email || 'another user'}`,
      { operation: 'FileService.checkOutFile', fileId },
    )
  }

  private static checkoutDeadline() {
    return sql<Date>`clock_timestamp() + ${MAX_FILE_CHECKOUT_HOURS} * interval '1 hour'`
  }

  private static effectiveCheckoutDeadline() {
    return sql<Date>`coalesce(${vaultFiles.checkoutExpiresAt}, ${vaultFiles.checkedOutAt} + ${MAX_FILE_CHECKOUT_HOURS} * interval '1 hour')`
  }

  static async checkOutFile(
    fileId: string,
    userId: string,
    guard?: (tx: TransactionClient) => Promise<void>,
    onAcquired?: (tx: TransactionClient, generation: string) => Promise<void>,
    scope?: Pick<FileRecord, 'itemId' | 'branchId'>,
  ) {
    const result = await db.transaction(async (tx) => {
      await guard?.(tx)
      const [file] = await tx
        .select()
        .from(vaultFiles)
        .where(eq(vaultFiles.id, fileId))
        .for('update')
      if (!file) throw new NotFoundError('File', fileId)
      if (
        scope &&
        (file.itemId !== scope.itemId || file.branchId !== scope.branchId)
      ) {
        throw new ConflictError('File changed item or branch before checkout')
      }
      if (file.deletedAt || !file.isLatestVersion) {
        throw new ValidationError(
          'Cannot check out a deleted or superseded file',
        )
      }
      const [claimed] = await tx
        .update(vaultFiles)
        .set({
          isCheckedOut: true,
          checkedOutBy: userId,
          checkedOutAt: sql`clock_timestamp()`,
          checkoutGeneration: nextCheckoutGeneration,
          checkoutExpiresAt: this.checkoutDeadline(),
        })
        .where(
          and(
            eq(vaultFiles.id, fileId),
            checkoutFence(
              vaultFiles.checkoutGeneration,
              file.checkoutGeneration,
            ),
            or(
              eq(vaultFiles.isCheckedOut, false),
              sql`${this.effectiveCheckoutDeadline()} <= clock_timestamp()`,
            ),
          ),
        )
        .returning()
      if (!claimed) {
        if (!guard && file.checkedOutBy === userId && file.checkoutGeneration) {
          return { file, claimed: file }
        }
        return { file }
      }
      if (onAcquired && claimed.checkoutGeneration) {
        await onAcquired(tx, claimed.checkoutGeneration)
      }
      if (file.isCheckedOut) {
        await tx.insert(vaultFileHistory).values({
          fileId,
          action: 'auto-expired',
          performedBy: userId,
          details: { reason: 'auto-expired' },
        })
      }
      await tx.insert(vaultFileHistory).values({
        fileId,
        action: 'checkout',
        performedBy: userId,
        details: { originalFileName: file.originalFileName },
      })
      return { file, claimed }
    })
    if (result.claimed) return result.claimed
    return this.refuseLockedByAnother(fileId, result.file.checkedOutBy)
  }

  static async renewCheckout(
    fileId: string,
    userId: string,
    generation: string,
  ) {
    const [renewed] = await db
      .update(vaultFiles)
      .set({ checkoutExpiresAt: this.checkoutDeadline() })
      .where(
        and(
          eq(vaultFiles.id, fileId),
          eq(vaultFiles.checkedOutBy, userId),
          eq(vaultFiles.isCheckedOut, true),
          eq(vaultFiles.isLatestVersion, true),
          isNull(vaultFiles.deletedAt),
          checkoutFence(vaultFiles.checkoutGeneration, generation),
          sql`${this.effectiveCheckoutDeadline()} > clock_timestamp()`,
        ),
      )
      .returning({ checkoutExpiresAt: vaultFiles.checkoutExpiresAt })
    if (!renewed)
      throw new ConflictError('File checkout generation changed or expired')
    return renewed
  }
  /**
   * Retire the current head of a file's version chain, inside the caller's
   * transaction, and say whether this caller is the one who retired it.
   *
   * The same compare-and-set `checkOutFile` uses for the edit lock, applied to
   * the version chain: `is_latest_version = true` rides the UPDATE's own WHERE
   * and the write is read back with `.returning()`, so the row's state at write
   * time decides who supersedes it. An empty result is an ordinary outcome —
   * somebody else's new version already took the head — which is why this
   * answers `false` rather than throwing. Callers pass whichever of their own
   * read-time preconditions must still hold at write time as `guards`; a
   * precondition checked only by an earlier SELECT is not a precondition.
   *
   * The lock columns are cleared alongside the flags because a superseded row
   * is nobody's to edit. `checkInFile` used to leave `is_checked_out = true`
   * and its holder on the row it demoted — only the no-new-data branch cleared
   * them — so every version created by a check-in left behind a frozen row
   * still advertising a checkout that could never be checked in. That leaked
   * into `getFileLockStatus`, into the admin unlock list, and into
   * `cleanupExpiredCheckouts`, which dutifully "expired" locks on history.
   */
  private static async demoteLatestVersion(
    tx: TransactionClient,
    fileId: string,
    ...guards: Array<SQL>
  ): Promise<boolean> {
    await this.guardDocumentEdit(tx, fileId)
    const demoted = await tx
      .update(vaultFiles)
      .set({
        isLatestVersion: false,
        // The thumbnail designation moves to the new version, so it must not
        // linger here and give the item two candidates.
        isItemThumbnail: false,
        isCheckedOut: false,
        checkedOutBy: null,
        checkedOutAt: null,
        checkoutGeneration: null,
        checkoutExpiresAt: null,
      })
      .where(
        and(
          eq(vaultFiles.id, fileId),
          eq(vaultFiles.isLatestVersion, true),
          ...guards,
        ),
      )
      .returning({ id: vaultFiles.id })

    return demoted.at(0) !== undefined
  }

  /**
   * Drop a blob written for a row that was never inserted.
   *
   * Every path that writes to the vault stores the bytes *before* the row that
   * names them, because the reverse order is worse: a demote that commits and
   * a store that then fails leaves the file with no latest version at all,
   * which is unrecoverable without hand-editing the table. Storing first makes
   * the failure mode an unreferenced blob instead, and nothing reaches a blob
   * except through the row that names it — so an orphan is invisible, not
   * corrupting. This is best effort for that reason: it tidies up when it can,
   * and a failure here is logged rather than raised over the error the caller
   * is already reporting.
   */
  private static async discardOrphanedBlob(storagePath: string): Promise<void> {
    try {
      const storage = await this.getStorage()
      await storage.delete(storagePath)
    } catch (error) {
      vaultLogger.warn(
        { err: error, storagePath },
        'Failed to discard an orphaned vault blob',
      )
    }
  }

  /**
   * Check in a file (unlock and optionally upload new version)
   */
  static async checkInFile(
    fileId: string,
    userId: string,
    newFileData?: Buffer,
    metadata?: FileUploadMetadata,
    options: {
      newFileId?: string
      generation?: string
      guard?: (tx: TransactionClient) => Promise<void>
    } = {},
  ): Promise<FileRecord | null> {
    // The new-version id is stable within a CAD check-in session. If a prior
    // attempt committed the version but lost its response, return that row.
    if (options.newFileId) {
      const applied = await this.getFileMetadata(options.newFileId)
      if (applied) {
        const submittedHash = newFileData ? generateFileHash(newFileData) : null
        if (
          applied.isLatestVersion &&
          !applied.deletedAt &&
          submittedHash !== null &&
          applied.fileHash === submittedHash
        ) {
          return applied
        }
        throw new ConflictError(
          'The idempotent check-in id is already associated with different file content',
          { operation: 'FileService.checkInFile', fileId: options.newFileId },
        )
      }
    }

    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (
      await db.transaction((tx) =>
        releasedCheckout(
          tx,
          fileId,
          userId,
          'file-checkin',
          options.generation,
        ),
      )
    )
      return null
    if (!file.isCheckedOut) {
      if (options.generation)
        throw new ConflictError('File checkout generation is no longer held')
      throw new ValidationError('File is not checked out')
    }

    if (file.checkedOutBy !== userId) {
      throw new PermissionDeniedError('file', 'check in')
    }

    assertCheckoutGeneration(
      file.checkoutGeneration ?? null,
      options.generation,
    )
    let newVersion: FileRecord | null = null
    // A check-in is a content version only when the bytes actually differ.
    // Compute the digest once, on the server; a byte-identical save releases
    // the lock without manufacturing another immutable File Version.
    const submittedHash =
      newFileData && metadata ? generateFileHash(newFileData) : null

    if (newFileData && metadata && submittedHash !== file.fileHash) {
      // Fail before staging bytes. The demotion transaction repeats the guard
      // under the same document lock to cover a concurrent new binding.
      await db.transaction((tx) => this.guardDocumentEdit(tx, fileId))
      if (!validateFileSize(newFileData.length)) {
        throw new FileTooLargeError(100 * 1024 * 1024, newFileData.length)
      }

      if (!isFileTypeAllowed(metadata.originalFileName, metadata.mimeType)) {
        const ext = getFileExtension(metadata.originalFileName)
        throw new FileTypeNotAllowedError(
          ext || metadata.mimeType,
          getAllowedExtensions(),
        )
      }

      // Get item info
      const result = await db
        .select()
        .from(items)
        .where(eq(items.id, file.itemId))
        .limit(1)

      const item = result.at(0)

      if (!item) {
        throw new NotFoundError('Item', file.itemId)
      }

      // The same naming rule as an upload, with the chain being extended
      // excluded from the clash check: a new version of `10298.sldprt` stays
      // `10298.sldprt` whatever the local copy was called, while anything the
      // rule does not rename (a PDF, a STEP, any file under the default
      // `preserve` mode) takes the name it was checked in with.
      const stored: FileUploadMetadata = {
        ...metadata,
        ...(await this.resolveStoredFileName({
          item,
          submittedFileName: metadata.originalFileName,
          branchId: file.branchId,
          replacingFileId: file.id,
        })),
      }

      // Create new version
      const newVersionNumber = file.fileVersion + 1
      const newFileId = options.newFileId ?? crypto.randomUUID()
      const fileHash = submittedHash!
      const sanitized = sanitizeFilename(stored.originalFileName)
      const storagePath = generateStoragePath(
        item.masterId,
        item.revision,
        options.guard ? crypto.randomUUID() : newFileId,
        newVersionNumber,
        sanitized,
      )

      // Store new version first: the bytes are the side effect that cannot be
      // rolled back, so they go outside the transaction, and the path is keyed
      // on a fresh id that nothing else can collide with.
      const storage = await this.getStorage()
      await storage.store(storagePath, newFileData)

      const extractedMetadata = await extractFileMetadata(
        stored.originalFileName,
        stored.mimeType,
        newFileData,
      )

      // Demote and insert as one unit. Two check-ins of the same file — a
      // double-submitted upload is enough — each demoted the old row and each
      // inserted a row claiming to be version N+1 and latest. Two heads of one
      // chain is a state no reader models: `listItemFiles` shows the file
      // twice, `listFileVersions` reports a duplicated version number, and
      // which bytes an item's "current" drawing means depends on row order.
      const newRecord = await db
        .transaction(async (tx) => {
          await options.guard?.(tx)
          // The ownership precondition read above rides into the WHERE with the
          // chain-head predicate: the lock must still be ours at write time, not
          // merely have been ours when we looked.
          const won = await FileService.demoteLatestVersion(
            tx,
            fileId,
            sql`${eq(vaultFiles.checkedOutBy, userId)} AND ${checkoutFence(vaultFiles.checkoutGeneration, options.generation)} AND ${this.effectiveCheckoutDeadline()} > clock_timestamp()`,
          )
          if (!won) return null
          await recordCheckoutRelease(
            tx,
            fileId,
            userId,
            'file-version',
            options.generation ?? null,
          )

          // Insert new version record (preserve branchId from original file)
          return recordFileEvent(
            tx,
            FILE_CHECKED_IN,
            userId,
            fileId,
            takeFirst(
              await tx
                .insert(vaultFiles)
                .values({
                  id: newFileId,
                  documentRootId: file.documentRootId ?? file.id,
                  itemId: file.itemId,
                  branchId: file.branchId,
                  fileName: sanitized,
                  originalFileName: stored.originalFileName,
                  fileSize: newFileData.length,
                  mimeType: stored.mimeType,
                  fileHash,
                  storageType: (process.env.VAULT_TYPE as string) || 'local',
                  storagePath,
                  fileVersion: newVersionNumber,
                  isLatestVersion: true,
                  isCheckedOut: false,
                  uploadedBy: userId,
                  metadata: { ...extractedMetadata, ...stored },
                  applicability: file.applicability,
                  // The category rides the version chain. A manual category is a
                  // person's answer about the file's role, which a new revision of
                  // the same file does not change; an auto category is re-detected,
                  // since the replacement may be a different kind of file entirely.
                  fileCategory:
                    file.categorySource === 'manual'
                      ? file.fileCategory
                      : detectFileCategory(
                          stored.originalFileName,
                          stored.mimeType,
                        ),
                  categorySource: file.categorySource,
                  // Carry the thumbnail designation onto the new version, but only if
                  // the replacement is still a usable image
                  isItemThumbnail:
                    file.isItemThumbnail &&
                    isThumbnailableImage(
                      stored.originalFileName,
                      stored.mimeType,
                    ),
                })
                .returning(),
            ),
          )
        })
        .catch(async (error: unknown) => {
          if (options.guard || error instanceof BoundCadDocumentError)
            await this.discardOrphanedBlob(storagePath)
          throw error
        })

      if (!newRecord) {
        await FileService.discardOrphanedBlob(storagePath)
        throw new ConflictError(
          `File '${file.originalFileName}' was superseded or unlocked while this check-in was being written; check the file's current version before checking in again`,
          { operation: 'FileService.checkInFile', fileId },
        )
      }

      newVersion = newRecord as FileRecord
    } else {
      // No new version is needed when the submitted bytes match the current
      // head (or when the caller checks in without uploading). Release only
      // the lock we still own; a concurrent supersede/unlock must not be
      // overwritten by this stale request.
      await db.transaction(async (tx) => {
        await options.guard?.(tx)
        const [released] = await tx
          .update(vaultFiles)
          .set({
            isCheckedOut: false,
            checkedOutBy: null,
            checkedOutAt: null,
            checkoutGeneration: null,
            checkoutExpiresAt: null,
          })
          .where(
            and(
              eq(vaultFiles.id, fileId),
              eq(vaultFiles.isLatestVersion, true),
              eq(vaultFiles.isCheckedOut, true),
              eq(vaultFiles.checkedOutBy, userId),
              checkoutFence(vaultFiles.checkoutGeneration, options.generation),
              sql`${this.effectiveCheckoutDeadline()} > clock_timestamp()`,
            ),
          )
          .returning({ id: vaultFiles.id })
        if (!released) {
          if (
            await releasedCheckout(
              tx,
              fileId,
              userId,
              'file-checkin',
              options.generation,
            )
          )
            return
          throw new ConflictError('File checkout generation changed or expired')
        }
        await recordCheckoutRelease(
          tx,
          fileId,
          userId,
          'file-checkin',
          options.generation ?? null,
        )
        await tx.insert(vaultFileHistory).values({
          fileId,
          action: 'checkin',
          performedBy: userId,
          details: {
            originalFileName: file.originalFileName,
            newVersion: null,
          },
        })
      })
      return null
    }

    await this.logAction({
      fileId,
      action: 'checkin',
      performedBy: userId,
      details: {
        originalFileName: file.originalFileName,
        newVersion: newVersion.fileVersion,
      },
    })
    return newVersion
  }

  /**
   * Replace a file's content with system-generated bytes, as a new version.
   *
   * This is the path for machine-authored rewrites — stamping a watermark,
   * embedding a signature — which have no human holding a checkout to check
   * back in. It is deliberately *not* an escape hatch around the lock:
   *
   * - A file someone has checked out is refused. They are mid-edit, and their
   *   check-in would silently discard whatever we wrote underneath them.
   * - Only the latest version is replaceable. Superseded versions are frozen
   *   history and rewriting one would make the chain lie.
   * - The previous version keeps its bytes and stays downloadable, so the
   *   pre-stamp original is always recoverable.
   *
   * `action` is what lands in the file's history — 'watermark', 'sign', and so
   * on — so the trail says what the machine did, not a generic 'checkin'.
   *
   * All three refusals are re-checked in the demote's WHERE, so losing to a
   * concurrent writer raises `ConflictError` (409) rather than producing a
   * second chain head. `ConflictError` is the right class for the two callers
   * of this method. `JobService.markFailed` does not consult an error
   * allowlist — it re-queues *any* thrown error until `maxAttempts`, so the
   * watermark job's retry does not depend on the class chosen here; the only
   * allowlist in the tree, `isRetryableError`, governs the browser's fetch
   * client, and 409 is deliberately absent from it because a superseded write
   * must be re-read before it is re-attempted, never blindly replayed. PDF
   * signing is a synchronous route, where 409 is what tells the caller their
   * view of the file is stale — as distinct from the 423 this raises when a
   * person holds the edit lock.
   */
  static async replaceContent(args: {
    fileId: string
    data: Buffer
    /** Recorded as the uploader of the new version. */
    userId: string
    /** History action for the rewrite, e.g. 'watermark'. */
    action: string
    details?: Record<string, unknown>
  }): Promise<FileRecord> {
    const { fileId, data, userId, action } = args

    const file = await this.getFileMetadata(fileId)
    if (!file) throw new NotFoundError('File', fileId)

    if (file.deletedAt) {
      throw new ValidationError('File has been deleted')
    }
    if (!file.isLatestVersion) {
      throw new ValidationError(
        'Only the latest version of a file can be rewritten',
      )
    }
    if (file.isCheckedOut) {
      throw new ResourceLockedError(
        file.originalFileName,
        'checked out for editing',
        { operation: 'FileService.replaceContent', fileId },
      )
    }

    const item = (
      await db.select().from(items).where(eq(items.id, file.itemId)).limit(1)
    ).at(0)

    if (!item) throw new NotFoundError('Item', file.itemId)

    const newVersionNumber = file.fileVersion + 1
    const newFileId = crypto.randomUUID()
    const fileHash = await generateFileHash(data)
    const storagePath = generateStoragePath(
      item.masterId,
      item.revision,
      newFileId,
      newVersionNumber,
      file.fileName,
    )

    // Bytes first, and deliberately so. This used to demote the current version
    // and only then store the new one, which meant a storage failure — a full
    // disk, an S3 timeout — committed the demote and then threw, leaving the
    // file with no latest version at all: invisible to `listItemFiles`,
    // undownloadable, and recoverable only by hand-editing the table. Storing
    // first turns that same failure into an unreferenced blob and no database
    // change whatsoever.
    const storage = await this.getStorage()
    await storage.store(storagePath, data)

    const newRecord = await db
      .transaction(async (tx) => {
        // Every precondition read above rides into the WHERE, because a machine
        // rewrite runs unattended and its read can be arbitrarily stale: the row
        // must still be the chain head, still undeleted, and still unlocked at
        // the moment the demote lands.
        const won = await FileService.demoteLatestVersion(
          tx,
          fileId,
          isNull(vaultFiles.deletedAt),
          eq(vaultFiles.isCheckedOut, false),
        )
        if (!won) return null

        // This demotes the head of a version chain and inserts its successor,
        // which is literally the `file.checked_in` contract — and it recorded
        // nothing. It is the path the superseded-watermark job and the signed
        // release PDF writer both take, so the artefact an audit or ERP consumer
        // most needs was the one that never reached the log.
        return recordFileEvent(
          tx,
          FILE_CHECKED_IN,
          userId,
          fileId,
          takeFirst(
            await tx
              .insert(vaultFiles)
              .values({
                id: newFileId,
                documentRootId: file.documentRootId ?? file.id,
                itemId: file.itemId,
                branchId: file.branchId,
                fileName: file.fileName,
                originalFileName: file.originalFileName,
                fileSize: data.length,
                mimeType: file.mimeType,
                fileHash,
                storageType: (process.env.VAULT_TYPE as string) || 'local',
                storagePath,
                fileVersion: newVersionNumber,
                isLatestVersion: true,
                isCheckedOut: false,
                uploadedBy: userId,
                // The rewrite replaces bytes, not meaning: the file is the same
                // document playing the same role, so its category and description
                // ride across verbatim rather than being re-detected.
                metadata: {
                  ...(file.metadata as Record<string, unknown> | null),
                  [action]: { at: new Date().toISOString(), ...args.details },
                },
                applicability: file.applicability,
                fileCategory: file.fileCategory,
                categorySource: file.categorySource,
                isItemThumbnail: file.isItemThumbnail,
                thumbnailFileId: file.thumbnailFileId,
              })
              .returning(),
          ),
        )
      })
      .catch(async (error: unknown) => {
        if (error instanceof BoundCadDocumentError)
          await this.discardOrphanedBlob(storagePath)
        throw error
      })

    if (!newRecord) {
      await FileService.discardOrphanedBlob(storagePath)
      throw new ConflictError(
        `File '${file.originalFileName}' was superseded, deleted, or checked out while its ${action} was being written; re-read the current version and retry`,
        { operation: 'FileService.replaceContent', fileId },
      )
    }

    await this.logAction({
      fileId: newFileId,
      action,
      performedBy: userId,
      details: {
        originalFileName: file.originalFileName,
        previousFileId: fileId,
        previousVersion: file.fileVersion,
        newVersion: newVersionNumber,
        ...args.details,
      },
    })

    return newRecord as FileRecord
  }

  /**
   * Get file history
   */
  static async getFileHistory(fileId: string): Promise<Array<any>> {
    const history = await db
      .select()
      .from(vaultFileHistory)
      .where(eq(vaultFileHistory.fileId, fileId))
      .orderBy(desc(vaultFileHistory.performedAt))

    return history
  }

  /**
   * Log an action in the file history
   */
  private static async logAction(params: {
    fileId: string
    action: string
    performedBy: string
    details?: any
  }): Promise<void> {
    await db.insert(vaultFileHistory).values({
      fileId: params.fileId,
      action: params.action,
      performedBy: params.performedBy,
      details: params.details || {},
    })
  }

  /**
   * Get storage statistics
   */
  static async getStorageStats(): Promise<{
    totalFiles: number
    totalSize: number
    filesByType: Record<string, number>
  }> {
    const files = await db
      .select()
      .from(vaultFiles)
      .where(isNull(vaultFiles.deletedAt))

    const totalFiles = files.length
    const totalSize = files.reduce(
      (sum, file) => sum + Number(file.fileSize),
      0,
    )

    const filesByType: Record<string, number> = {}
    files.forEach((file) => {
      const type = file.mimeType.split('/')[0]!
      filesByType[type] = (filesByType[type] || 0) + 1
    })

    return { totalFiles, totalSize, filesByType }
  }

  /**
   * Get the primary CAD model file for an item
   * Returns the file marked as isPrimaryModel, or null if none
   */
  static async getPrimaryModel(
    itemId: string,
    selections?: Record<string, string>,
  ): Promise<FileRecord | null> {
    const files = await db
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          eq(vaultFiles.isPrimaryModel, true),
          eq(vaultFiles.isLatestVersion, true),
          isNull(vaultFiles.deletedAt),
        ),
      )
      .orderBy(desc(vaultFiles.uploadedAt))

    const records = files as Array<FileRecord>
    if (!selections) {
      return (
        records.find((file) => !file.applicability) ?? records.at(0) ?? null
      )
    }

    const effective = records.filter((file) =>
      applicabilityMatches(file.applicability, selections),
    )
    return (
      effective.find((file) => Boolean(file.applicability)) ??
      effective.find((file) => !file.applicability) ??
      null
    )
  }

  /**
   * Get the image file a user has designated as this item's thumbnail, if any.
   */
  static async getDesignatedThumbnail(
    itemId: string,
  ): Promise<FileRecord | null> {
    const [file] = await db
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          eq(vaultFiles.isItemThumbnail, true),
          eq(vaultFiles.isLatestVersion, true),
          isNull(vaultFiles.deletedAt),
        ),
      )
      .limit(1)

    return (file as FileRecord | undefined) ?? null
  }

  /**
   * Get the thumbnail file ID for an item.
   * Precedence: an image the user explicitly designated, then the generated
   * thumbnail of the primary model, then any file's generated thumbnail.
   */
  static async getItemThumbnailFileId(itemId: string): Promise<string | null> {
    // A user-designated image wins over anything auto-generated
    const designated = await this.getDesignatedThumbnail(itemId)
    if (designated) {
      return designated.id
    }

    // Then the primary model's generated thumbnail
    const primary = await this.getPrimaryModel(itemId, {})
    if (primary?.thumbnailFileId) {
      return primary.thumbnailFileId
    }

    // Fall back to any file for this item that has a thumbnail
    const [file] = await db
      .select({ thumbnailFileId: vaultFiles.thumbnailFileId })
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          isNull(vaultFiles.deletedAt),
          isNull(vaultFiles.applicability),
          isNotNull(vaultFiles.thumbnailFileId),
        ),
      )
      .limit(1)

    return file?.thumbnailFileId ?? null
  }

  /**
   * Clear the thumbnail designation from every file on an item.
   * Returns the number of files that were cleared.
   *
   * Takes an optional transaction so a caller that is about to designate a
   * new thumbnail can do both halves as one unit — `uq_vault_files_item_thumbnail`
   * rejects the window between them.
   */
  private static async clearItemThumbnailFlag(
    itemId: string,
    tx?: TransactionClient,
  ): Promise<number> {
    const client = tx ?? db
    const cleared = await client
      .update(vaultFiles)
      .set({ isItemThumbnail: false })
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          eq(vaultFiles.isItemThumbnail, true),
        ),
      )
      .returning({ id: vaultFiles.id })

    return cleared.length
  }

  /**
   * Designate an uploaded image as its item's thumbnail.
   * Only one file per item can be the thumbnail - this unsets any existing one.
   *
   * The clear and the set are one transaction. They used to be two statements,
   * which left a window in which the item had no thumbnail at all and, worse,
   * let two simultaneous designations both clear and both set: the item ended
   * up with two flagged files and which one the UI showed came down to row
   * order. `uq_vault_files_item_thumbnail` now makes the loser of that race
   * fail instead, and the retry below re-runs it — the second attempt clears
   * the winner's flag and takes the designation, so the last caller in wins,
   * which is what a user pressing "use this image" means.
   */
  static async setItemThumbnail(fileId: string, userId: string): Promise<void> {
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (file.deletedAt) {
      throw new ValidationError('Cannot use a deleted file as a thumbnail')
    }

    if (file.applicability) {
      throw new ValidationError(
        'The item thumbnail must be common to every execution',
      )
    }

    if (!isThumbnailableImage(file.originalFileName, file.mimeType)) {
      throw new ValidationError(
        `Only image files can be used as an item thumbnail (${getThumbnailImageExtensions().join(', ')})`,
      )
    }

    // One retry, not a loop: the only way to lose is to a concurrent setter,
    // and the second attempt reads that setter's committed flag and clears it.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await db.transaction(async (tx) => {
          await FileService.clearItemThumbnailFlag(file.itemId, tx)

          await tx
            .update(vaultFiles)
            .set({ isItemThumbnail: true })
            .where(eq(vaultFiles.id, fileId))
        })
        break
      } catch (error) {
        const pgError = asPostgresError(error)
        const lostTheRace =
          isUniqueViolation(error) &&
          pgError !== null &&
          constraintOf(pgError) === 'uq_vault_files_item_thumbnail'
        if (!lostTheRace) throw error
        if (attempt === 1) {
          throw new ConflictError(
            'Another thumbnail was designated for this item while the request was in flight; re-read the item and retry',
            { operation: 'FileService.setItemThumbnail', fileId },
          )
        }
      }
    }

    await this.logAction({
      fileId,
      action: 'set_thumbnail',
      performedBy: userId,
      details: {
        itemId: file.itemId,
        fileName: file.originalFileName,
      },
    })
  }

  /**
   * Remove the thumbnail designation from an item, falling back to the
   * generated CAD thumbnail (if any).
   */
  static async clearItemThumbnail(
    itemId: string,
    userId: string,
  ): Promise<void> {
    const current = await this.getDesignatedThumbnail(itemId)

    await this.clearItemThumbnailFlag(itemId)

    if (current) {
      await this.logAction({
        fileId: current.id,
        action: 'clear_thumbnail',
        performedBy: userId,
        details: {
          itemId,
          fileName: current.originalFileName,
        },
      })
    }
  }

  /**
   * Overrule a file's auto-detected category, or drop back to auto-detection.
   *
   * Detection is a guess from the filename — a PDF can hold a spec, a
   * certificate, a test report, or a drawing, and nothing in the bytes says
   * which. Passing a category records a person's answer and marks it manual,
   * after which nothing re-detects over it (including a new version uploaded
   * on check-in). Passing `null` clears the override and re-detects.
   *
   * Recategorizing the primary CAD model as something else clears the primary
   * designation but does not promote another file — the item is left with no
   * primary model until someone picks one.
   */
  static async setFileCategory(
    fileId: string,
    category: FileCategory | null,
    userId: string,
  ): Promise<FileRecord> {
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (file.deletedAt) {
      throw new ValidationError('Cannot recategorize a deleted file')
    }

    if (file.fileCategory === THUMBNAIL_FILE_CATEGORY) {
      throw new ValidationError(
        'Generated thumbnails are managed by the system and cannot be recategorized',
      )
    }

    const nextCategory =
      category ?? detectFileCategory(file.originalFileName, file.mimeType)
    const nextSource: CategorySource = category === null ? 'auto' : 'manual'

    // 'Primary model' only means something for a CAD model — it marks the file
    // the 3D viewer and downstream conversions reach for. Keep the two in step
    // rather than stranding a "primary" specification on the item.
    let isPrimaryModel = file.isPrimaryModel
    if (nextCategory !== 'cad_model') {
      isPrimaryModel = false
    } else if (!isPrimaryModel) {
      const [sameScopePrimary] = await db
        .select({ id: vaultFiles.id })
        .from(vaultFiles)
        .where(
          and(
            eq(vaultFiles.itemId, file.itemId),
            eq(vaultFiles.isPrimaryModel, true),
            isNull(vaultFiles.deletedAt),
            file.applicability
              ? eq(vaultFiles.applicability, file.applicability)
              : isNull(vaultFiles.applicability),
          ),
        )
        .limit(1)
      isPrimaryModel = !sameScopePrimary
    }

    const updated = (
      await db
        .update(vaultFiles)
        .set({
          fileCategory: nextCategory,
          categorySource: nextSource,
          isPrimaryModel,
        })
        .where(eq(vaultFiles.id, fileId))
        .returning()
    ).at(0)

    if (!updated) {
      throw new NotFoundError('File', fileId)
    }

    await this.logAction({
      fileId,
      action: 'set_category',
      performedBy: userId,
      details: {
        itemId: file.itemId,
        fileName: file.originalFileName,
        from: file.fileCategory,
        to: nextCategory,
        source: nextSource,
      },
    })

    return updated as FileRecord
  }

  /** Set the primary CAD model within this file's applicability scope. */
  static async setPrimaryModel(fileId: string, userId: string): Promise<void> {
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (file.deletedAt) {
      throw new ValidationError('Cannot set a deleted file as primary model')
    }

    // Clear the scope's current primary and set the new one together: done
    // as two statements, a failure between them left the item with no primary
    // model at all, and the CAD converter calls this from a background job
    // nobody is watching.
    await db.transaction(async (tx) => {
      // A common primary remains the fallback for execution-specific scopes.
      await tx
        .update(vaultFiles)
        .set({ isPrimaryModel: false })
        .where(
          and(
            eq(vaultFiles.itemId, file.itemId),
            eq(vaultFiles.isPrimaryModel, true),
            file.applicability
              ? eq(vaultFiles.applicability, file.applicability)
              : isNull(vaultFiles.applicability),
          ),
        )

      await tx
        .update(vaultFiles)
        .set({ isPrimaryModel: true })
        .where(eq(vaultFiles.id, fileId))
    })

    // Log action
    await this.logAction({
      fileId,
      action: 'set_primary',
      performedBy: userId,
      details: {
        itemId: file.itemId,
        fileName: file.originalFileName,
      },
    })
  }

  /**
   * Get the lock (checkout) status of a file with user details
   */
  static async getFileLockStatus(fileId: string): Promise<{
    isLocked: boolean
    isExpired?: boolean
    lockedBy?: { id: string; name: string; email: string }
    lockedAt?: Date
    lockedFor?: number // minutes
  }> {
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    if (!file.isCheckedOut || !file.checkedOutBy) {
      return { isLocked: false }
    }

    // Get user info for the locker
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, file.checkedOutBy))
      .limit(1)

    // Calculate lock duration in minutes
    const lockedFor = file.checkedOutAt
      ? Math.floor(
          (Date.now() - new Date(file.checkedOutAt).getTime()) / 1000 / 60,
        )
      : undefined

    return {
      isLocked: true,
      isExpired: file.checkoutExpiresAt
        ? new Date(file.checkoutExpiresAt).getTime() <= Date.now()
        : FileService.isLockExpired(file.checkedOutAt),
      lockedBy: {
        id: file.checkedOutBy,
        name: user?.name ?? 'Unknown User',
        email: user?.email ?? 'unknown',
      },
      lockedAt: file.checkedOutAt ?? undefined,
      lockedFor,
    }
  }

  /**
   * Check if a file checkout lock has expired based on MAX_FILE_CHECKOUT_HOURS.
   */
  private static isLockExpired(checkedOutAt: Date | null): boolean {
    if (!checkedOutAt) return false
    const maxMs = MAX_FILE_CHECKOUT_HOURS * 60 * 60 * 1000
    return Date.now() - new Date(checkedOutAt).getTime() > maxMs
  }

  /**
   * Force-release a file checkout lock (for admin unlock or auto-expiry).
   */
  static async forceReleaseLock(
    fileId: string,
    releasedBy: string,
    expected: { ownerId: string | null; generation?: string | null },
  ): Promise<void> {
    await db.transaction(async (tx) => {
      const [released] = await tx
        .update(vaultFiles)
        .set({
          isCheckedOut: false,
          checkedOutBy: null,
          checkedOutAt: null,
          checkoutGeneration: null,
          checkoutExpiresAt: null,
        })
        .where(
          and(
            eq(vaultFiles.id, fileId),
            eq(vaultFiles.isCheckedOut, true),
            expected.ownerId === null
              ? isNull(vaultFiles.checkedOutBy)
              : eq(vaultFiles.checkedOutBy, expected.ownerId),
            checkoutFence(vaultFiles.checkoutGeneration, expected.generation),
          ),
        )
        .returning({ id: vaultFiles.id })
      if (!released)
        throw new ConflictError('File checkout changed before force-unlock')
      await tx.insert(vaultFileHistory).values({
        fileId,
        action: 'admin-force-unlock',
        performedBy: releasedBy,
        details: { reason: 'admin-force-unlock' },
      })
    })
  }

  static async cleanupExpiredCheckouts(): Promise<number> {
    const expired = sql`${this.effectiveCheckoutDeadline()} <= clock_timestamp()`
    let total = 0
    for (;;) {
      const count = await db.transaction(async (tx) => {
        const candidates = await tx
          .select({
            id: vaultFiles.id,
            generation: vaultFiles.checkoutGeneration,
          })
          .from(vaultFiles)
          .where(and(eq(vaultFiles.isCheckedOut, true), expired))
          .orderBy(vaultFiles.id)
          .limit(250)
          .for('update', { skipLocked: true })
        if (candidates.length === 0) return 0
        const released = await tx
          .update(vaultFiles)
          .set({
            isCheckedOut: false,
            checkedOutBy: null,
            checkedOutAt: null,
            checkoutGeneration: null,
            checkoutExpiresAt: null,
          })
          .where(
            and(
              eq(vaultFiles.isCheckedOut, true),
              expired,
              or(
                ...candidates.map((row) =>
                  and(
                    eq(vaultFiles.id, row.id),
                    checkoutFence(
                      vaultFiles.checkoutGeneration,
                      row.generation,
                    ),
                  ),
                ),
              ),
            ),
          )
          .returning({ id: vaultFiles.id })
        return released.length
      })
      total += count
      if (count < 250) return total
    }
  }
  /**
   * List all versions of a file
   * Finds the file, then queries all versions with the same fileName and itemId
   */
  static async listFileVersions(fileId: string): Promise<
    Array<{
      id: string
      fileVersion: number
      isLatestVersion: boolean
      fileName: string
      originalFileName: string
      fileSize: number
      mimeType: string
      uploadedAt: Date
      uploadedBy: { id: string; name: string }
    }>
  > {
    // Get the file to find its fileName and itemId
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    // Query all versions with the same fileName and itemId
    const versions = await db
      .select({
        id: vaultFiles.id,
        fileVersion: vaultFiles.fileVersion,
        isLatestVersion: vaultFiles.isLatestVersion,
        fileName: vaultFiles.fileName,
        originalFileName: vaultFiles.originalFileName,
        fileSize: vaultFiles.fileSize,
        mimeType: vaultFiles.mimeType,
        uploadedAt: vaultFiles.uploadedAt,
        uploadedById: vaultFiles.uploadedBy,
        userName: users.name,
      })
      .from(vaultFiles)
      .leftJoin(users, eq(vaultFiles.uploadedBy, users.id))
      .where(
        and(
          eq(vaultFiles.itemId, file.itemId),
          eq(vaultFiles.fileName, file.fileName),
          isNull(vaultFiles.deletedAt),
        ),
      )
      .orderBy(desc(vaultFiles.fileVersion))

    return versions.map((v) => ({
      id: v.id,
      fileVersion: v.fileVersion,
      isLatestVersion: v.isLatestVersion,
      fileName: v.fileName,
      originalFileName: v.originalFileName,
      fileSize: Number(v.fileSize),
      mimeType: v.mimeType,
      uploadedAt: v.uploadedAt,
      uploadedBy: {
        id: v.uploadedById,
        name: v.userName ?? 'Unknown User',
      },
    }))
  }

  /**
   * Get a specific file record by version number
   * Uses the provided fileId to find the file family, then returns the specific version
   */
  static async getFileByVersion(
    fileId: string,
    version: number,
  ): Promise<FileRecord | null> {
    // Get the file to find its fileName and itemId
    const file = await this.getFileMetadata(fileId)

    if (!file) {
      throw new NotFoundError('File', fileId)
    }

    // Query the specific version
    const [versionFile] = await db
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, file.itemId),
          eq(vaultFiles.fileName, file.fileName),
          eq(vaultFiles.fileVersion, version),
          isNull(vaultFiles.deletedAt),
        ),
      )
      .limit(1)

    return versionFile as FileRecord | null
  }

  /**
   * Download a specific version of a file
   */
  static async downloadFileVersion(
    fileId: string,
    version: number,
    userId: string,
  ): Promise<Buffer> {
    const file = await this.getFileByVersion(fileId, version)

    if (!file) {
      throw new NotFoundError('File version', `${fileId} v${version}`)
    }

    // Get file from storage
    const storage = await this.getStorage()
    const data = await storage.retrieve(file.storagePath)

    // Log download action
    await this.logAction({
      fileId: file.id,
      action: 'download',
      performedBy: userId,
      details: {
        fileSize: data.length,
        version,
      },
    })

    return data
  }

  /**
   * Create a read stream for a specific version of a file (for large file downloads)
   */
  static async createFileVersionStream(
    fileId: string,
    version: number,
    userId: string,
  ): Promise<{ stream: ReadableStream; file: FileRecord }> {
    const file = await this.getFileByVersion(fileId, version)

    if (!file) {
      throw new NotFoundError('File version', `${fileId} v${version}`)
    }

    // Get stream from storage
    const storage = await this.getStorage()
    const stream = await storage.createReadStream(file.storagePath)

    // Log download action
    await this.logAction({
      fileId: file.id,
      action: 'download',
      performedBy: userId,
      details: {
        fileSize: file.fileSize,
        version,
        streaming: true,
      },
    })

    return { stream, file }
  }

  /** Serialize binding decisions with content replacement and CAD tombstones. */
  private static async lockDocument(tx: TransactionClient, versionId: string) {
    const [version] = await tx
      .select({ root: vaultFiles.documentRootId, id: vaultFiles.id })
      .from(vaultFiles)
      .where(eq(vaultFiles.id, versionId))
    if (!version) throw new NotFoundError('File version', versionId)
    const root = version.root ?? version.id
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${root}::text, 0))`,
    )
    return root
  }

  private static async guardDocumentEdit(
    tx: TransactionClient,
    versionId: string,
    deleting = false,
  ) {
    const root = await this.lockDocument(tx, versionId)
    const [pinned] = await tx
      .select({ id: cadPartEmbodiments.versionId })
      .from(cadPartEmbodiments)
      .innerJoin(vaultFiles, eq(vaultFiles.id, cadPartEmbodiments.versionId))
      .innerJoin(items, eq(items.id, cadPartEmbodiments.partId))
      .where(
        and(
          or(eq(vaultFiles.documentRootId, root), eq(vaultFiles.id, root)),
          deleting
            ? undefined
            : sql`${items.masterId} <> (select owner.master_id from vault_files v join items owner on owner.id=v.item_id where v.id=${versionId})`,
        ),
      )
      .limit(1)
    if (pinned) throw new BoundCadDocumentError()
  }

  static async singleBinding(
    partId: string,
    versionId: string,
    embodimentIndex: number,
    executor: TransactionClient | typeof db = db,
  ) {
    const links = await executor
      .select()
      .from(cadPartEmbodiments)
      .where(eq(cadPartEmbodiments.partId, partId))
    if (
      links.some(
        (link) =>
          link.versionId !== versionId ||
          link.embodimentIndex !== embodimentIndex,
      )
    )
      throw new ConflictError(
        'Part already has another CAD document, version or embodiment',
      )
    return links[0] ?? null
  }

  static async bindEmbodiment(
    documentId: string,
    versionId: string,
    partId: string,
    embodimentIndex: number,
    userId: string,
    request: Request,
    singleVersion = false,
  ) {
    return db.transaction(async (tx) => {
      const root = await this.lockDocument(tx, versionId)
      if (root !== documentId)
        throw new NotFoundError('CAD document version', versionId)
      const [version] = await tx
        .select()
        .from(vaultFiles)
        .where(eq(vaultFiles.id, versionId))
        .for('share')
      if (!version || version.deletedAt)
        throw new NotFoundError('File version', versionId)
      // A concurrent Move to Design cannot change either permission boundary
      // between the access checks and committing the link.
      await tx
        .select({ id: items.id })
        .from(items)
        .where(inArray(items.id, [version.itemId, partId]))
        .orderBy(items.id)
        .for('update')
      await requireFileAccess(versionId, userId)
      const { item } = await requireItemFileMutation(request, partId, userId)
      if (item.itemType !== 'Part')
        throw new ValidationError('A CAD embodiment requires a Part')
      if (singleVersion)
        await this.singleBinding(partId, versionId, embodimentIndex, tx)
      await tx
        .insert(cadPartEmbodiments)
        .values({ versionId, partId, embodimentIndex, createdBy: userId })
        .onConflictDoNothing()
      const [link] = await tx
        .select()
        .from(cadPartEmbodiments)
        .where(
          and(
            eq(cadPartEmbodiments.versionId, versionId),
            eq(cadPartEmbodiments.partId, partId),
          ),
        )
      if (link?.embodimentIndex !== embodimentIndex)
        throw new ConflictError(
          'This Part already has a different embodiment on the file version',
        )
      return link
    })
  }

  private static async visibleBindings(
    versionIds: string[],
    scope: AccessScope | null,
  ) {
    if (!versionIds.length) return []
    return db
      .select({
        versionId: cadPartEmbodiments.versionId,
        embodimentIndex: cadPartEmbodiments.embodimentIndex,
        itemId: items.id,
        itemNumber: items.itemNumber,
        name: items.name,
        currentItem: items.isCurrent,
        designId: items.designId,
        designName: designs.name,
      })
      .from(cadPartEmbodiments)
      .innerJoin(items, eq(items.id, cadPartEmbodiments.partId))
      .leftJoin(designs, eq(designs.id, items.designId))
      .where(
        and(
          inArray(cadPartEmbodiments.versionId, versionIds),
          notDeleted(),
          accessScopeCondition(scope) ?? undefined,
        ),
      )
  }

  static async cadDocument(documentId: string, scope: AccessScope | null) {
    const versions = await db
      .select({
        versionId: vaultFiles.id,
        fileVersion: vaultFiles.fileVersion,
        isLatestVersion: vaultFiles.isLatestVersion,
        originalFileName: vaultFiles.originalFileName,
        fileHash: vaultFiles.fileHash,
        fileSize: vaultFiles.fileSize,
        itemId: items.id,
        designId: items.designId,
        branchId: vaultFiles.branchId,
      })
      .from(vaultFiles)
      .innerJoin(items, eq(items.id, vaultFiles.itemId))
      .where(
        and(
          or(
            eq(vaultFiles.documentRootId, documentId),
            and(
              isNull(vaultFiles.documentRootId),
              eq(vaultFiles.id, documentId),
            ),
          ),
          isNull(vaultFiles.deletedAt),
          notDeleted(),
          accessScopeCondition(scope) ?? undefined,
        ),
      )
      .orderBy(vaultFiles.fileVersion, vaultFiles.id)
    if (!versions.length) throw new NotFoundError('CAD document', documentId)
    return {
      documentId,
      versions,
      bindings: await this.visibleBindings(
        versions.map((v) => v.versionId),
        scope,
      ),
    }
  }

  static async findByHashes(hashes: string[], scope: AccessScope | null) {
    const matches = await db
      .select({
        versionId: vaultFiles.id,
        documentId: sql<string>`coalesce(${vaultFiles.documentRootId}, ${vaultFiles.id})`,
        fileName: vaultFiles.fileName,
        originalFileName: vaultFiles.originalFileName,
        fileHash: vaultFiles.fileHash,
        fileSize: vaultFiles.fileSize,
        fileVersion: vaultFiles.fileVersion,
        isLatestVersion: vaultFiles.isLatestVersion,
        branchId: vaultFiles.branchId,
        itemId: items.id,
        itemType: items.itemType,
        currentItem: items.isCurrent,
        itemNumber: items.itemNumber,
        name: items.name,
        designId: designs.id,
        designName: designs.name,
      })
      .from(vaultFiles)
      .innerJoin(items, eq(items.id, vaultFiles.itemId))
      .innerJoin(designs, eq(designs.id, items.designId))
      .where(
        and(
          accessScopeCondition(scope) ?? undefined,
          notDeleted(),
          isNull(vaultFiles.deletedAt),
          inArray(sql<string>`lower(${vaultFiles.fileHash})`, hashes),
        ),
      )
    const bindings = await this.visibleBindings(
      matches.map((m) => m.versionId),
      scope,
    )
    const byVersion = new Map<string, typeof bindings>()
    for (const binding of bindings) {
      const list = byVersion.get(binding.versionId) ?? []
      list.push(binding)
      byVersion.set(binding.versionId, list)
    }
    return matches.map((m) => ({
      ...m,
      bindings: byVersion.get(m.versionId) ?? [],
    }))
  }

  /**
   * List files across items with item and uploader context.
   * Used for the vault/files browser page.
   *
   * `accessScope` is the caller's reach, from
   * `AccessControlService.getAccessScope`. It draws the same boundary the
   * by-id file routes draw through `requireFileAccess`: `null`/`undefined` is
   * cross-program authority and leaves the query untouched, an empty scope
   * admits only files on the types that scope on nothing. Omitting it lists
   * the whole instance, so every caller reached from a request passes it —
   * the parameter is optional only for internal callers that have already
   * bounded their own scope.
   */
  static async listAllFiles(
    options: {
      limit?: number
      latestOnly?: boolean
      includeDeleted?: boolean
      accessScope?: AccessScope | null
    } = {},
  ): Promise<Array<FileRecordWithItem>> {
    const {
      limit = 100,
      latestOnly = true,
      includeDeleted = false,
      accessScope,
    } = options

    const conditions = [
      // Exclude thumbnail files from normal listings
      or(
        isNull(vaultFiles.fileCategory),
        ne(vaultFiles.fileCategory, 'thumbnail'),
      ),
    ]

    if (!includeDeleted) {
      conditions.push(isNull(vaultFiles.deletedAt))
    }

    if (latestOnly) {
      conditions.push(eq(vaultFiles.isLatestVersion, true))
    }

    // Also filter out files from deleted items
    conditions.push(notDeleted())

    // The query already innerJoins `items`, so the shared program boundary
    // drops straight in. Null (cross-program authority) yields no condition.
    const inScope = accessScopeCondition(accessScope)
    if (inScope) {
      conditions.push(inScope)
    }

    const files = await db
      .select({
        // File fields
        id: vaultFiles.id,
        itemId: vaultFiles.itemId,
        branchId: vaultFiles.branchId,
        fileName: vaultFiles.fileName,
        originalFileName: vaultFiles.originalFileName,
        fileSize: vaultFiles.fileSize,
        mimeType: vaultFiles.mimeType,
        fileHash: vaultFiles.fileHash,
        storageType: vaultFiles.storageType,
        storagePath: vaultFiles.storagePath,
        fileVersion: vaultFiles.fileVersion,
        isLatestVersion: vaultFiles.isLatestVersion,
        isCheckedOut: vaultFiles.isCheckedOut,
        checkedOutBy: vaultFiles.checkedOutBy,
        checkedOutAt: vaultFiles.checkedOutAt,
        checkoutGeneration: vaultFiles.checkoutGeneration,
        checkoutExpiresAt: vaultFiles.checkoutExpiresAt,
        uploadedBy: vaultFiles.uploadedBy,
        uploadedAt: vaultFiles.uploadedAt,
        metadata: vaultFiles.metadata,
        fileCategory: vaultFiles.fileCategory,
        categorySource: vaultFiles.categorySource,
        isPrimaryModel: vaultFiles.isPrimaryModel,
        isItemThumbnail: vaultFiles.isItemThumbnail,
        cadMetadata: vaultFiles.cadMetadata,
        deletedAt: vaultFiles.deletedAt,
        deletedBy: vaultFiles.deletedBy,
        // Item fields
        item: {
          id: items.id,
          itemNumber: items.itemNumber,
          itemType: items.itemType,
          name: items.name,
          state: items.state,
        },
        // Uploader fields
        uploader: {
          id: users.id,
          name: users.name,
          email: users.email,
        },
      })
      .from(vaultFiles)
      .innerJoin(items, eq(vaultFiles.itemId, items.id))
      .innerJoin(users, eq(vaultFiles.uploadedBy, users.id))
      .where(and(...conditions))
      .orderBy(desc(vaultFiles.uploadedAt))
      .limit(limit)

    return files as Array<FileRecordWithItem>
  }
}

/**
 * Publish a file fact for a vault row and hand the row back, so a write can
 * be wrapped without restating the record. `previousFileId` is the version
 * record a check-in supersedes; null otherwise.
 *
 * The item behind the row is read for two things the row lacks: its master,
 * so a consumer can follow a file across revisions, and its design, without
 * which a program-scoped webhook subscription could never match a file fact.
 */
async function recordFileEvent<T extends typeof vaultFiles.$inferSelect>(
  tx: TransactionClient,
  definition:
    | typeof FILE_UPLOADED
    | typeof FILE_CHECKED_IN
    | typeof FILE_DELETED
    | typeof FILE_RESTORED,
  actorId: string,
  previousFileId: string | null,
  record: T,
): Promise<T> {
  const owner = (
    await tx
      .select({ masterId: items.masterId, designId: items.designId })
      .from(items)
      .where(eq(items.id, record.itemId))
      .limit(1)
  ).at(0)
  if (!owner) {
    throw new NotFoundError('Item', record.itemId, {
      operation: 'recordFileEvent',
    })
  }
  await publishDomainEvent(tx, definition, {
    actorId,
    subject: { id: record.itemId, masterId: owner.masterId },
    context: {
      designId: owner.designId ?? undefined,
      branchId: record.branchId ?? undefined,
    },
    payload: {
      fileId: record.id,
      itemId: record.itemId,
      itemMasterId: owner.masterId,
      branchId: record.branchId ?? null,
      fileName: record.fileName,
      fileCategory: record.fileCategory ?? null,
      fileVersion: record.fileVersion,
      fileSize: record.fileSize,
      mimeType: record.mimeType,
      fileHash: record.fileHash,
      previousFileId,
    },
  })
  return record
}
