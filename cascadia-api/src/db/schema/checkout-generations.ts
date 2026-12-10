// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import {
  customType,
  pgSequence,
  pgTable,
  text,
  uuid,
} from 'drizzle-orm/pg-core'

export const checkoutGenerationSequence = pgSequence(
  'checkout_generation_sequence',
)

// Keep the full PostgreSQL bigint range on the wire and in JSON session plans.
export const checkoutGeneration = customType<{
  data: string
  driverData: string
}>({
  dataType: () => 'bigint',
  fromDriver: (value) => String(value),
})

export const checkoutReleaseReceipts = pgTable('checkout_release_receipts', {
  generation: checkoutGeneration('generation').primaryKey(),
  resourceId: uuid('resource_id').notNull(),
  ownerId: uuid('owner_id').notNull(),
  operation: text('operation').notNull(),
})
