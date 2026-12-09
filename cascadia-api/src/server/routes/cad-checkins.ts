// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { Hono } from 'hono'
import { z } from 'zod'
import { cadCheckinManifestSchema } from '@cascadia/commons/vault/cad-checkin'
import { tagged } from '../adapter'
import { apiHandler } from '@/api/handler'
import { FileTooLargeError } from '@/errors'
import { CadCheckinService } from '@/vault/services/CadCheckinService'

const adapt = tagged('CAD Check-in')
const app = new Hono()
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024

const sessionParams = z.object({
  sessionId: z.string().uuid(),
})
const uploadParams = sessionParams.extend({
  clientFileId: z.string().min(1).max(160),
})

// POST /api/v1/cad-checkins/prepare
app.post(
  '/prepare',
  adapt(
    apiHandler(
      { body: cadCheckinManifestSchema },
      async ({ body, request, user }) =>
        CadCheckinService.prepare(request, user.id, body),
    ),
  ),
)

// PUT /api/v1/cad-checkins/:sessionId/files/:clientFileId
// The request body is the raw file bytes, not multipart form data.
app.put(
  '/:sessionId/files/:clientFileId',
  adapt(
    apiHandler<z.infer<typeof uploadParams>>(
      { rateLimit: 'upload' },
      async ({ params, request, user }) => {
        const parsed = uploadParams.safeParse(params)
        if (!parsed.success) {
          throw parsed.error
        }
        const contentLength = Number(request.headers.get('content-length') || 0)
        if (contentLength > MAX_UPLOAD_BYTES) {
          throw new FileTooLargeError(MAX_UPLOAD_BYTES, contentLength)
        }
        const bytes = Buffer.from(await request.arrayBuffer())
        if (bytes.length > MAX_UPLOAD_BYTES) {
          throw new FileTooLargeError(MAX_UPLOAD_BYTES, bytes.length)
        }
        return CadCheckinService.upload(
          parsed.data.sessionId,
          parsed.data.clientFileId,
          user.id,
          bytes,
        )
      },
    ),
  ),
)

// POST /api/v1/cad-checkins/:sessionId/finalize
app.post(
  '/:sessionId/finalize',
  adapt(
    apiHandler<{ sessionId: string }>({}, async ({ params, request, user }) => {
      const parsed = sessionParams.safeParse(params)
      if (!parsed.success) throw parsed.error
      return CadCheckinService.finalize(request, parsed.data.sessionId, user.id)
    }),
  ),
)

// POST /api/v1/cad-checkins/:sessionId/abort
app.post(
  '/:sessionId/abort',
  adapt(
    apiHandler<{ sessionId: string }>({}, async ({ params, user }) => {
      const parsed = sessionParams.safeParse(params)
      if (!parsed.success) throw parsed.error
      return CadCheckinService.abort(parsed.data.sessionId, user.id)
    }),
  ),
)

export default app
