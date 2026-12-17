import { sql } from 'drizzle-orm';
import {
  check,
  type AnySQLiteColumn,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteTableExtraConfigValue,
} from 'drizzle-orm/sqlite-core';

const utcNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const salesCasePolicyResults = sqliteTable(
  'sales_case_policy_results',
  {
    receiptId: text('receipt_id')
      .primaryKey()
      .notNull()
      .references(() => operationReceipts.id),
    agencyId: text('agency_id').notNull(),
    caseId: text('case_id').notNull(),
    caseVersion: integer('case_version').notNull(),
    taskId: text('task_id').notNull(),
    taskVersion: integer('task_version').notNull(),
    policyId: text('policy_id').notNull(),
    policyVersion: integer('policy_version').notNull(),
  },
  (t) => [
    uniqueIndex('sales_policy_result_case_version_uq').on(t.agencyId, t.caseId, t.caseVersion),
    index('sales_policy_result_policy_idx').on(t.agencyId, t.policyId),
    foreignKey({
      columns: [t.agencyId, t.caseId],
      foreignColumns: [salesCases.agencyId, salesCases.id],
    }),
    foreignKey({ columns: [t.agencyId, t.taskId], foreignColumns: [tasks.agencyId, tasks.id] }),
    foreignKey({
      columns: [t.agencyId, t.policyId],
      foreignColumns: [policies.agencyId, policies.id],
    }),
  ],
);

export const salesPriceEvents = sqliteTable(
  'sales_price_events',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    caseId: text('case_id').notNull(),
    revisionId: text('revision_id').notNull(),
    caseVersion: integer('case_version').notNull(),
    eventCode: text('event_code', {
      enum: ['SHARED', 'CUSTOMER_ACCEPTED', 'ACCEPTANCE_REVOKED'],
    }).notNull(),
    occurredAt: text('occurred_at').notNull(),
    taskId: text('task_id').notNull(),
    taskVersion: integer('task_version').notNull(),
    actorUserId: text('actor_user_id').notNull(),
    actorMembershipId: text('actor_membership_id').notNull(),
    receiptId: text('receipt_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (t): SQLiteTableExtraConfigValue[] => [
    uniqueIndex('sales_price_events_agency_id_uq').on(t.agencyId, t.id),
    uniqueIndex('sales_price_events_case_version_uq').on(t.agencyId, t.caseId, t.caseVersion),
    uniqueIndex('sales_price_events_receipt_uq').on(t.receiptId),
    index('sales_price_events_revision_page').on(t.agencyId, t.revisionId, t.caseVersion, t.id),
    check(
      'sales_price_events_code',
      sql`${t.eventCode} IN ('SHARED','CUSTOMER_ACCEPTED','ACCEPTANCE_REVOKED')`,
    ),
    check('sales_price_events_versions', sql`${t.caseVersion}>=2 AND ${t.taskVersion}>=1`),
    check(
      'sales_price_events_occurrence',
      sql`length(${t.occurredAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${t.occurredAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${t.occurredAt})=${t.occurredAt} AND ${t.occurredAt}<=${t.createdAt}`,
    ),
    foreignKey({
      columns: [t.agencyId, t.caseId],
      foreignColumns: [salesCases.agencyId, salesCases.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.revisionId],
      foreignColumns: [salesPriceRevisions.agencyId, salesPriceRevisions.id],
    }),
    foreignKey({ columns: [t.agencyId, t.taskId], foreignColumns: [tasks.agencyId, tasks.id] }),
    foreignKey({
      columns: [t.agencyId, t.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
    }),
    foreignKey({ columns: [t.actorUserId], foreignColumns: [users.id] }),
    foreignKey({ columns: [t.receiptId], foreignColumns: [operationReceipts.id] }),
  ],
);

export const salesPrices = sqliteTable(
  'sales_prices',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    caseId: text('case_id').notNull(),
    insurerId: text('insurer_id').notNull(),
    currentRevisionId: text('current_revision_id').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (t): SQLiteTableExtraConfigValue[] => [
    uniqueIndex('sales_prices_agency_id_uq').on(t.agencyId, t.id),
    uniqueIndex('sales_prices_company_uq').on(t.agencyId, t.caseId, t.insurerId),
    index('sales_prices_case_page').on(t.agencyId, t.caseId, t.createdAt, t.id),
    check('sales_prices_version', sql`${t.version}>=1`),
    foreignKey({
      columns: [t.agencyId, t.caseId],
      foreignColumns: [salesCases.agencyId, salesCases.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.insurerId],
      foreignColumns: [insurers.agencyId, insurers.id],
    }),
    foreignKey({
      name: 'sales_prices_current_revision_fk',
      columns: [t.agencyId, t.id, t.currentRevisionId],
      foreignColumns: [
        salesPriceRevisions.agencyId,
        salesPriceRevisions.priceId,
        salesPriceRevisions.id,
      ],
    }),
  ],
);
export const salesPriceRevisions = sqliteTable(
  'sales_price_revisions',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    priceId: text('price_id').notNull(),
    revisionNumber: integer('revision_number').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    currency: text('currency').notNull(),
    termsNote: text('terms_note'),
    offeredStartDate: text('offered_start_date'),
    offeredEndDate: text('offered_end_date'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdByMembershipId: text('created_by_membership_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (t): SQLiteTableExtraConfigValue[] => [
    uniqueIndex('sales_price_revisions_agency_id_uq').on(t.agencyId, t.id),
    uniqueIndex('sales_price_revisions_pointer_uq').on(t.agencyId, t.priceId, t.id),
    uniqueIndex('sales_price_revisions_number_uq').on(t.agencyId, t.priceId, t.revisionNumber),
    check('sales_price_revisions_number', sql`${t.revisionNumber}>=1`),
    check(
      'sales_price_revisions_amount',
      sql`${t.amountMinor}>=0 AND ${t.amountMinor}<=9007199254740991`,
    ),
    check(
      'sales_price_revisions_currency',
      sql`length(${t.currency})=3 AND ${t.currency} GLOB '[A-Z][A-Z][A-Z]'`,
    ),
    check(
      'sales_price_revisions_note',
      sql`${t.termsNote} IS NULL OR length(${t.termsNote}) BETWEEN 1 AND 1000`,
    ),
    check(
      'sales_price_revisions_period',
      sql`(${t.offeredStartDate} IS NULL AND ${t.offeredEndDate} IS NULL) OR (${t.offeredStartDate} IS NOT NULL AND ${t.offeredEndDate} IS NOT NULL AND length(${t.offeredStartDate})=10 AND date(${t.offeredStartDate}) IS NOT NULL AND date(${t.offeredStartDate})=${t.offeredStartDate} AND length(${t.offeredEndDate})=10 AND date(${t.offeredEndDate}) IS NOT NULL AND date(${t.offeredEndDate})=${t.offeredEndDate} AND ${t.offeredEndDate}>=${t.offeredStartDate})`,
    ),
    foreignKey({
      columns: [t.agencyId, t.priceId],
      foreignColumns: [salesPrices.agencyId, salesPrices.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.createdByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
    }),
    foreignKey({ columns: [t.createdByUserId], foreignColumns: [users.id] }),
  ],
);
export const salesCaseResultRevisions = sqliteTable(
  'sales_case_result_revisions',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    caseId: text('case_id').notNull(),
    resultNo: integer('result_no').notNull(),
    kind: text('kind').notNull(),
    caseVersion: integer('case_version').notNull(),
    taskId: text('task_id').notNull(),
    taskVersion: integer('task_version').notNull(),
    lossReasonId: text('loss_reason_id').notNull(),
    notes: text('notes'),
    followupCaseId: text('followup_case_id'),
    exceptionCode: text('exception_code'),
    receiptId: text('receipt_id').notNull(),
    actorUserId: text('actor_user_id').notNull(),
    actorMembershipId: text('actor_membership_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (t): SQLiteTableExtraConfigValue[] => [
    uniqueIndex('sales_case_results_agency_id_uq').on(t.agencyId, t.id),
    uniqueIndex('sales_case_results_number_uq').on(t.agencyId, t.caseId, t.resultNo),
    uniqueIndex('sales_case_results_receipt_uq').on(t.receiptId),
    uniqueIndex('sales_case_results_followup_uq').on(t.agencyId, t.followupCaseId),
    check(
      'sales_case_results_kind',
      sql`${t.kind} IN ('LOST','WON','VOIDED','REOPENED','WON_CORRECTED')`,
    ),
    check(
      'sales_case_results_versions',
      sql`${t.resultNo}>=1 AND ${t.caseVersion}>=2 AND ${t.taskVersion}>=2`,
    ),
    check(
      'sales_case_results_notes',
      sql`${t.notes} IS NULL OR length(${t.notes}) BETWEEN 1 AND 500`,
    ),
    check(
      'sales_case_results_followup',
      sql`(${t.followupCaseId} IS NOT NULL AND ${t.exceptionCode} IS NULL) OR (${t.followupCaseId} IS NULL AND ${t.exceptionCode} IS NOT NULL AND ${t.exceptionCode} IN ('NO_FURTHER_CONTACT','DUPLICATE','TECHNICAL_ERROR') AND ${t.notes} IS NOT NULL)`,
    ),
    foreignKey({
      columns: [t.agencyId, t.caseId],
      foreignColumns: [salesCases.agencyId, salesCases.id],
    }),
    foreignKey({ columns: [t.agencyId, t.taskId], foreignColumns: [tasks.agencyId, tasks.id] }),
    foreignKey({
      columns: [t.agencyId, t.lossReasonId],
      foreignColumns: [lossReasons.agencyId, lossReasons.id],
    }),
    foreignKey({ columns: [t.followupCaseId], foreignColumns: [salesCases.id] }),
    foreignKey({ columns: [t.receiptId], foreignColumns: [operationReceipts.id] }),
    foreignKey({
      columns: [t.agencyId, t.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
    }),
    foreignKey({ columns: [t.actorUserId], foreignColumns: [users.id] }),
  ],
);
export const salesCases = sqliteTable(
  'sales_cases',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    customerId: text('customer_id').notNull(),
    branchId: text('branch_id').notNull(),
    dataClassification: text('data_classification', { enum: ['GENERAL', 'HEALTH'] }).notNull(),
    contextKind: text('context_kind', { enum: ['NEW_BUSINESS', 'RENEWAL'] }).notNull(),
    renewalId: text('renewal_id'),
    sourcePolicyId: text('source_policy_id'),
    trackingKey: text('tracking_key'),
    trackingLabel: text('tracking_label'),
    trackingVehicleId: text('tracking_vehicle_id'),
    trackingInsurerId: text('tracking_insurer_id'),
    cycleDate: text('cycle_date'),
    dateBasis: text('date_basis', { enum: ['KNOWN_END_DATE', 'MANUAL'] }).notNull(),
    result: text('result', { enum: ['OPEN', 'WON', 'LOST', 'VOIDED'] }),
    activeTaskId: text('active_task_id'),
    currentResultId: text('current_result_id').references(() => salesCaseResultRevisions.id),
    predecessorCaseId: text('predecessor_case_id').references((): AnySQLiteColumn => salesCases.id),
    originResultRevisionId: text('origin_result_revision_id').references(
      () => salesCaseResultRevisions.id,
    ),
    version: integer('version').notNull().default(1),
    createdByUserId: text('created_by_user_id').notNull(),
    createdByMembershipId: text('created_by_membership_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (t): SQLiteTableExtraConfigValue[] => [
    uniqueIndex('sales_tracking_open')
      .on(t.agencyId, t.customerId, t.branchId, t.trackingKey)
      .where(sql`result='OPEN' AND tracking_key IS NOT NULL`),
    index('sales_tracking_dates')
      .on(t.agencyId, t.cycleDate, t.id)
      .where(sql`result='OPEN' AND context_kind='NEW_BUSINESS'`),
    uniqueIndex('sales_cases_agency_id_uq').on(t.agencyId, t.id),
    uniqueIndex('sales_cases_renewal_uq').on(t.agencyId, t.renewalId),
    uniqueIndex('sales_cases_origin_uq').on(
      t.agencyId,
      t.predecessorCaseId,
      t.originResultRevisionId,
    ),
    index('sales_cases_customer_page').on(t.agencyId, t.customerId, t.createdAt, t.id),
    check(
      'sales_cases_context',
      sql`(${t.contextKind}='NEW_BUSINESS' AND ${t.renewalId} IS NULL AND ${t.result} IN ('OPEN','WON','LOST','VOIDED')) OR (${t.contextKind}='RENEWAL' AND ${t.renewalId} IS NOT NULL AND ${t.result} IS NULL AND ${t.activeTaskId} IS NULL)`,
    ),
    check(
      'sales_cases_active_task',
      sql`(${t.contextKind}='NEW_BUSINESS' AND ${t.result}='OPEN' AND ${t.activeTaskId} IS NOT NULL) OR (NOT (${t.contextKind}='NEW_BUSINESS' AND ${t.result}='OPEN') AND ${t.activeTaskId} IS NULL)`,
    ),
    check('sales_cases_class', sql`${t.dataClassification} IN ('GENERAL','HEALTH')`),
    check('sales_cases_version', sql`${t.version}>=1`),
    check(
      'sales_cases_date_basis',
      sql`${t.dateBasis} IN ('KNOWN_END_DATE','MANUAL') AND (${t.dateBasis}<>'KNOWN_END_DATE' OR ${t.cycleDate} IS NOT NULL)`,
    ),
    foreignKey({
      columns: [t.agencyId, t.customerId],
      foreignColumns: [customers.agencyId, customers.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.branchId],
      foreignColumns: [insuranceBranches.agencyId, insuranceBranches.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.renewalId],
      foreignColumns: [renewalOpportunities.agencyId, renewalOpportunities.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.sourcePolicyId],
      foreignColumns: [policies.agencyId, policies.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.createdByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
    }),
    foreignKey({ columns: [t.createdByUserId], foreignColumns: [users.id] }),
    foreignKey({
      name: 'sales_cases_active_link_fk',
      columns: [t.agencyId, t.id, t.activeTaskId],
      foreignColumns: [salesCaseTasks.agencyId, salesCaseTasks.caseId, salesCaseTasks.taskId],
    }),
  ],
);
export const salesCaseTasks = sqliteTable(
  'sales_case_tasks',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    caseId: text('case_id').notNull(),
    taskId: text('task_id').notNull(),
    purpose: text('purpose', { enum: ['ACTIVE_CONTACT', 'NEXT_CYCLE'] }).notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (t): SQLiteTableExtraConfigValue[] => [
    uniqueIndex('sales_case_tasks_relation_uq').on(t.agencyId, t.caseId, t.taskId),
    uniqueIndex('sales_case_tasks_task_uq').on(t.agencyId, t.taskId),
    foreignKey({
      columns: [t.agencyId, t.caseId],
      foreignColumns: [salesCases.agencyId, salesCases.id],
    }),
    foreignKey({ columns: [t.agencyId, t.taskId], foreignColumns: [tasks.agencyId, tasks.id] }),
    check('sales_case_tasks_purpose', sql`${t.purpose} IN ('ACTIVE_CONTACT','NEXT_CYCLE')`),
  ],
);
export const salesCaseHistory = sqliteTable(
  'sales_case_history',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    caseId: text('case_id').notNull(),
    caseVersion: integer('case_version').notNull(),
    eventCode: text('event_code').notNull(),
    taskId: text('task_id'),
    reasonCode: text('reason_code'),
    notes: text('notes'),
    actorUserId: text('actor_user_id').notNull(),
    actorMembershipId: text('actor_membership_id').notNull(),
    receiptId: text('receipt_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (t): SQLiteTableExtraConfigValue[] => [
    uniqueIndex('sales_case_history_event_uq').on(t.agencyId, t.caseId, t.caseVersion, t.eventCode),
    uniqueIndex('sales_case_history_receipt_uq').on(t.receiptId, t.caseId),
    foreignKey({
      columns: [t.agencyId, t.caseId],
      foreignColumns: [salesCases.agencyId, salesCases.id],
    }),
    foreignKey({ columns: [t.agencyId, t.taskId], foreignColumns: [tasks.agencyId, tasks.id] }),
    foreignKey({ columns: [t.receiptId], foreignColumns: [operationReceipts.id] }),
    foreignKey({
      columns: [t.agencyId, t.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
    }),
    foreignKey({ columns: [t.actorUserId], foreignColumns: [users.id] }),
    check('sales_case_history_version', sql`${t.caseVersion}>=1`),
    check(
      'sales_case_history_notes',
      sql`${t.notes} IS NULL OR length(${t.notes}) BETWEEN 1 AND 500`,
    ),
  ],
);

export const customerVehicles = sqliteTable(
  'customer_vehicles',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    customerId: text('customer_id').notNull(),
    detailsJson: text('details_json').notNull(),
    normalizedPlate: text('normalized_plate'),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('customer_vehicles_agency_customer_id_uq').on(
      table.agencyId,
      table.customerId,
      table.id,
    ),
    uniqueIndex('customer_vehicles_customer_plate_uq').on(
      table.agencyId,
      table.customerId,
      table.normalizedPlate,
    ),
    index('customer_vehicles_customer_page_idx').on(table.agencyId, table.customerId, table.id),
    check(
      'customer_vehicles_details_valid',
      sql`json_valid(${table.detailsJson}) AND json_type(${table.detailsJson})='object' AND (json_type(${table.detailsJson},'$.plate')='null' OR (json_type(${table.detailsJson},'$.plate')='text' AND length(trim(json_extract(${table.detailsJson},'$.plate'))) BETWEEN 2 AND 30))`,
    ),
    check(
      'customer_vehicles_plate_nonempty',
      sql`length(${table.normalizedPlate}) BETWEEN 2 AND 30`,
    ),
    check('customer_vehicles_status_valid', sql`${table.status} IN ('ACTIVE','INACTIVE')`),
    check('customer_vehicles_version_positive', sql`${table.version}>=1`),
    check('customer_vehicles_timestamps_ordered', sql`${table.updatedAt}>=${table.createdAt}`),
  ],
);
export const policyVehicleSnapshots = sqliteTable(
  'policy_vehicle_snapshots',
  {
    policyId: text('policy_id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    customerId: text('customer_id').notNull(),
    vehicleId: text('vehicle_id').notNull(),
    vehicleVersion: integer('vehicle_version').notNull(),
    detailsJson: text('details_json').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    foreignKey({
      columns: [table.agencyId, table.policyId],
      foreignColumns: [policies.agencyId, policies.id],
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.customerId, table.vehicleId],
      foreignColumns: [customerVehicles.agencyId, customerVehicles.customerId, customerVehicles.id],
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    index('policy_vehicle_snapshots_vehicle_idx').on(
      table.agencyId,
      table.customerId,
      table.vehicleId,
    ),
    check(
      'policy_vehicle_snapshots_details_valid',
      sql`json_valid(${table.detailsJson}) AND json_type(${table.detailsJson})='object'`,
    ),
    check('policy_vehicle_snapshots_version_positive', sql`${table.vehicleVersion}>=1`),
    check(
      'policy_vehicle_snapshots_timestamps_ordered',
      sql`${table.updatedAt}>=${table.createdAt}`,
    ),
  ],
);

export const agencies = sqliteTable(
  'agencies',
  {
    id: text('id').primaryKey(),
    status: text('status', { enum: ['PROVISIONING', 'ACTIVE'] }).notNull(),
    bootstrapCompletedAt: text('bootstrap_completed_at'),
    activatedAt: text('activated_at'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('agencies_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('agencies_status_valid', sql`${table.status} IN ('PROVISIONING', 'ACTIVE')`),
    check('agencies_version_positive', sql`${table.version} >= 1`),
    check('agencies_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    check(
      'agencies_lifecycle_consistent',
      sql`(${table.status} = 'PROVISIONING' AND ${table.bootstrapCompletedAt} IS NULL AND ${table.activatedAt} IS NULL)
          OR (${table.status} = 'ACTIVE' AND ${table.bootstrapCompletedAt} IS NOT NULL AND ${table.activatedAt} IS NOT NULL)`,
    ),
  ],
);

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    displayName: text('display_name'),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('INACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('users_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('users_status_valid', sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check('users_version_positive', sql`${table.version} >= 1`),
    check('users_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    index('users_status_idx').on(table.status),
  ],
);

export const authIdentities = sqliteTable(
  'auth_identities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    verifiedEmail: text('verified_email').notNull(),
    emailProvenance: text('email_provenance', { enum: ['LEGACY_EXTERNAL', 'OWNER_PROVISIONED'] })
      .notNull()
      .default('LEGACY_EXTERNAL'),
    status: text('status', { enum: ['ACTIVE', 'REVOKED'] })
      .notNull()
      .default('ACTIVE'),
    boundAt: text('bound_at').notNull().default(utcNow),
    revokedAt: text('revoked_at'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('auth_identities_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('auth_identities_issuer_nonempty', sql`length(trim(${table.issuer})) > 0`),
    check('auth_identities_subject_nonempty', sql`length(trim(${table.subject})) > 0`),
    check(
      'auth_identities_verified_email_shape',
      sql`length(trim(${table.verifiedEmail})) > 3 AND instr(${table.verifiedEmail}, '@') > 1`,
    ),
    check('auth_identities_status_valid', sql`${table.status} IN ('ACTIVE', 'REVOKED')`),
    check('auth_identities_version_positive', sql`${table.version} >= 1`),
    check('auth_identities_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    check(
      'auth_identities_lifecycle_consistent',
      sql`(${table.status} = 'ACTIVE' AND ${table.revokedAt} IS NULL)
          OR (${table.status} = 'REVOKED' AND ${table.revokedAt} IS NOT NULL)`,
    ),
    uniqueIndex('auth_identities_issuer_subject_uq').on(table.issuer, table.subject),
    index('auth_identities_user_status_idx').on(table.userId, table.status),
  ],
);

export const agencyMemberships = sqliteTable(
  'agency_memberships',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    type: text('type', { enum: ['OWNER', 'MEMBER'] }).notNull(),
    status: text('status', { enum: ['INVITED', 'ACTIVE', 'SUSPENDED', 'INACTIVE'] }).notNull(),
    permissionVersion: integer('permission_version').notNull().default(1),
    version: integer('version').notNull().default(1),
    invitationEmail: text('invitation_email').notNull(),
    invitationExpiresAt: text('invitation_expires_at').notNull(),
    invitationRenewedAt: text('invitation_renewed_at'),
    activatedAt: text('activated_at'),
    suspendedAt: text('suspended_at'),
    inactivatedAt: text('inactivated_at'),
    lastOperationId: text('last_operation_id'),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('agency_memberships_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('agency_memberships_type_valid', sql`${table.type} IN ('OWNER', 'MEMBER')`),
    check(
      'agency_memberships_status_valid',
      sql`${table.status} IN ('INVITED', 'ACTIVE', 'SUSPENDED', 'INACTIVE')`,
    ),
    check('agency_memberships_version_positive', sql`${table.version} >= 1`),
    check('agency_memberships_permission_version_positive', sql`${table.permissionVersion} >= 1`),
    check(
      'agency_memberships_invitation_email_shape',
      sql`length(trim(${table.invitationEmail})) > 3 AND instr(${table.invitationEmail}, '@') > 1`,
    ),
    check(
      'agency_memberships_invitation_expiry_ordered',
      sql`${table.invitationExpiresAt} > ${table.createdAt}`,
    ),
    check('agency_memberships_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    check(
      'agency_memberships_lifecycle_consistent',
      sql`(${table.status} = 'INVITED')
          OR (${table.status} = 'ACTIVE' AND ${table.activatedAt} IS NOT NULL)
          OR (${table.status} = 'SUSPENDED' AND ${table.activatedAt} IS NOT NULL AND ${table.suspendedAt} IS NOT NULL)
          OR (${table.status} = 'INACTIVE' AND ${table.inactivatedAt} IS NOT NULL)`,
    ),
    uniqueIndex('agency_memberships_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('agency_memberships_agency_user_uq').on(table.agencyId, table.userId),
    index('agency_memberships_owner_lookup_idx').on(table.agencyId, table.type, table.status),
    index('agency_memberships_user_status_idx').on(table.userId, table.status),
  ],
);

// F-27: credentials do not replace tenant membership or permission authority.
export const localCredentials = sqliteTable(
  'local_credentials',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'restrict' }),
    identityId: text('identity_id')
      .notNull()
      .references(() => authIdentities.id, { onDelete: 'restrict' }),
    loginEmail: text('login_email').notNull(),
    verifier: text('verifier').notNull(),
    credentialVersion: integer('credential_version').notNull().default(1),
    mustChangePassword: integer('must_change_password').notNull().default(1),
    temporaryExpiresAt: integer('temporary_expires_at'),
    loginEnabled: integer('login_enabled').notNull().default(1),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('local_credentials_email_uq').on(t.loginEmail),
    uniqueIndex('local_credentials_identity_uq').on(t.identityId),
    check('local_credentials_version_positive', sql`${t.credentialVersion} >= 1`),
    check(
      'local_credentials_flags',
      sql`${t.mustChangePassword} IN (0,1) AND ${t.loginEnabled} IN (0,1)`,
    ),
    check(
      'local_credentials_temporary_state',
      sql`(${t.mustChangePassword}=1 AND ${t.temporaryExpiresAt} IS NOT NULL) OR (${t.mustChangePassword}=0 AND ${t.temporaryExpiresAt} IS NULL)`,
    ),
    check(
      'local_credentials_email_canonical',
      sql`${t.loginEmail}=lower(trim(${t.loginEmail})) AND length(${t.loginEmail}) BETWEEN 5 AND 254 AND instr(${t.loginEmail},'@')>1`,
    ),
  ],
);

export const localSessions = sqliteTable(
  'local_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    identityId: text('identity_id')
      .notNull()
      .references(() => authIdentities.id, { onDelete: 'restrict' }),
    membershipId: text('membership_id')
      .notNull()
      .references(() => agencyMemberships.id, { onDelete: 'restrict' }),
    credentialVersion: integer('credential_version').notNull(),
    permissionVersion: integer('permission_version').notNull(),
    kind: text('kind', { enum: ['ACTIVATION', 'NORMAL'] }).notNull(),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    recentPasswordAt: integer('recent_password_at'),
    revokedAt: integer('revoked_at'),
  },
  (t) => [
    index('local_sessions_user_idx').on(t.userId),
    check(
      'local_sessions_hash_shape',
      sql`length(${t.tokenHash})=64 AND ${t.tokenHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check('local_sessions_kind', sql`${t.kind} IN ('ACTIVATION','NORMAL')`),
    check('local_sessions_versions', sql`${t.credentialVersion}>0 AND ${t.permissionVersion}>0`),
    check(
      'local_sessions_lifetime',
      sql`${t.expiresAt}>${t.createdAt} AND ${t.expiresAt}<=${t.createdAt}+43200000 AND ${t.lastSeenAt}>=${t.createdAt} AND ${t.lastSeenAt}<${t.expiresAt}`,
    ),
    check(
      'local_sessions_restricted',
      sql`${t.kind}='NORMAL' OR (${t.recentPasswordAt} IS NULL AND ${t.expiresAt}<=${t.createdAt}+900000)`,
    ),
  ],
);

export const credentialOperationReceipts = sqliteTable(
  'credential_operation_receipts',
  {
    id: text('id').primaryKey(),
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => users.id),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id),
    operationKey: text('operation_key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    actorMembershipId: text('actor_membership_id'),
    safeResponseJson: text('safe_response_json'),
    effectAuditId: text('effect_audit_id'),
    grantId: text('grant_id'),
    targetUserId: text('target_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('credential_operation_receipts_key_uq').on(
      t.actorUserId,
      t.agencyId,
      t.operationKey,
    ),
  ],
);

export const membershipPermissions = sqliteTable(
  'membership_permissions',
  {
    id: text('id').primaryKey(),
    membershipId: text('membership_id')
      .notNull()
      .references(() => agencyMemberships.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    permissionCode: text('permission_code').notNull(),
    financeApproved: integer('finance_approved').notNull().default(0),
    scope: text('scope', { enum: ['UNSCOPED', 'ASSIGNED', 'AGENCY'] }).notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('membership_permissions_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('membership_permissions_code_nonempty', sql`length(trim(${table.permissionCode})) > 0`),
    check(
      'membership_permissions_scope_valid',
      sql`${table.scope} IN ('UNSCOPED', 'ASSIGNED', 'AGENCY')`,
    ),
    check(
      'membership_permissions_timestamps_ordered',
      sql`${table.updatedAt} >= ${table.createdAt}`,
    ),
    uniqueIndex('membership_permissions_membership_code_uq').on(
      table.membershipId,
      table.permissionCode,
    ),
    index('membership_permissions_membership_idx').on(table.membershipId),
  ],
);

export const d1CasAssertions = sqliteTable(
  'd1_cas_assertions',
  {
    id: text('id').primaryKey(),
    expected: integer('expected').notNull(),
    actual: integer('actual').notNull(),
    failureCode: text('failure_code').notNull().default('OPTIMISTIC_CONCURRENCY_CONFLICT'),
  },
  (table) => [
    check('d1_cas_assertions_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('d1_cas_assertions_failure_code_nonempty', sql`length(trim(${table.failureCode})) > 0`),
  ],
);

export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    actorMembershipId: text('actor_membership_id')
      .notNull()
      .references(() => agencyMemberships.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    correlationId: text('correlation_id').notNull(),
    idempotencyKey: text('idempotency_key'),
    outcome: text('outcome', { enum: ['SUCCESS', 'FAILURE'] }).notNull(),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [
    check('audit_events_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('audit_events_action_nonempty', sql`length(trim(${table.action})) > 0`),
    check('audit_events_target_type_nonempty', sql`length(trim(${table.targetType})) > 0`),
    check('audit_events_target_id_nonempty', sql`length(trim(${table.targetId})) > 0`),
    check('audit_events_correlation_id_nonempty', sql`length(trim(${table.correlationId})) > 0`),
    check('audit_events_outcome_valid', sql`${table.outcome} IN ('SUCCESS', 'FAILURE')`),
    index('audit_events_agency_created_idx').on(table.agencyId, table.createdAt),
    index('audit_events_actor_created_idx').on(table.actorMembershipId, table.createdAt),
    index('audit_events_target_idx').on(table.targetType, table.targetId),
    index('audit_events_correlation_idx').on(table.correlationId),
  ],
);

export const operationReceipts = sqliteTable(
  'operation_receipts',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    actorMembershipId: text('actor_membership_id')
      .notNull()
      .references(() => agencyMemberships.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    action: text('action').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadFingerprint: text('payload_fingerprint').notNull(),
    status: text('status', { enum: ['IN_PROGRESS', 'COMPLETED', 'FAILED'] }).notNull(),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('operation_receipts_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('operation_receipts_action_nonempty', sql`length(trim(${table.action})) > 0`),
    check('operation_receipts_key_nonempty', sql`length(trim(${table.idempotencyKey})) > 0`),
    check(
      'operation_receipts_fingerprint_nonempty',
      sql`length(trim(${table.payloadFingerprint})) > 0`,
    ),
    check(
      'operation_receipts_status_valid',
      sql`${table.status} IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')`,
    ),
    check('operation_receipts_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    uniqueIndex('operation_receipts_idem_uq').on(
      table.agencyId,
      table.actorUserId,
      table.actorMembershipId,
      table.idempotencyKey,
    ),
    index('operation_receipts_agency_idx').on(table.agencyId),
  ],
);

export const sensitiveActionGrants = sqliteTable(
  'sensitive_action_grants',
  {
    id: text('id').primaryKey(),
    evidenceHash: text('evidence_hash').notNull(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    actorMembershipId: text('actor_membership_id')
      .notNull()
      .references(() => agencyMemberships.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    action: text('action').notNull(),
    payloadHash: text('payload_hash').notNull(),
    targetIdsJson: text('target_ids_json').notNull(),
    expectedTargetVersion: integer('expected_target_version'),
    permissionVersion: integer('permission_version').notNull(),
    assurance: text('assurance', { enum: ['SECURE_GRANT'] })
      .notNull()
      .default('SECURE_GRANT'),
    status: text('status', { enum: ['ISSUED', 'CONSUMED', 'REVOKED'] })
      .notNull()
      .default('ISSUED'),
    issuedAt: text('issued_at').notNull().default(utcNow),
    expiresAt: text('expires_at').notNull(),
    consumedAt: text('consumed_at'),
    revokedAt: text('revoked_at'),
    consumedOperationId: text('consumed_operation_id'),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('sensitive_action_grants_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('sensitive_action_grants_evidence_shape', sql`length(${table.evidenceHash}) = 64`),
    check('sensitive_action_grants_action_nonempty', sql`length(trim(${table.action})) > 0`),
    check('sensitive_action_grants_payload_shape', sql`length(${table.payloadHash}) = 64`),
    check(
      'sensitive_action_grants_permission_version_positive',
      sql`${table.permissionVersion} > 0`,
    ),
    check('sensitive_action_grants_assurance_valid', sql`${table.assurance} = 'SECURE_GRANT'`),
    check(
      'sensitive_action_grants_status_valid',
      sql`${table.status} IN ('ISSUED', 'CONSUMED', 'REVOKED')`,
    ),
    check('sensitive_action_grants_expiry_ordered', sql`${table.expiresAt} > ${table.issuedAt}`),
    check(
      'sensitive_action_grants_ttl_valid',
      sql`(strftime('%s', ${table.expiresAt}) - strftime('%s', ${table.issuedAt})) <= 180 AND (strftime('%s', ${table.expiresAt}) - strftime('%s', ${table.issuedAt})) >= 1`,
    ),
    check(
      'sensitive_action_grants_timestamps_ordered',
      sql`${table.updatedAt} >= ${table.createdAt}`,
    ),
    check(
      'sensitive_action_grants_lifecycle_consistent',
      sql`(${table.status} = 'ISSUED' AND ${table.consumedAt} IS NULL AND ${table.revokedAt} IS NULL AND ${table.consumedOperationId} IS NULL)
          OR (${table.status} = 'CONSUMED' AND ${table.consumedAt} IS NOT NULL AND ${table.revokedAt} IS NULL)
          OR (${table.status} = 'REVOKED' AND ${table.revokedAt} IS NOT NULL)`,
    ),
    uniqueIndex('sensitive_action_grants_evidence_uq').on(table.evidenceHash),
    index('sensitive_action_grants_lookup_idx').on(
      table.agencyId,
      table.actorMembershipId,
      table.action,
      table.status,
    ),
  ],
);

export const customers = sqliteTable(
  'customers',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    type: text('type', { enum: ['INDIVIDUAL', 'COMPANY'] }).notNull(),
    displayName: text('display_name').notNull(),
    firstName: text('first_name'),
    lastName: text('last_name'),
    companyTitle: text('company_title'),
    birthDate: text('birth_date'),
    occupation: text('occupation'),
    occupationSearchKey: text('occupation_search_key'),
    referenceMembershipId: text('reference_membership_id'),
    referenceName: text('reference_name'),
    referenceSearchKey: text('reference_search_key'),
    email: text('email'),
    phone: text('phone'),
    address: text('address'),
    assigneeMembershipId: text('assignee_membership_id').notNull(),
    archivedAt: text('archived_at'),
    archivedByMembershipId: text('archived_by_membership_id'),
    archiveReasonCode: text('archive_reason_code'),
    identityType: text('identity_type', { enum: ['TCKN', 'VKN'] }),
    identityCiphertext: text('identity_ciphertext'),
    identityIv: text('identity_iv'),
    identityTag: text('identity_tag'),
    identitySearchHash: text('identity_search_hash'),
    identityKeyVersion: integer('identity_key_version'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('customers_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('customers_type_valid', sql`${table.type} IN ('INDIVIDUAL', 'COMPANY')`),
    check('customers_display_name_nonempty', sql`length(trim(${table.displayName})) > 0`),
    check('customers_version_positive', sql`${table.version} >= 1`),
    check('customers_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    check(
      'customers_type_fields_valid',
      sql`(${table.type} = 'INDIVIDUAL' AND ${table.companyTitle} IS NULL)
          OR (${table.type} = 'COMPANY' AND ${table.firstName} IS NULL AND ${table.lastName} IS NULL)`,
    ),
    check(
      'customers_email_shape',
      sql`${table.email} IS NULL OR (length(trim(${table.email})) > 3 AND instr(${table.email}, '@') > 1)`,
    ),
    check('customers_phone_shape', sql`${table.phone} IS NULL OR length(trim(${table.phone})) > 0`),
    foreignKey({
      columns: [table.agencyId, table.assigneeMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'customers_agency_assignee_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('customers_agency_id_id_uq').on(table.agencyId, table.id),
    index('customers_agency_type_idx').on(table.agencyId, table.type),
    index('customers_agency_birth_date_idx').on(table.agencyId, table.type, table.birthDate),
    index('customers_agency_occupation_idx').on(table.agencyId, table.occupationSearchKey),
    index('customers_agency_reference_idx').on(table.agencyId, table.referenceMembershipId),
    index('customers_agency_reference_search_idx').on(table.agencyId, table.referenceSearchKey),
    index('customers_agency_assignee_idx').on(table.agencyId, table.assigneeMembershipId),
    index('customers_agency_created_idx').on(table.agencyId, table.createdAt),
    index('customers_agency_display_name_idx').on(table.agencyId, table.displayName),
    index('customers_agency_identity_search_hash_idx').on(table.agencyId, table.identitySearchHash),
  ],
);

export const companyContacts = sqliteTable(
  'company_contacts',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    customerId: text('customer_id').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    role: text('role'),
    email: text('email'),
    phone: text('phone'),
    isPrimary: integer('is_primary').notNull().default(0),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('company_contacts_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('company_contacts_first_name_nonempty', sql`length(trim(${table.firstName})) > 0`),
    check('company_contacts_last_name_nonempty', sql`length(trim(${table.lastName})) > 0`),
    check('company_contacts_is_primary_valid', sql`${table.isPrimary} IN (0, 1)`),
    check('company_contacts_status_valid', sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check('company_contacts_version_positive', sql`${table.version} >= 1`),
    check('company_contacts_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    check(
      'company_contacts_email_shape',
      sql`${table.email} IS NULL OR (length(trim(${table.email})) > 3 AND instr(${table.email}, '@') > 1)`,
    ),
    check(
      'company_contacts_phone_shape',
      sql`${table.phone} IS NULL OR length(trim(${table.phone})) > 0`,
    ),
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
      name: 'company_contacts_agency_customer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('company_contacts_active_primary_uq')
      .on(table.agencyId, table.customerId)
      .where(sql`${table.isPrimary} = 1 AND ${table.status} = 'ACTIVE'`),
    index('company_contacts_agency_customer_idx').on(table.agencyId, table.customerId),
    index('company_contacts_customer_status_idx').on(table.customerId, table.status),
  ],
);

export const externalCustomerReferences = sqliteTable(
  'external_customer_references',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    customerId: text('customer_id').notNull(),
    sourceNamespace: text('source_namespace').notNull(),
    externalKey: text('external_key').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('ext_cust_refs_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'ext_cust_refs_source_namespace_nonempty',
      sql`length(trim(${table.sourceNamespace})) > 0`,
    ),
    check('ext_cust_refs_external_key_nonempty', sql`length(trim(${table.externalKey})) > 0`),
    check('ext_cust_refs_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
      name: 'ext_cust_refs_agency_customer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('ext_cust_refs_agency_source_key_uq').on(
      table.agencyId,
      table.sourceNamespace,
      table.externalKey,
    ),
    index('ext_cust_refs_agency_customer_idx').on(table.agencyId, table.customerId),
    index('ext_cust_refs_agency_source_key_idx').on(
      table.agencyId,
      table.sourceNamespace,
      table.externalKey,
    ),
  ],
);

export const insurers = sqliteTable(
  'insurers',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('insurers_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('insurers_code_nonempty', sql`length(trim(${table.code})) > 0`),
    check('insurers_name_nonempty', sql`length(trim(${table.name})) > 0`),
    check('insurers_status_valid', sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check('insurers_version_positive', sql`${table.version} >= 1`),
    check('insurers_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    uniqueIndex('insurers_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('insurers_agency_code_uq').on(table.agencyId, table.code),
    index('insurers_agency_status_idx').on(table.agencyId, table.status),
  ],
);

export const insuranceBranches = sqliteTable(
  'insurance_branches',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    dataClassification: text('data_classification', { enum: ['GENERAL', 'HEALTH'] })
      .notNull()
      .default('GENERAL'),
    supportsVehicleDetails: integer('supports_vehicle_details', { mode: 'boolean' })
      .notNull()
      .default(false),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('insurance_branches_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('insurance_branches_code_nonempty', sql`length(trim(${table.code})) > 0`),
    check('insurance_branches_name_nonempty', sql`length(trim(${table.name})) > 0`),
    check(
      'insurance_branches_data_classification_valid',
      sql`${table.dataClassification} IN ('GENERAL', 'HEALTH')`,
    ),
    check('insurance_branches_status_valid', sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check('insurance_branches_version_positive', sql`${table.version} >= 1`),
    check('insurance_branches_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    uniqueIndex('insurance_branches_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('insurance_branches_agency_code_uq').on(table.agencyId, table.code),
    index('insurance_branches_agency_status_idx').on(table.agencyId, table.status),
  ],
);

export const insuranceProducts = sqliteTable(
  'insurance_products',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    insurerId: text('insurer_id').notNull(),
    branchId: text('branch_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('insurance_products_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('insurance_products_code_nonempty', sql`length(trim(${table.code})) > 0`),
    check('insurance_products_name_nonempty', sql`length(trim(${table.name})) > 0`),
    check('insurance_products_status_valid', sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check('insurance_products_version_positive', sql`${table.version} >= 1`),
    check('insurance_products_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    foreignKey({
      columns: [table.agencyId, table.insurerId],
      foreignColumns: [insurers.agencyId, insurers.id],
      name: 'insurance_products_agency_insurer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.branchId],
      foreignColumns: [insuranceBranches.agencyId, insuranceBranches.id],
      name: 'insurance_products_agency_branch_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('insurance_products_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('insurance_products_policy_relation_uq').on(
      table.agencyId,
      table.id,
      table.insurerId,
      table.branchId,
    ),
    uniqueIndex('insurance_products_agency_code_uq').on(table.agencyId, table.code),
    index('insurance_products_agency_insurer_idx').on(table.agencyId, table.insurerId),
    index('insurance_products_agency_branch_idx').on(table.agencyId, table.branchId),
    index('insurance_products_agency_status_idx').on(table.agencyId, table.status),
  ],
);

export const paymentMethods = sqliteTable(
  'payment_methods',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    supportsInstallments: integer('supports_installments').notNull().default(0),
    maxInstallments: integer('max_installments').notNull().default(12),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('payment_methods_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('payment_methods_code_nonempty', sql`length(trim(${table.code})) > 0`),
    check('payment_methods_name_nonempty', sql`length(trim(${table.name})) > 0`),
    check(
      'payment_methods_supports_installments_valid',
      sql`${table.supportsInstallments} IN (0, 1)`,
    ),
    check(
      'payment_methods_max_installments_range',
      sql`${table.maxInstallments} >= 2 AND ${table.maxInstallments} <= 36`,
    ),
    check('payment_methods_status_valid', sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check('payment_methods_version_positive', sql`${table.version} >= 1`),
    check('payment_methods_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    uniqueIndex('payment_methods_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('payment_methods_agency_code_uq').on(table.agencyId, table.code),
    index('payment_methods_agency_status_idx').on(table.agencyId, table.status),
  ],
);

export const lossReasons = sqliteTable(
  'loss_reasons',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('loss_reasons_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('loss_reasons_code_nonempty', sql`length(trim(${table.code})) > 0`),
    check('loss_reasons_name_nonempty', sql`length(trim(${table.name})) > 0`),
    check('loss_reasons_status_valid', sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check('loss_reasons_version_positive', sql`${table.version} >= 1`),
    check('loss_reasons_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    uniqueIndex('loss_reasons_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('loss_reasons_agency_code_uq').on(table.agencyId, table.code),
    index('loss_reasons_agency_status_idx').on(table.agencyId, table.status),
  ],
);

export const agencySettings = sqliteTable(
  'agency_settings',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    defaultInsurerId: text('default_insurer_id'),
    timezone: text('timezone').notNull().default('Europe/Istanbul'),
    renewalWindowDays: integer('renewal_window_days').notNull().default(30),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('agency_settings_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('agency_settings_timezone_nonempty', sql`length(trim(${table.timezone})) > 0`),
    check(
      'agency_settings_renewal_window_days_range',
      sql`${table.renewalWindowDays} >= 1 AND ${table.renewalWindowDays} <= 120`,
    ),
    check('agency_settings_version_positive', sql`${table.version} >= 1`),
    check('agency_settings_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    foreignKey({
      columns: [table.agencyId, table.defaultInsurerId],
      foreignColumns: [insurers.agencyId, insurers.id],
      name: 'agency_settings_agency_default_insurer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('agency_settings_agency_id_uq').on(table.agencyId),
    index('agency_settings_default_insurer_idx').on(table.agencyId, table.defaultInsurerId),
  ],
);

export const policies = sqliteTable(
  'policies',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    customerId: text('customer_id').notNull(),
    insurerId: text('insurer_id').notNull(),
    productId: text('product_id').notNull(),
    branchId: text('branch_id').notNull(),
    paymentMethodId: text('payment_method_id').notNull(),
    assigneeMembershipId: text('assignee_membership_id').notNull(),
    policyNumber: text('policy_number').notNull(),
    normalizedPolicyNumber: text('normalized_policy_number').notNull(),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    grossPremiumMinor: integer('gross_premium_minor').notNull(),
    currency: text('currency').notNull(),
    installmentCount: integer('installment_count'),
    singleInstallmentCount: integer('single_installment_count'),
    status: text('status', { enum: ['ACTIVE', 'CANCELLED', 'VOIDED'] })
      .notNull()
      .default('ACTIVE'),
    identityVariant: integer('identity_variant').notNull().default(0),
    identityVariantReason: text('identity_variant_reason'),
    archivedAt: text('archived_at'),
    archivedByMembershipId: text('archived_by_membership_id'),
    archiveReason: text('archive_reason'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('policies_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('policies_number_nonempty', sql`length(trim(${table.policyNumber})) > 0`),
    check('policies_normalized_number_nonempty', sql`length(${table.normalizedPolicyNumber}) > 0`),
    check(
      'policies_date_shape',
      sql`${table.startDate} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND ${table.endDate} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
    ),
    check('policies_period_ordered', sql`${table.startDate} <= ${table.endDate}`),
    check(
      'policies_premium_safe',
      sql`${table.grossPremiumMinor} >= 0 AND ${table.grossPremiumMinor} <= 9007199254740991`,
    ),
    check(
      'policies_currency_shape',
      sql`length(${table.currency}) = 3 AND ${table.currency} = upper(${table.currency})`,
    ),
    check('policies_status_valid', sql`${table.status} IN ('ACTIVE', 'CANCELLED', 'VOIDED')`),
    check('policies_identity_variant_nonnegative', sql`${table.identityVariant} >= 0`),
    check(
      'policies_identity_variant_reason_consistent',
      sql`(${table.identityVariant} = 0 AND ${table.identityVariantReason} IS NULL) OR (${table.identityVariant} > 0 AND length(trim(${table.identityVariantReason})) >= 3)`,
    ),
    check(
      'policies_single_installment',
      sql`${table.singleInstallmentCount} IS NULL OR (${table.singleInstallmentCount} = 1 AND ${table.installmentCount} IS NULL)`,
    ),
    check(
      'policies_installment_range',
      sql`${table.installmentCount} IS NULL OR (${table.installmentCount} >= 2 AND ${table.installmentCount} <= 36)`,
    ),
    check(
      'policies_archive_consistent',
      sql`(${table.archivedAt} IS NULL AND ${table.archivedByMembershipId} IS NULL AND ${table.archiveReason} IS NULL) OR (${table.archivedAt} IS NOT NULL AND ${table.archivedByMembershipId} IS NOT NULL AND length(trim(${table.archiveReason})) > 0)`,
    ),
    check('policies_version_positive', sql`${table.version} >= 1`),
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
      name: 'policies_agency_customer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.insurerId],
      foreignColumns: [insurers.agencyId, insurers.id],
      name: 'policies_agency_insurer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.branchId],
      foreignColumns: [insuranceBranches.agencyId, insuranceBranches.id],
      name: 'policies_agency_branch_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.paymentMethodId],
      foreignColumns: [paymentMethods.agencyId, paymentMethods.id],
      name: 'policies_agency_payment_method_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.assigneeMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'policies_agency_assignee_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.archivedByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'policies_agency_archived_by_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.productId, table.insurerId, table.branchId],
      foreignColumns: [
        insuranceProducts.agencyId,
        insuranceProducts.id,
        insuranceProducts.insurerId,
        insuranceProducts.branchId,
      ],
      name: 'policies_product_relation_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('policies_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('policies_candidate_uq').on(
      table.agencyId,
      table.insurerId,
      table.normalizedPolicyNumber,
      table.endDate,
      table.identityVariant,
    ),
    index('policies_agency_end_id_idx').on(table.agencyId, table.endDate, table.id),
    index('policies_agency_customer_end_idx').on(table.agencyId, table.customerId, table.endDate),
    index('policies_agency_assignee_idx').on(table.agencyId, table.assigneeMembershipId),
  ],
);

export const policyParties = sqliteTable(
  'policy_parties',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    policyId: text('policy_id').notNull(),
    customerId: text('customer_id').notNull(),
    role: text('role', { enum: ['INSURED', 'BENEFICIARY'] }).notNull(),
    status: text('status', { enum: ['ACTIVE', 'INACTIVE'] })
      .notNull()
      .default('ACTIVE'),
    version: integer('version').notNull().default(1),
    deactivatedAt: text('deactivated_at'),
    deactivatedByMembershipId: text('deactivated_by_membership_id'),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('policy_parties_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('policy_parties_role_valid', sql`${table.role} IN ('INSURED', 'BENEFICIARY')`),
    check('policy_parties_status_valid', sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check('policy_parties_version_positive', sql`${table.version} >= 1`),
    check(
      'policy_parties_lifecycle_consistent',
      sql`(${table.status}='ACTIVE' AND ${table.deactivatedAt} IS NULL AND ${table.deactivatedByMembershipId} IS NULL) OR (${table.status}='INACTIVE' AND ${table.deactivatedAt} IS NOT NULL AND ${table.deactivatedByMembershipId} IS NOT NULL)`,
    ),
    foreignKey({
      columns: [table.agencyId, table.policyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'policy_parties_agency_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
      name: 'policy_parties_agency_customer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.deactivatedByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'policy_parties_agency_deactivated_by_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('policy_parties_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('policy_parties_active_relation_uq')
      .on(table.agencyId, table.policyId, table.customerId, table.role)
      .where(sql`${table.status}='ACTIVE'`),
    index('policy_parties_policy_idx').on(table.agencyId, table.policyId, table.status),
  ],
);

export const policyAmendments = sqliteTable(
  'policy_amendments',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    policyId: text('policy_id').notNull(),
    externalReference: text('external_reference').notNull(),
    effectiveDate: text('effective_date').notNull(),
    description: text('description').notNull(),
    premiumDifferenceMinor: integer('premium_difference_minor'),
    currency: text('currency'),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [
    check('policy_amendments_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'policy_amendments_external_reference_nonempty',
      sql`length(trim(${table.externalReference})) > 0`,
    ),
    check('policy_amendments_description_nonempty', sql`length(trim(${table.description})) > 0`),
    check(
      'policy_amendments_date_shape',
      sql`${table.effectiveDate} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
    ),
    check(
      'policy_amendments_premium_safe',
      sql`${table.premiumDifferenceMinor} IS NULL OR (${table.premiumDifferenceMinor} >= -9007199254740991 AND ${table.premiumDifferenceMinor} <= 9007199254740991)`,
    ),
    check(
      'policy_amendments_money_consistent',
      sql`(${table.premiumDifferenceMinor} IS NULL AND ${table.currency} IS NULL) OR (${table.premiumDifferenceMinor} IS NOT NULL AND length(${table.currency})=3 AND ${table.currency}=upper(${table.currency}))`,
    ),
    foreignKey({
      columns: [table.agencyId, table.policyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'policy_amendments_agency_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('policy_amendments_agency_id_id_uq').on(table.agencyId, table.id),
    index('policy_amendments_policy_date_idx').on(
      table.agencyId,
      table.policyId,
      table.effectiveDate,
    ),
  ],
);

export const policyExternalReferences = sqliteTable(
  'policy_external_references',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    policyId: text('policy_id').notNull(),
    sourceNamespace: text('source_namespace').notNull(),
    externalKey: text('external_key').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [
    check('policy_external_references_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'policy_external_references_namespace_nonempty',
      sql`length(trim(${table.sourceNamespace})) > 0`,
    ),
    check('policy_external_references_key_nonempty', sql`length(trim(${table.externalKey})) > 0`),
    foreignKey({
      columns: [table.agencyId, table.policyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'policy_external_references_agency_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('policy_external_references_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('policy_external_references_namespace_key_uq').on(
      table.agencyId,
      table.sourceNamespace,
      table.externalKey,
    ),
    index('policy_external_references_policy_idx').on(table.agencyId, table.policyId),
  ],
);

export const renewalOpportunities = sqliteTable(
  'renewal_opportunities',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    expiringPolicyId: text('expiring_policy_id').notNull(),
    assigneeMembershipId: text('assignee_membership_id'),
    state: text('state', {
      enum: [
        'CONTACT_PENDING',
        'CONTACTED',
        'QUOTE_PREPARING',
        'QUOTE_SENT',
        'AWAITING_RESPONSE',
        'WON',
        'LOST',
        'VOIDED',
      ],
    })
      .notNull()
      .default('CONTACT_PENDING'),
    lossReasonId: text('loss_reason_id'),
    lossReasonNotes: text('loss_reason_notes'),
    voidReasonCode: text('void_reason_code'),
    closedAt: text('closed_at'),
    closedByMembershipId: text('closed_by_membership_id'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('renewal_opportunities_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'renewal_opportunities_state_valid',
      sql`${table.state} IN ('CONTACT_PENDING','CONTACTED','QUOTE_PREPARING','QUOTE_SENT','AWAITING_RESPONSE','WON','LOST','VOIDED')`,
    ),
    check('renewal_opportunities_version_positive', sql`${table.version} >= 1`),
    check(
      'renewal_opportunities_timestamps_ordered',
      sql`${table.updatedAt} >= ${table.createdAt}`,
    ),
    check(
      'renewal_opportunities_terminal_fields_consistent',
      sql`(${table.state} IN ('WON','LOST','VOIDED') AND ${table.closedAt} IS NOT NULL AND ${table.closedByMembershipId} IS NOT NULL) OR (${table.state} NOT IN ('WON','LOST','VOIDED') AND ${table.closedAt} IS NULL AND ${table.closedByMembershipId} IS NULL)`,
    ),
    check(
      'renewal_opportunities_loss_reason_consistent',
      sql`(${table.state}='LOST' AND ${table.lossReasonId} IS NOT NULL) OR (${table.state}<>'LOST' AND ${table.lossReasonId} IS NULL AND ${table.lossReasonNotes} IS NULL)`,
    ),
    check(
      'renewal_opportunities_void_reason_consistent',
      sql`(${table.state}='VOIDED' AND ${table.voidReasonCode} IS NOT NULL AND length(trim(${table.voidReasonCode}))>0) OR (${table.state}<>'VOIDED' AND ${table.voidReasonCode} IS NULL)`,
    ),
    foreignKey({
      columns: [table.agencyId, table.expiringPolicyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'renewal_opportunities_agency_expiring_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.assigneeMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_opportunities_agency_assignee_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.lossReasonId],
      foreignColumns: [lossReasons.agencyId, lossReasons.id],
      name: 'renewal_opportunities_agency_loss_reason_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.closedByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_opportunities_agency_closed_by_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_opportunities_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('renewal_opportunities_expiring_policy_uq').on(
      table.agencyId,
      table.expiringPolicyId,
    ),
    index('renewal_opportunities_state_idx').on(table.agencyId, table.state, table.id),
    index('renewal_opportunities_assignee_state_idx').on(
      table.agencyId,
      table.assigneeMembershipId,
      table.state,
      table.id,
    ),
  ],
);

export const renewalStateHistory = sqliteTable(
  'renewal_state_history',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    renewalId: text('renewal_id').notNull(),
    fromState: text('from_state', {
      enum: [
        'CONTACT_PENDING',
        'CONTACTED',
        'QUOTE_PREPARING',
        'QUOTE_SENT',
        'AWAITING_RESPONSE',
        'WON',
        'LOST',
        'VOIDED',
      ],
    }),
    toState: text('to_state', {
      enum: [
        'CONTACT_PENDING',
        'CONTACTED',
        'QUOTE_PREPARING',
        'QUOTE_SENT',
        'AWAITING_RESPONSE',
        'WON',
        'LOST',
        'VOIDED',
      ],
    }).notNull(),
    actorKind: text('actor_kind', { enum: ['USER', 'SYSTEM'] }).notNull(),
    actorUserId: text('actor_user_id'),
    actorMembershipId: text('actor_membership_id'),
    reasonCode: text('reason_code').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
    lossReasonId: text('loss_reason_id'),
    lossReasonNotes: text('loss_reason_notes'),
    voidReasonCode: text('void_reason_code'),
  },
  (table) => [
    check('renewal_state_history_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'renewal_state_history_from_state_valid',
      sql`${table.fromState} IS NULL OR ${table.fromState} IN ('CONTACT_PENDING','CONTACTED','QUOTE_PREPARING','QUOTE_SENT','AWAITING_RESPONSE','WON','LOST','VOIDED')`,
    ),
    check(
      'renewal_state_history_to_state_valid',
      sql`${table.toState} IN ('CONTACT_PENDING','CONTACTED','QUOTE_PREPARING','QUOTE_SENT','AWAITING_RESPONSE','WON','LOST','VOIDED')`,
    ),
    check(
      'renewal_state_history_actor_consistent',
      sql`(${table.actorKind}='USER' AND ${table.actorUserId} IS NOT NULL AND ${table.actorMembershipId} IS NOT NULL) OR (${table.actorKind}='SYSTEM' AND ${table.actorUserId} IS NULL AND ${table.actorMembershipId} IS NULL)`,
    ),
    check('renewal_state_history_reason_nonempty', sql`length(trim(${table.reasonCode})) > 0`),
    foreignKey({
      columns: [table.agencyId, table.renewalId],
      foreignColumns: [renewalOpportunities.agencyId, renewalOpportunities.id],
      name: 'renewal_state_history_agency_renewal_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.actorUserId],
      foreignColumns: [users.id],
      name: 'renewal_state_history_actor_user_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_state_history_actor_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_state_history_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('renewal_state_history_initial_uq')
      .on(table.agencyId, table.renewalId)
      .where(sql`${table.fromState} IS NULL`),
    index('renewal_state_history_renewal_created_idx').on(
      table.agencyId,
      table.renewalId,
      table.createdAt,
      table.id,
    ),
  ],
);

export const renewalPolicyLinks = sqliteTable(
  'renewal_policy_links',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    renewalId: text('renewal_id').notNull(),
    newPolicyId: text('new_policy_id').notNull(),
    allocatedNewPremiumMinor: integer('allocated_new_premium_minor').notNull(),
    currency: text('currency').notNull(),
    status: text('status', { enum: ['ACTIVE', 'SUPERSEDED'] })
      .notNull()
      .default('ACTIVE'),
    supersedesLinkId: text('supersedes_link_id'),
    allocationOperationId: text('allocation_operation_id').notNull(),
    differentPolicyholderReasonCode: text('different_policyholder_reason_code'),
    createdByMembershipId: text('created_by_membership_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
    supersededAt: text('superseded_at'),
    supersededByMembershipId: text('superseded_by_membership_id'),
    supersedeReasonCode: text('supersede_reason_code'),
    supersededOperationId: text('superseded_operation_id'),
  },
  (table) => [
    check('renewal_policy_links_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'renewal_policy_links_allocation_safe',
      sql`${table.allocatedNewPremiumMinor} >= 0 AND ${table.allocatedNewPremiumMinor} <= 9007199254740991`,
    ),
    check(
      'renewal_policy_links_currency_shape',
      sql`length(${table.currency}) = 3 AND ${table.currency} = upper(${table.currency})`,
    ),
    check('renewal_policy_links_status_valid', sql`${table.status} IN ('ACTIVE','SUPERSEDED')`),
    check(
      'renewal_policy_links_supersession_consistent',
      sql`(${table.status}='ACTIVE' AND ${table.supersededAt} IS NULL AND ${table.supersededByMembershipId} IS NULL AND ${table.supersedeReasonCode} IS NULL AND ${table.supersededOperationId} IS NULL) OR (${table.status}='SUPERSEDED' AND ${table.supersededAt} IS NOT NULL AND ${table.supersededByMembershipId} IS NOT NULL AND ${table.supersededOperationId} IS NOT NULL AND ${table.supersedeReasonCode} IS NOT NULL AND length(trim(${table.supersedeReasonCode})) BETWEEN 3 AND 64 AND substr(${table.supersedeReasonCode},1,1) GLOB '[A-Z]' AND ${table.supersedeReasonCode} NOT GLOB '*[^A-Z0-9_]*')`,
    ),
    check(
      'renewal_policy_links_supersedes_not_self',
      sql`${table.supersedesLinkId} IS NULL OR ${table.supersedesLinkId} <> ${table.id}`,
    ),
    check(
      'renewal_policy_links_different_customer_reason_shape',
      sql`${table.differentPolicyholderReasonCode} IS NULL OR (${table.differentPolicyholderReasonCode} IS NOT NULL AND length(trim(${table.differentPolicyholderReasonCode})) BETWEEN 3 AND 64 AND substr(${table.differentPolicyholderReasonCode},1,1) GLOB '[A-Z]' AND ${table.differentPolicyholderReasonCode} NOT GLOB '*[^A-Z0-9_]*')`,
    ),
    foreignKey({
      columns: [table.agencyId, table.renewalId],
      foreignColumns: [renewalOpportunities.agencyId, renewalOpportunities.id],
      name: 'renewal_policy_links_agency_renewal_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.newPolicyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'renewal_policy_links_agency_new_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.createdByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_policy_links_created_by_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.supersededByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_policy_links_superseded_by_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.supersedesLinkId],
      foreignColumns: [table.agencyId, table.id],
      name: 'renewal_policy_links_supersedes_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.allocationOperationId],
      foreignColumns: [operationReceipts.id],
      name: 'renewal_policy_links_allocation_operation_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.supersededOperationId],
      foreignColumns: [operationReceipts.id],
      name: 'renewal_policy_links_superseded_operation_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_policy_links_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('renewal_policy_links_active_logical_uq')
      .on(table.agencyId, table.renewalId, table.newPolicyId)
      .where(sql`${table.status}='ACTIVE'`),
    index('renewal_policy_links_new_policy_idx').on(
      table.agencyId,
      table.newPolicyId,
      table.status,
    ),
    index('renewal_policy_links_renewal_idx').on(table.agencyId, table.renewalId, table.status),
    index('renewal_policy_links_operation_idx').on(table.agencyId, table.allocationOperationId),
    index('renewal_policy_links_superseded_operation_idx').on(
      table.agencyId,
      table.supersededOperationId,
    ),
  ],
);

export const tasks = sqliteTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    customerId: text('customer_id').notNull(),
    policyId: text('policy_id'),
    renewalId: text('renewal_id'),
    kind: text('kind', { enum: ['GENERAL', 'RENEWAL_FOLLOWUP'] }).notNull(),
    title: text('title').notNull(),
    dueAt: text('due_at').notNull(),
    assigneeMembershipId: text('assignee_membership_id'),
    status: text('status', { enum: ['OPEN', 'COMPLETED'] })
      .notNull()
      .default('OPEN'),
    completedAt: text('completed_at'),
    completedByMembershipId: text('completed_by_membership_id'),
    actorKind: text('actor_kind', { enum: ['USER', 'SYSTEM'] }).notNull(),
    createdByUserId: text('created_by_user_id'),
    createdByMembershipId: text('created_by_membership_id'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('tasks_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('tasks_title_nonempty', sql`length(trim(${table.title})) > 0`),
    check('tasks_kind_valid', sql`${table.kind} IN ('GENERAL','RENEWAL_FOLLOWUP')`),
    check('tasks_status_valid', sql`${table.status} IN ('OPEN','COMPLETED')`),
    check('tasks_version_positive', sql`${table.version} >= 1`),
    check('tasks_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    check(
      'tasks_kind_parent_consistent',
      sql`(${table.kind}='RENEWAL_FOLLOWUP' AND ${table.renewalId} IS NOT NULL AND ${table.policyId} IS NULL) OR (${table.kind}='GENERAL' AND ${table.renewalId} IS NULL)`,
    ),
    check(
      'tasks_completion_consistent',
      sql`(${table.status}='OPEN' AND ${table.completedAt} IS NULL AND ${table.completedByMembershipId} IS NULL) OR (${table.status}='COMPLETED' AND ${table.completedAt} IS NOT NULL AND ${table.completedByMembershipId} IS NOT NULL)`,
    ),
    check(
      'tasks_creator_consistent',
      sql`(${table.actorKind}='USER' AND ${table.createdByUserId} IS NOT NULL AND ${table.createdByMembershipId} IS NOT NULL) OR (${table.actorKind}='SYSTEM' AND ${table.createdByUserId} IS NULL AND ${table.createdByMembershipId} IS NULL)`,
    ),
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
      name: 'tasks_agency_customer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.policyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'tasks_agency_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.renewalId],
      foreignColumns: [renewalOpportunities.agencyId, renewalOpportunities.id],
      name: 'tasks_agency_renewal_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.assigneeMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'tasks_agency_assignee_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
      name: 'tasks_created_by_user_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.createdByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'tasks_created_by_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.completedByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'tasks_completed_by_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('tasks_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('tasks_open_renewal_followup_uq')
      .on(table.agencyId, table.renewalId)
      .where(sql`${table.kind}='RENEWAL_FOLLOWUP' AND ${table.status}='OPEN'`),
    index('tasks_today_lookup_idx').on(table.agencyId, table.status, table.dueAt, table.id),
    index('tasks_assignee_status_due_idx').on(
      table.agencyId,
      table.assigneeMembershipId,
      table.status,
      table.dueAt,
      table.id,
    ),
    index('tasks_customer_due_idx').on(table.agencyId, table.customerId, table.dueAt),
  ],
);

export const renewalGenerationCursors = sqliteTable(
  'renewal_generation_cursors',
  {
    agencyId: text('agency_id')
      .primaryKey()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    lastSuccessfulLocalDate: text('last_successful_local_date'),
    continuationJson: text('continuation_json'),
    lastAttemptOrder: integer('last_attempt_order').notNull().default(0),
    version: integer('version').notNull().default(1),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check(
      'renewal_generation_cursors_date_shape',
      sql`${table.lastSuccessfulLocalDate} IS NULL OR ${table.lastSuccessfulLocalDate} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
    ),
    check('renewal_generation_cursors_version_positive', sql`${table.version} >= 1`),
  ],
);

export const systemAuditEvents = sqliteTable(
  'system_audit_events',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    systemActorCode: text('system_actor_code').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    correlationId: text('correlation_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    outcome: text('outcome', { enum: ['SUCCESS', 'FAILURE'] }).notNull(),
    reasonCode: text('reason_code').notNull(),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [
    check('system_audit_events_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'system_audit_events_actor_code_nonempty',
      sql`length(trim(${table.systemActorCode})) > 0`,
    ),
    check('system_audit_events_action_nonempty', sql`length(trim(${table.action})) > 0`),
    check('system_audit_events_target_type_nonempty', sql`length(trim(${table.targetType})) > 0`),
    check('system_audit_events_target_id_nonempty', sql`length(trim(${table.targetId})) > 0`),
    check(
      'system_audit_events_correlation_id_nonempty',
      sql`length(trim(${table.correlationId})) > 0`,
    ),
    check('system_audit_events_key_nonempty', sql`length(trim(${table.idempotencyKey})) > 0`),
    check('system_audit_events_reason_nonempty', sql`length(trim(${table.reasonCode})) > 0`),
    check('system_audit_events_outcome_valid', sql`${table.outcome} IN ('SUCCESS','FAILURE')`),
    uniqueIndex('system_audit_events_idempotency_uq').on(
      table.agencyId,
      table.systemActorCode,
      table.action,
      table.idempotencyKey,
    ),
    index('system_audit_events_target_idx').on(table.agencyId, table.targetType, table.targetId),
    index('system_audit_events_created_idx').on(table.agencyId, table.createdAt),
  ],
);

export const renewalQuotes = sqliteTable(
  'renewal_quotes',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    renewalId: text('renewal_id').notNull(),
    status: text('status', {
      enum: ['DRAFT', 'READY', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED'],
    })
      .notNull()
      .default('DRAFT'),
    currentVersionId: text('current_version_id'),
    acceptedVersionId: text('accepted_version_id'),
    acceptedPolicyId: text('accepted_policy_id'),
    version: integer('version').notNull().default(1),
    createdByUserId: text('created_by_user_id').notNull(),
    createdByMembershipId: text('created_by_membership_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('renewal_quotes_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'renewal_quotes_status_valid',
      sql`${table.status} IN ('DRAFT','READY','SENT','ACCEPTED','REJECTED','EXPIRED')`,
    ),
    check('renewal_quotes_version_positive', sql`${table.version} >= 1`),
    check(
      'renewal_quotes_acceptance_consistent',
      sql`(${table.status}='ACCEPTED' AND ${table.acceptedVersionId} IS NOT NULL AND ${table.acceptedPolicyId} IS NOT NULL) OR (${table.status}<>'ACCEPTED' AND ${table.acceptedVersionId} IS NULL AND ${table.acceptedPolicyId} IS NULL)`,
    ),
    check('renewal_quotes_timestamps_ordered', sql`${table.updatedAt} >= ${table.createdAt}`),
    foreignKey({
      columns: [table.agencyId, table.renewalId],
      foreignColumns: [renewalOpportunities.agencyId, renewalOpportunities.id],
      name: 'renewal_quotes_agency_renewal_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.createdByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_quotes_creator_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
      name: 'renewal_quotes_creator_user_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.acceptedPolicyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'renewal_quotes_accepted_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_quotes_agency_id_id_uq').on(table.agencyId, table.id),
    index('renewal_quotes_renewal_status_idx').on(table.agencyId, table.renewalId, table.status),
  ],
);

export const renewalQuoteVersions = sqliteTable(
  'renewal_quote_versions',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    quoteId: text('quote_id').notNull(),
    versionNumber: integer('version_number').notNull(),
    insurerId: text('insurer_id').notNull(),
    productId: text('product_id').notNull(),
    branchId: text('branch_id').notNull(),
    paymentMethodId: text('payment_method_id').notNull(),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    validUntil: text('valid_until').notNull(),
    grossPremiumMinor: integer('gross_premium_minor').notNull(),
    currency: text('currency').notNull(),
    installmentCount: integer('installment_count'),
    termsSummary: text('terms_summary'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdByMembershipId: text('created_by_membership_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [
    check('renewal_quote_versions_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check('renewal_quote_versions_number_positive', sql`${table.versionNumber} >= 1`),
    check(
      'renewal_quote_versions_premium_safe',
      sql`${table.grossPremiumMinor} >= 0 AND ${table.grossPremiumMinor} <= 9007199254740991`,
    ),
    check(
      'renewal_quote_versions_currency_shape',
      sql`length(${table.currency})=3 AND ${table.currency}=upper(${table.currency})`,
    ),
    check(
      'renewal_quote_versions_date_shape',
      sql`${table.startDate} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND ${table.endDate} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND ${table.endDate}>${table.startDate}`,
    ),
    check(
      'renewal_quote_versions_installment_count',
      sql`${table.installmentCount} IS NULL OR ${table.installmentCount} BETWEEN 2 AND 36`,
    ),
    check(
      'renewal_quote_versions_terms_length',
      sql`${table.termsSummary} IS NULL OR length(${table.termsSummary})<=1000`,
    ),
    foreignKey({
      columns: [table.agencyId, table.quoteId],
      foreignColumns: [renewalQuotes.agencyId, renewalQuotes.id],
      name: 'renewal_quote_versions_quote_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.insurerId],
      foreignColumns: [insurers.agencyId, insurers.id],
      name: 'renewal_quote_versions_insurer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.productId],
      foreignColumns: [insuranceProducts.agencyId, insuranceProducts.id],
      name: 'renewal_quote_versions_product_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.branchId],
      foreignColumns: [insuranceBranches.agencyId, insuranceBranches.id],
      name: 'renewal_quote_versions_branch_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.paymentMethodId],
      foreignColumns: [paymentMethods.agencyId, paymentMethods.id],
      name: 'renewal_quote_versions_payment_method_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.createdByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_quote_versions_creator_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
      name: 'renewal_quote_versions_creator_user_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_quote_versions_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('renewal_quote_versions_quote_number_uq').on(
      table.agencyId,
      table.quoteId,
      table.versionNumber,
    ),
    uniqueIndex('renewal_quote_versions_quote_id_uq').on(table.agencyId, table.quoteId, table.id),
    index('renewal_quote_versions_policy_idx').on(table.agencyId, table.productId, table.insurerId),
  ],
);

export const renewalQuoteEvents = sqliteTable(
  'renewal_quote_events',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    quoteId: text('quote_id').notNull(),
    quoteVersionId: text('quote_version_id').notNull(),
    event: text('event', { enum: ['SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED'] }).notNull(),
    operationReceiptId: text('operation_receipt_id').notNull(),
    acceptedPolicyId: text('accepted_policy_id'),
    actorUserId: text('actor_user_id').notNull(),
    actorMembershipId: text('actor_membership_id').notNull(),
    occurredAt: text('occurred_at').notNull(),
  },
  (table) => [
    check('renewal_quote_events_id_nonempty', sql`length(trim(${table.id}))>0`),
    check(
      'renewal_quote_events_acceptance_policy',
      sql`(${table.event}='ACCEPTED' AND ${table.acceptedPolicyId} IS NOT NULL) OR (${table.event}<>'ACCEPTED' AND ${table.acceptedPolicyId} IS NULL)`,
    ),
    foreignKey({
      columns: [table.agencyId, table.quoteId],
      foreignColumns: [renewalQuotes.agencyId, renewalQuotes.id],
      name: 'renewal_quote_events_quote_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.quoteId, table.quoteVersionId],
      foreignColumns: [
        renewalQuoteVersions.agencyId,
        renewalQuoteVersions.quoteId,
        renewalQuoteVersions.id,
      ],
      name: 'renewal_quote_events_version_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.operationReceiptId],
      foreignColumns: [operationReceipts.id],
      name: 'renewal_quote_events_receipt_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.acceptedPolicyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'renewal_quote_events_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.actorUserId],
      foreignColumns: [users.id],
      name: 'renewal_quote_events_actor_user_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_quote_events_actor_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_quote_events_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('renewal_quote_events_version_event_uq').on(
      table.agencyId,
      table.quoteVersionId,
      table.event,
    ),
    index('renewal_quote_events_quote_idx').on(table.agencyId, table.quoteId, table.occurredAt),
  ],
);

export const renewalInteractions = sqliteTable(
  'renewal_interactions',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    renewalId: text('renewal_id').notNull(),
    customerId: text('customer_id').notNull(),
    companyContactId: text('company_contact_id'),
    outcome: text('outcome', {
      enum: ['CONTACT_CONFIRMED', 'ATTEMPT_NO_RESPONSE', 'WHATSAPP_OPENED', 'NOTE'],
    }).notNull(),
    channel: text('channel', {
      enum: ['PHONE', 'EMAIL', 'WHATSAPP', 'IN_PERSON', 'OTHER'],
    }).notNull(),
    note: text('note'),
    occurredAt: text('occurred_at').notNull(),
    actorUserId: text('actor_user_id').notNull(),
    actorMembershipId: text('actor_membership_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [
    check('renewal_interactions_id_nonempty', sql`length(trim(${table.id}))>0`),
    check(
      'renewal_interactions_outcome_valid',
      sql`${table.outcome} IN ('CONTACT_CONFIRMED','ATTEMPT_NO_RESPONSE','WHATSAPP_OPENED','NOTE')`,
    ),
    check(
      'renewal_interactions_note_consistent',
      sql`(${table.outcome}='NOTE' AND ${table.note} IS NOT NULL AND length(trim(${table.note})) BETWEEN 1 AND 1000 AND ${table.channel}='OTHER') OR (${table.outcome}<>'NOTE' AND ${table.note} IS NULL)`,
    ),
    foreignKey({
      columns: [table.agencyId, table.renewalId],
      foreignColumns: [renewalOpportunities.agencyId, renewalOpportunities.id],
      name: 'renewal_interactions_renewal_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
      name: 'renewal_interactions_customer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.companyContactId],
      foreignColumns: [companyContacts.id],
      name: 'renewal_interactions_company_contact_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.actorUserId],
      foreignColumns: [users.id],
      name: 'renewal_interactions_actor_user_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_interactions_actor_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_interactions_agency_id_id_uq').on(table.agencyId, table.id),
    index('renewal_interactions_renewal_time_idx').on(
      table.agencyId,
      table.renewalId,
      table.occurredAt,
      table.id,
    ),
  ],
);

export const renewalInteractionFollowups = sqliteTable(
  'renewal_interaction_followups',
  {
    interactionId: text('interaction_id').primaryKey().notNull(),
    agencyId: text('agency_id').notNull(),
    taskId: text('task_id').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.agencyId, table.interactionId],
      foreignColumns: [renewalInteractions.agencyId, renewalInteractions.id],
      name: 'renewal_interaction_followups_interaction_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.taskId],
      foreignColumns: [tasks.agencyId, tasks.id],
      name: 'renewal_interaction_followups_task_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_interaction_followups_task_uq').on(table.agencyId, table.taskId),
  ],
);

export const renewalWonPolicyPremiumCorrections = sqliteTable(
  'renewal_won_policy_premium_corrections',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    policyId: text('policy_id').notNull(),
    actorMembershipId: text('actor_membership_id').notNull(),
    expectedPolicyVersion: integer('expected_policy_version').notNull(),
    previousPremiumMinor: integer('previous_premium_minor').notNull(),
    correctedPremiumMinor: integer('corrected_premium_minor').notNull(),
    reasonCode: text('reason_code').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [
    check(
      'renewal_won_policy_premium_corrections_version_positive',
      sql`${table.expectedPolicyVersion}>=1`,
    ),
    check(
      'renewal_won_policy_premium_corrections_amounts_safe',
      sql`${table.previousPremiumMinor}>=0 AND ${table.previousPremiumMinor}<=9007199254740991 AND ${table.correctedPremiumMinor}>=0 AND ${table.correctedPremiumMinor}<=9007199254740991`,
    ),
    check(
      'renewal_won_policy_premium_corrections_reason_shape',
      sql`length(trim(${table.reasonCode})) BETWEEN 3 AND 64`,
    ),
    foreignKey({
      columns: [table.id],
      foreignColumns: [operationReceipts.id],
      name: 'renewal_won_policy_premium_corrections_receipt_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.policyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'renewal_won_policy_premium_corrections_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'renewal_won_policy_premium_corrections_actor_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_won_policy_premium_corrections_agency_id_id_uq').on(
      table.agencyId,
      table.id,
    ),
    index('renewal_won_policy_premium_corrections_policy_idx').on(
      table.agencyId,
      table.policyId,
      table.createdAt,
    ),
  ],
);

export const renewalWonPolicyPremiumCorrectionLinks = sqliteTable(
  'renewal_won_policy_premium_correction_links',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    operationId: text('operation_id').notNull(),
    oldLinkId: text('old_link_id').notNull(),
    newLinkId: text('new_link_id').notNull(),
    renewalId: text('renewal_id').notNull(),
    policyId: text('policy_id').notNull(),
    allocatedPremiumMinor: integer('allocated_premium_minor').notNull(),
    currency: text('currency').notNull(),
    differentPolicyholderReasonCode: text('different_policyholder_reason_code'),
  },
  (table) => [
    check(
      'renewal_won_policy_premium_correction_links_amount_safe',
      sql`${table.allocatedPremiumMinor}>=0 AND ${table.allocatedPremiumMinor}<=9007199254740991`,
    ),
    check(
      'renewal_won_policy_premium_correction_links_currency_shape',
      sql`length(${table.currency})=3 AND ${table.currency}=upper(${table.currency})`,
    ),
    foreignKey({
      columns: [table.agencyId, table.operationId],
      foreignColumns: [
        renewalWonPolicyPremiumCorrections.agencyId,
        renewalWonPolicyPremiumCorrections.id,
      ],
      name: 'renewal_won_policy_premium_correction_links_operation_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.oldLinkId],
      foreignColumns: [renewalPolicyLinks.agencyId, renewalPolicyLinks.id],
      name: 'renewal_won_policy_premium_correction_links_old_link_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.renewalId],
      foreignColumns: [renewalOpportunities.agencyId, renewalOpportunities.id],
      name: 'renewal_won_policy_premium_correction_links_renewal_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.policyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'renewal_won_policy_premium_correction_links_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('renewal_won_policy_premium_correction_links_agency_id_id_uq').on(
      table.agencyId,
      table.id,
    ),
    uniqueIndex('renewal_won_policy_premium_correction_links_operation_old_uq').on(
      table.operationId,
      table.oldLinkId,
    ),
    uniqueIndex('renewal_won_policy_premium_correction_links_operation_new_uq').on(
      table.operationId,
      table.newLinkId,
    ),
  ],
);

export const documents = sqliteTable(
  'documents',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    ownerType: text('owner_type', { enum: ['CUSTOMER', 'POLICY', 'QUOTE'] }).notNull(),
    customerId: text('customer_id'),
    policyId: text('policy_id'),
    quoteId: text('quote_id'),
    classification: text('classification', { enum: ['GENERAL', 'IDENTITY', 'HEALTH'] })
      .notNull()
      .default('GENERAL'),
    status: text('status', { enum: ['ACTIVE', 'ARCHIVED'] })
      .notNull()
      .default('ACTIVE'),
    currentVersionId: text('current_version_id'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdByMembershipId: text('created_by_membership_id').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('documents_id_nonempty', sql`length(trim(${table.id})) > 0`),
    check(
      'documents_owner_valid',
      sql`(${table.ownerType}='CUSTOMER' AND ${table.customerId} IS NOT NULL AND ${table.policyId} IS NULL AND ${table.quoteId} IS NULL)
       OR (${table.ownerType}='POLICY' AND ${table.customerId} IS NULL AND ${table.policyId} IS NOT NULL AND ${table.quoteId} IS NULL)
       OR (${table.ownerType}='QUOTE' AND ${table.customerId} IS NULL AND ${table.policyId} IS NULL AND ${table.quoteId} IS NOT NULL)`,
    ),
    check(
      'documents_classification_valid',
      sql`${table.classification} IN ('GENERAL','IDENTITY','HEALTH')`,
    ),
    check('documents_status_valid', sql`${table.status} IN ('ACTIVE','ARCHIVED')`),
    check('documents_version_positive', sql`${table.version}>=1`),
    check(
      'documents_timestamps_valid',
      sql`length(${table.createdAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt})=${table.createdAt} AND length(${table.updatedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.updatedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.updatedAt})=${table.updatedAt}`,
    ),
    check(
      'documents_timestamps_ordered',
      sql`julianday(${table.updatedAt})>=julianday(${table.createdAt})`,
    ),
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
      name: 'documents_customer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.policyId],
      foreignColumns: [policies.agencyId, policies.id],
      name: 'documents_policy_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.quoteId],
      foreignColumns: [renewalQuotes.agencyId, renewalQuotes.id],
      name: 'documents_quote_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.createdByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'documents_creator_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
      name: 'documents_creator_user_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('documents_agency_id_id_uq').on(table.agencyId, table.id),
    index('documents_customer_idx').on(table.agencyId, table.customerId, table.status),
    index('documents_policy_idx').on(table.agencyId, table.policyId, table.status),
    index('documents_quote_idx').on(table.agencyId, table.quoteId, table.status),
  ],
);

export const documentVersions = sqliteTable(
  'document_versions',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    documentId: text('document_id').notNull(),
    versionNumber: integer('version_number').notNull(),
    objectKey: text('object_key').notNull(),
    sha256: text('sha256').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    fileName: text('file_name').notNull(),
    declaredContentType: text('declared_content_type'),
    detectedContentType: text('detected_content_type').notNull(),
    // Structural acceptance is not an antivirus verdict. Legacy scan evidence stays historical.
    validationVersion: text('validation_version'),
    validationResult: text('validation_result'),
    status: text('status', {
      enum: [
        'PENDING_UPLOAD',
        'QUARANTINED',
        'SCANNING',
        'BACKUP_PENDING',
        'AVAILABLE',
        'REJECTED',
        'SCAN_FAILED',
        'RETIRED',
      ],
    })
      .notNull()
      .default('PENDING_UPLOAD'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdByMembershipId: text('created_by_membership_id').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('document_versions_id_nonempty', sql`length(trim(${table.id}))>0`),
    check('document_versions_number_positive', sql`${table.versionNumber}>=1`),
    check(
      'document_versions_sha256_shape',
      sql`length(${table.sha256})=64 AND ${table.sha256} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check('document_versions_size_limit', sql`${table.sizeBytes} BETWEEN 1 AND 20971520`),
    check(
      'document_versions_object_key_private_shape',
      sql`length(${table.objectKey})=47 AND substr(${table.objectKey},1,11)='quarantine/' AND length(substr(${table.objectKey},12))=36 AND substr(${table.objectKey},20,1)='-' AND substr(${table.objectKey},25,1)='-' AND substr(${table.objectKey},30,1)='-' AND substr(${table.objectKey},35,1)='-' AND length(replace(substr(${table.objectKey},12),'-',''))=32 AND replace(substr(${table.objectKey},12),'-','') NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      'document_versions_file_name_shape',
      sql`length(trim(${table.fileName})) BETWEEN 1 AND 255 AND instr(${table.fileName},'/')=0 AND instr(${table.fileName},char(92))=0 AND instr(${table.fileName},'..')=0 AND instr(${table.fileName},char(0))=0 AND ${table.fileName} NOT GLOB ('*[' || char(1) || '-' || char(31) || ']*') AND ${table.fileName} NOT GLOB ('*[' || char(128) || '-' || char(159) || ']*') AND instr(${table.fileName},char(127))=0 AND instr(${table.fileName},char(34))=0 AND instr(${table.fileName},char(39))=0 AND instr(${table.fileName},char(59))=0`,
    ),
    check(
      'document_versions_declared_content_type_shape',
      sql`${table.declaredContentType} IS NULL OR (length(${table.declaredContentType}) BETWEEN 1 AND 128 AND instr(${table.declaredContentType}, char(10))=0 AND instr(${table.declaredContentType}, char(13))=0)`,
    ),
    check(
      'document_versions_detected_content_type_valid',
      sql`${table.detectedContentType} IN ('application/pdf','image/jpeg','image/png')`,
    ),
    check(
      'document_versions_declared_content_type_matches_detected',
      sql`${table.declaredContentType} IS NULL OR ${table.declaredContentType}=${table.detectedContentType}`,
    ),
    check(
      'document_versions_type_extension_consistent',
      sql`(${table.detectedContentType}='application/pdf' AND lower(${table.fileName}) LIKE '%.pdf') OR (${table.detectedContentType}='image/jpeg' AND (lower(${table.fileName}) LIKE '%.jpg' OR lower(${table.fileName}) LIKE '%.jpeg')) OR (${table.detectedContentType}='image/png' AND lower(${table.fileName}) LIKE '%.png')`,
    ),
    check(
      'document_versions_status_valid',
      sql`${table.status} IN ('PENDING_UPLOAD','QUARANTINED','SCANNING','BACKUP_PENDING','AVAILABLE','REJECTED','SCAN_FAILED','RETIRED')`,
    ),
    check(
      'document_versions_timestamps_valid',
      sql`length(${table.createdAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt})=${table.createdAt} AND length(${table.updatedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.updatedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.updatedAt})=${table.updatedAt}`,
    ),
    check(
      'document_versions_timestamps_ordered',
      sql`julianday(${table.updatedAt})>=julianday(${table.createdAt})`,
    ),
    foreignKey({
      columns: [table.agencyId, table.documentId],
      foreignColumns: [documents.agencyId, documents.id],
      name: 'document_versions_document_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.createdByMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'document_versions_creator_membership_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.createdByUserId],
      foreignColumns: [users.id],
      name: 'document_versions_creator_user_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('document_versions_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('document_versions_number_uq').on(
      table.agencyId,
      table.documentId,
      table.versionNumber,
    ),
    uniqueIndex('document_versions_object_key_uq').on(table.objectKey),
    index('document_versions_document_state_idx').on(
      table.agencyId,
      table.documentId,
      table.status,
      table.versionNumber,
    ),
  ],
);

export const backgroundJobs = sqliteTable(
  'background_jobs',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    jobType: text('job_type', {
      enum: ['DOCUMENT_SCAN', 'DOCUMENT_BACKUP', 'DOCUMENT_RECONCILE', 'DOCUMENT_RESTORE'],
    }).notNull(),
    documentVersionId: text('document_version_id'),
    inputSha256: text('input_sha256'),
    generation: integer('generation').notNull().default(1),
    status: text('status', { enum: ['QUEUED', 'RUNNING', 'RETRY_WAIT', 'COMPLETED', 'DEAD'] })
      .notNull()
      .default('QUEUED'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    availableAt: text('available_at').notNull().default(utcNow),
    leaseTokenHash: text('lease_token_hash'),
    leaseExpiresAt: text('lease_expires_at'),
    queueDispatchedAt: text('queue_dispatched_at'),
    lastErrorCode: text('last_error_code'),
    completedAt: text('completed_at'),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    check('background_jobs_id_nonempty', sql`length(trim(${table.id}))>0`),
    check(
      'background_jobs_type_valid',
      sql`${table.jobType} IN ('DOCUMENT_SCAN','DOCUMENT_BACKUP','DOCUMENT_RECONCILE','DOCUMENT_RESTORE')`,
    ),
    check(
      'background_jobs_status_valid',
      sql`${table.status} IN ('QUEUED','RUNNING','RETRY_WAIT','COMPLETED','DEAD')`,
    ),
    check('background_jobs_generation_positive', sql`${table.generation}>=1`),
    check(
      'background_jobs_attempts_bounded',
      sql`${table.attemptCount} BETWEEN 0 AND ${table.maxAttempts} AND ${table.maxAttempts} BETWEEN 1 AND 5 AND (${table.jobType}<>'DOCUMENT_SCAN' OR ${table.maxAttempts}=5)`,
    ),
    check(
      'background_jobs_document_input_consistent',
      sql`((${table.jobType} IN ('DOCUMENT_SCAN','DOCUMENT_BACKUP') AND ${table.documentVersionId} IS NOT NULL AND ${table.inputSha256} IS NOT NULL AND length(${table.inputSha256})=64 AND ${table.inputSha256} NOT GLOB '*[^0-9a-f]*') OR (${table.jobType} IN ('DOCUMENT_RECONCILE','DOCUMENT_RESTORE') AND ${table.documentVersionId} IS NULL AND ${table.inputSha256} IS NULL))`,
    ),
    check(
      'background_jobs_lease_state_consistent',
      sql`(${table.status}='RUNNING' AND ${table.leaseTokenHash} IS NOT NULL AND length(${table.leaseTokenHash})=64 AND ${table.leaseTokenHash} NOT GLOB '*[^0-9a-f]*' AND ${table.leaseExpiresAt} IS NOT NULL)
       OR (${table.status}<>'RUNNING' AND ${table.leaseTokenHash} IS NULL AND ${table.leaseExpiresAt} IS NULL)`,
    ),
    check(
      'background_jobs_completion_consistent',
      sql`(${table.status} IN ('COMPLETED','DEAD') AND ${table.completedAt} IS NOT NULL) OR (${table.status} NOT IN ('COMPLETED','DEAD') AND ${table.completedAt} IS NULL)`,
    ),
    check(
      'background_jobs_timestamps_valid',
      sql`length(${table.availableAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.availableAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.availableAt})=${table.availableAt} AND length(${table.createdAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt})=${table.createdAt} AND length(${table.updatedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.updatedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.updatedAt})=${table.updatedAt} AND (${table.leaseExpiresAt} IS NULL OR (length(${table.leaseExpiresAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.leaseExpiresAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.leaseExpiresAt})=${table.leaseExpiresAt})) AND (${table.completedAt} IS NULL OR (length(${table.completedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.completedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.completedAt})=${table.completedAt})) AND (${table.queueDispatchedAt} IS NULL OR (length(${table.queueDispatchedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.queueDispatchedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.queueDispatchedAt})=${table.queueDispatchedAt}))`,
    ),
    check(
      'background_jobs_error_code_safe',
      sql`${table.lastErrorCode} IS NULL OR (length(${table.lastErrorCode}) BETWEEN 1 AND 64 AND instr(${table.lastErrorCode}, char(10))=0 AND instr(${table.lastErrorCode}, char(13))=0)`,
    ),
    check(
      'background_jobs_timestamps_ordered',
      sql`julianday(${table.updatedAt})>=julianday(${table.createdAt})`,
    ),
    foreignKey({
      columns: [table.agencyId, table.documentVersionId],
      foreignColumns: [documentVersions.agencyId, documentVersions.id],
      name: 'background_jobs_document_version_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId],
      foreignColumns: [agencies.id],
      name: 'background_jobs_agency_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('background_jobs_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('background_jobs_document_generation_uq')
      .on(
        table.agencyId,
        table.jobType,
        table.documentVersionId,
        table.inputSha256,
        table.generation,
      )
      .where(sql`${table.documentVersionId} IS NOT NULL`),
    index('background_jobs_dispatch_idx').on(table.status, table.availableAt, table.id),
    index('background_jobs_agency_status_idx').on(table.agencyId, table.status, table.availableAt),
  ],
);

export const backgroundJobRuns = sqliteTable(
  'background_job_runs',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    jobId: text('job_id').notNull(),
    attemptNumber: integer('attempt_number').notNull(),
    leaseTokenHash: text('lease_token_hash').notNull(),
    status: text('status', {
      enum: ['RUNNING', 'SUCCEEDED', 'RETRYABLE_ERROR', 'PERMANENT_ERROR', 'STALE', 'INFECTED'],
    })
      .notNull()
      .default('RUNNING'),
    reasonCode: text('reason_code'),
    startedAt: text('started_at').notNull().default(utcNow),
    completedAt: text('completed_at'),
  },
  (table) => [
    check('background_job_runs_id_nonempty', sql`length(trim(${table.id}))>0`),
    check('background_job_runs_attempt_positive', sql`${table.attemptNumber}>=1`),
    check(
      'background_job_runs_lease_token_hash_shape',
      sql`length(${table.leaseTokenHash})=64 AND ${table.leaseTokenHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      'background_job_runs_status_valid',
      sql`${table.status} IN ('RUNNING','SUCCEEDED','RETRYABLE_ERROR','PERMANENT_ERROR','STALE','INFECTED')`,
    ),
    check(
      'background_job_runs_completion_consistent',
      sql`(${table.status}='RUNNING' AND ${table.completedAt} IS NULL) OR (${table.status}<>'RUNNING' AND ${table.completedAt} IS NOT NULL)`,
    ),
    check(
      'background_job_runs_timestamps_valid',
      sql`length(${table.startedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.startedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.startedAt})=${table.startedAt} AND (${table.completedAt} IS NULL OR (length(${table.completedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.completedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.completedAt})=${table.completedAt}))`,
    ),
    check(
      'background_job_runs_reason_code_safe',
      sql`${table.reasonCode} IS NULL OR (length(${table.reasonCode}) BETWEEN 1 AND 64 AND instr(${table.reasonCode}, char(10))=0 AND instr(${table.reasonCode}, char(13))=0)`,
    ),
    foreignKey({
      columns: [table.agencyId, table.jobId],
      foreignColumns: [backgroundJobs.agencyId, backgroundJobs.id],
      name: 'background_job_runs_job_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('background_job_runs_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('background_job_runs_attempt_uq').on(
      table.agencyId,
      table.jobId,
      table.attemptNumber,
    ),
    index('background_job_runs_job_idx').on(table.agencyId, table.jobId, table.attemptNumber),
  ],
);

export const documentScanEvidence = sqliteTable(
  'document_scan_evidence',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    documentVersionId: text('document_version_id').notNull(),
    jobRunId: text('job_run_id').notNull(),
    sha256: text('sha256').notNull(),
    outcome: text('outcome', { enum: ['CLEAN', 'INFECTED', 'INVALID', 'ERROR'] }).notNull(),
    reasonCode: text('reason_code'),
    scannerEngineVersion: text('scanner_engine_version'),
    signatureVersion: text('signature_version'),
    signatureUpdatedAt: text('signature_updated_at'),
    contentInspectionVersion: text('content_inspection_version'),
    contentInspectionResult: text('content_inspection_result'),
    scannedAt: text('scanned_at').notNull(),
  },
  (table) => [
    check('document_scan_evidence_id_nonempty', sql`length(trim(${table.id}))>0`),
    check(
      'document_scan_evidence_outcome_valid',
      sql`${table.outcome} IN ('CLEAN','INFECTED','INVALID','ERROR')`,
    ),
    check(
      'document_scan_evidence_sha256_shape',
      sql`length(${table.sha256})=64 AND ${table.sha256} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      'document_scan_evidence_timestamps_valid',
      sql`length(${table.scannedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.scannedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.scannedAt})=${table.scannedAt} AND (${table.signatureUpdatedAt} IS NULL OR (length(${table.signatureUpdatedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.signatureUpdatedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.signatureUpdatedAt})=${table.signatureUpdatedAt}))`,
    ),
    check(
      'document_scan_evidence_result_consistent',
      sql`${table.outcome} IN ('ERROR','INVALID') OR (${table.scannerEngineVersion} IS NOT NULL AND length(trim(${table.scannerEngineVersion})) BETWEEN 1 AND 128 AND ${table.signatureVersion} IS NOT NULL AND length(trim(${table.signatureVersion})) BETWEEN 1 AND 128 AND ${table.signatureUpdatedAt} IS NOT NULL)`,
    ),
    check(
      'document_scan_evidence_reason_code_safe',
      sql`${table.reasonCode} IS NULL OR (length(${table.reasonCode}) BETWEEN 1 AND 64 AND instr(${table.reasonCode}, char(10))=0 AND instr(${table.reasonCode}, char(13))=0)`,
    ),
    foreignKey({
      columns: [table.agencyId, table.documentVersionId],
      foreignColumns: [documentVersions.agencyId, documentVersions.id],
      name: 'document_scan_evidence_version_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.jobRunId],
      foreignColumns: [backgroundJobRuns.agencyId, backgroundJobRuns.id],
      name: 'document_scan_evidence_run_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('document_scan_evidence_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('document_scan_evidence_run_uq').on(table.agencyId, table.jobRunId),
    index('document_scan_evidence_version_idx').on(
      table.agencyId,
      table.documentVersionId,
      table.scannedAt,
    ),
  ],
);

export const documentBackupCopies = sqliteTable(
  'document_backup_copies',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    documentVersionId: text('document_version_id').notNull(),
    jobRunId: text('job_run_id').notNull(),
    sourceSha256: text('source_sha256').notNull(),
    objectKey: text('object_key').notNull(),
    backupSha256: text('backup_sha256').notNull(),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [
    check('document_backup_copies_id_nonempty', sql`length(trim(${table.id}))>0`),
    check(
      'document_backup_copies_source_sha256_shape',
      sql`length(${table.sourceSha256})=64 AND ${table.sourceSha256} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      'document_backup_copies_backup_sha256_shape',
      sql`length(${table.backupSha256})=64 AND ${table.backupSha256} NOT GLOB '*[^0-9a-f]*' AND ${table.backupSha256}=${table.sourceSha256}`,
    ),
    check(
      'document_backup_copies_object_key_private_shape',
      sql`length(${table.objectKey})=43 AND substr(${table.objectKey},1,7)='backup/' AND length(substr(${table.objectKey},8))=36 AND substr(${table.objectKey},16,1)='-' AND substr(${table.objectKey},21,1)='-' AND substr(${table.objectKey},26,1)='-' AND substr(${table.objectKey},31,1)='-' AND length(replace(substr(${table.objectKey},8),'-',''))=32 AND replace(substr(${table.objectKey},8),'-','') NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      'document_backup_copies_timestamps_valid',
      sql`length(${table.createdAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt})=${table.createdAt}`,
    ),
    foreignKey({
      columns: [table.agencyId, table.documentVersionId],
      foreignColumns: [documentVersions.agencyId, documentVersions.id],
      name: 'document_backup_copies_version_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.jobRunId],
      foreignColumns: [backgroundJobRuns.agencyId, backgroundJobRuns.id],
      name: 'document_backup_copies_run_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('document_backup_copies_agency_id_id_uq').on(table.agencyId, table.id),
    uniqueIndex('document_backup_copies_run_uq').on(table.agencyId, table.jobRunId),
    uniqueIndex('document_backup_copies_object_key_uq').on(table.objectKey),
    index('document_backup_copies_version_idx').on(table.agencyId, table.documentVersionId),
  ],
);

export const documentQueueDeadLetterEvents = sqliteTable(
  'document_queue_dead_letter_events',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id').notNull(),
    queueName: text('queue_name', {
      enum: [
        'mayisigorta-document-scan-dead-letter',
        'mayisigorta-document-scan-dead-letter-overflow',
        'mayisigorta-document-scan-dead-letter-terminal',
      ],
    }).notNull(),
    jobId: text('job_id'),
    jobGeneration: integer('job_generation'),
    documentVersionId: text('document_version_id'),
    inputSha256: text('input_sha256'),
    reasonCode: text('reason_code', {
      enum: ['QUEUE_DELIVERY_EXHAUSTED', 'INVALID_QUEUE_MESSAGE'],
    }).notNull(),
    receivedAt: text('received_at').notNull().default(utcNow),
  },
  (table) => [
    check('document_queue_dead_letter_events_id_nonempty', sql`length(trim(${table.id}))>0`),
    check(
      'document_queue_dead_letter_events_message_id_safe',
      sql`length(trim(${table.messageId})) BETWEEN 1 AND 128 AND instr(${table.messageId}, char(10))=0 AND instr(${table.messageId}, char(13))=0`,
    ),
    check(
      'document_queue_dead_letter_events_queue_valid',
      sql`${table.queueName} IN ('mayisigorta-document-scan-dead-letter','mayisigorta-document-scan-dead-letter-overflow','mayisigorta-document-scan-dead-letter-terminal')`,
    ),
    check(
      'document_queue_dead_letter_events_reason_valid',
      sql`${table.reasonCode} IN ('QUEUE_DELIVERY_EXHAUSTED','INVALID_QUEUE_MESSAGE')`,
    ),
    check(
      'document_queue_dead_letter_events_job_binding_consistent',
      sql`(${table.jobId} IS NULL AND ${table.jobGeneration} IS NULL AND ${table.documentVersionId} IS NULL AND ${table.inputSha256} IS NULL)
        OR (${table.jobId} IS NOT NULL AND length(trim(${table.jobId}))>0 AND ${table.jobGeneration}>=1 AND ${table.documentVersionId} IS NOT NULL AND length(trim(${table.documentVersionId}))>0 AND ${table.inputSha256} IS NOT NULL)`,
    ),
    check(
      'document_queue_dead_letter_events_sha256_shape',
      sql`${table.inputSha256} IS NULL OR (length(${table.inputSha256})=64 AND ${table.inputSha256} NOT GLOB '*[^0-9a-f]*')`,
    ),
    check(
      'document_queue_dead_letter_events_timestamp_valid',
      sql`length(${table.receivedAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.receivedAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.receivedAt})=${table.receivedAt}`,
    ),
    uniqueIndex('document_queue_dead_letter_events_queue_message_uq').on(
      table.queueName,
      table.messageId,
    ),
    index('document_queue_dead_letter_events_received_idx').on(table.receivedAt, table.reasonCode),
  ],
);

export const customerNotes = sqliteTable(
  'customer_notes',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    customerId: text('customer_id').notNull(),
    content: text('content').notNull(),
    authorUserId: text('author_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    authorMembershipId: text('author_membership_id').notNull(),
    authorName: text('author_name'),
    operationReceiptId: text('operation_receipt_id')
      .notNull()
      .references(() => operationReceipts.id, { onDelete: 'restrict', onUpdate: 'restrict' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    check('customer_notes_id_nonempty', sql`length(trim(${table.id}))>0`),
    check(
      'customer_notes_content_bounded',
      sql`length(${table.content}) BETWEEN 1 AND 2000 AND length(trim(${table.content}))>0 AND instr(${table.content},char(0))=0`,
    ),
    check(
      'customer_notes_author_name_bounded',
      sql`${table.authorName} IS NULL OR length(${table.authorName}) BETWEEN 1 AND 200`,
    ),
    check(
      'customer_notes_timestamp_valid',
      sql`length(${table.createdAt})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt}) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',${table.createdAt})=${table.createdAt}`,
    ),
    foreignKey({
      columns: [table.agencyId, table.customerId],
      foreignColumns: [customers.agencyId, customers.id],
      name: 'customer_notes_customer_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    foreignKey({
      columns: [table.agencyId, table.authorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      name: 'customer_notes_author_fk',
    })
      .onDelete('restrict')
      .onUpdate('restrict'),
    uniqueIndex('customer_notes_receipt_uq').on(table.operationReceiptId),
    index('customer_notes_customer_time_idx').on(
      table.agencyId,
      table.customerId,
      table.createdAt,
      table.id,
    ),
  ],
);

export type Agency = typeof agencies.$inferSelect;
export type User = typeof users.$inferSelect;
export type AuthIdentity = typeof authIdentities.$inferSelect;
export type AgencyMembership = typeof agencyMemberships.$inferSelect;
export type MembershipPermission = typeof membershipPermissions.$inferSelect;
export type D1CasAssertion = typeof d1CasAssertions.$inferSelect;
export type AuditEvent = typeof auditEvents.$inferSelect;
export type OperationReceipt = typeof operationReceipts.$inferSelect;
export type SensitiveActionGrant = typeof sensitiveActionGrants.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type CompanyContact = typeof companyContacts.$inferSelect;
export type ExternalCustomerReference = typeof externalCustomerReferences.$inferSelect;
export type Insurer = typeof insurers.$inferSelect;
export type InsuranceBranch = typeof insuranceBranches.$inferSelect;
export type InsuranceProduct = typeof insuranceProducts.$inferSelect;
export type PaymentMethod = typeof paymentMethods.$inferSelect;
export type LossReason = typeof lossReasons.$inferSelect;
export type AgencySettings = typeof agencySettings.$inferSelect;
export type Policy = typeof policies.$inferSelect;
export type PolicyParty = typeof policyParties.$inferSelect;
export type PolicyAmendment = typeof policyAmendments.$inferSelect;
export type PolicyExternalReference = typeof policyExternalReferences.$inferSelect;
export type RenewalOpportunity = typeof renewalOpportunities.$inferSelect;
export type RenewalStateHistory = typeof renewalStateHistory.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type RenewalGenerationCursor = typeof renewalGenerationCursors.$inferSelect;
export type SystemAuditEvent = typeof systemAuditEvents.$inferSelect;
export type Document = typeof documents.$inferSelect;
export type DocumentVersion = typeof documentVersions.$inferSelect;
export type BackgroundJob = typeof backgroundJobs.$inferSelect;
export type BackgroundJobRun = typeof backgroundJobRuns.$inferSelect;
export type DocumentScanEvidence = typeof documentScanEvidence.$inferSelect;
export type DocumentBackupCopy = typeof documentBackupCopies.$inferSelect;

export const financeReceivables = sqliteTable(
  'finance_receivables',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    policyId: text('policy_id').notNull(),
    customerId: text('customer_id').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    currency: text('currency').notNull(),
    dueDate: text('due_date').notNull(),
    dueKnown: integer('due_known').notNull().default(1),
    policyPremiumMinor: integer('policy_premium_minor'),
    settledVersion: integer('settled_version'),
    agreedMinor: integer('agreed_minor'),
    method: text('method').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_receivables_agency_id_uq').on(t.agencyId, t.id),
    index('finance_customer_balance_idx').on(t.agencyId, t.customerId, t.status),
    index('finance_receivables_due_idx').on(t.agencyId, t.dueDate, t.id),
    index('finance_receivables_policy_idx').on(t.agencyId, t.policyId),
    foreignKey({
      columns: [t.agencyId, t.policyId],
      foreignColumns: [policies.agencyId, policies.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.customerId],
      foreignColumns: [customers.agencyId, customers.id],
    }),
    check(
      'finance_receivable_amount',
      sql`${t.amountMinor}>0 AND ${t.amountMinor}<=9007199254740991`,
    ),
    check(
      'finance_receivable_currency',
      sql`length(${t.currency})=3 AND ${t.currency} GLOB '[A-Z][A-Z][A-Z]'`,
    ),
    check(
      'finance_receivable_date',
      sql`length(${t.dueDate})=10 AND date(${t.dueDate},'+0 days')=${t.dueDate}`,
    ),
    check('finance_receivable_method', sql`${t.method} IN ('DEFERRED','CASH','BANK','CARD')`),
    check('finance_receivable_state', sql`${t.status} IN ('ACTIVE','VOIDED') AND ${t.version}>=1`),
  ],
);
export const financeEntries = sqliteTable(
  'finance_entries',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    receivableId: text('receivable_id').notNull(),
    kind: text('kind').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    receivedDate: text('received_date').notNull(),
    method: text('method').notNull(),
    reversesId: text('reverses_id'),
    referenceHash: text('reference_hash'),
    reasonCode: text('reason_code'),
    actorMembershipId: text('actor_membership_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_entries_agency_id_uq').on(t.agencyId, t.id),
    index('finance_received_idx').on(t.agencyId, t.receivedDate, t.id),
    index('finance_reference_idx')
      .on(t.agencyId, t.referenceHash)
      .where(sql`${t.referenceHash} IS NOT NULL`),
    uniqueIndex('finance_entries_reversal_uq').on(t.agencyId, t.reversesId),
    index('finance_entries_receivable_idx').on(t.agencyId, t.receivableId, t.createdAt, t.id),
    foreignKey({
      columns: [t.agencyId, t.receivableId],
      foreignColumns: [financeReceivables.agencyId, financeReceivables.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
    }),
    check('finance_entry_amount', sql`${t.amountMinor}>0 AND ${t.amountMinor}<=9007199254740991`),
    check(
      'finance_entry_kind',
      sql`(${t.kind}='PAYMENT' AND ${t.reversesId} IS NULL AND ${t.reasonCode} IS NULL) OR (${t.kind}='REVERSAL' AND ${t.reversesId} IS NOT NULL AND ${t.reasonCode} IS NOT NULL)`,
    ),
    check('finance_entry_method', sql`${t.method} IN ('CASH','BANK','CARD')`),
    check(
      'finance_entry_date',
      sql`length(${t.receivedDate})=10 AND date(${t.receivedDate},'+0 days')=${t.receivedDate}`,
    ),
  ],
);
export const financeRevisions = sqliteTable(
  'finance_revisions',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    receivableId: text('receivable_id').notNull(),
    version: integer('version').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    dueDate: text('due_date').notNull(),
    dueKnown: integer('due_known').notNull().default(1),
    policyPremiumMinor: integer('policy_premium_minor'),
    settledVersion: integer('settled_version'),
    agreedMinor: integer('agreed_minor'),
    status: text('status').notNull(),
    reasonCode: text('reason_code'),
    actorMembershipId: text('actor_membership_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_revisions_version_uq').on(t.agencyId, t.receivableId, t.version),
    foreignKey({
      columns: [t.agencyId, t.receivableId],
      foreignColumns: [financeReceivables.agencyId, financeReceivables.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
    }),
  ],
);

export const claimFiles = sqliteTable(
  'claim_files',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    policyId: text('policy_id').notNull(),
    customerId: text('customer_id').notNull(),
    insurerId: text('insurer_id').notNull(),
    branchId: text('branch_id').notNull(),
    dataClassification: text('data_classification').notNull(),
    lossDate: text('loss_date').notNull(),
    fileNumber: text('file_number'),
    normalizedFileNumber: text('normalized_file_number'),
    expertName: text('expert_name'),
    expertContact: text('expert_contact'),
    status: text('status').notNull(),
    note: text('note'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('claim_files_agency_id_uq').on(t.agencyId, t.id),
    uniqueIndex('claim_files_insurer_number_uq').on(
      t.agencyId,
      t.insurerId,
      t.normalizedFileNumber,
    ),
    index('claim_files_date_idx').on(t.agencyId, t.lossDate, t.id),
    foreignKey({
      columns: [t.agencyId, t.policyId],
      foreignColumns: [policies.agencyId, policies.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.customerId],
      foreignColumns: [customers.agencyId, customers.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.insurerId],
      foreignColumns: [insurers.agencyId, insurers.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.branchId],
      foreignColumns: [insuranceBranches.agencyId, insuranceBranches.id],
    }),
    check('claim_files_class', sql`${t.dataClassification} IN ('GENERAL','HEALTH')`),
    check('claim_files_status', sql`${t.status} IN ('WAITING','IN_PROGRESS','COMPLETED')`),
    check('claim_files_version', sql`${t.version} BETWEEN 1 AND 1000000000`),
    check(
      'claim_files_date',
      sql`length(${t.lossDate})=10 AND date(${t.lossDate},'+0 days') IS NOT NULL AND date(${t.lossDate},'+0 days')=${t.lossDate}`,
    ),
    check(
      'claim_files_number',
      sql`(${t.fileNumber} IS NULL AND ${t.normalizedFileNumber} IS NULL) OR (${t.fileNumber} IS NOT NULL AND ${t.normalizedFileNumber} IS NOT NULL AND length(trim(${t.fileNumber})) BETWEEN 1 AND 80 AND length(${t.normalizedFileNumber}) BETWEEN 1 AND 80)`,
    ),
  ],
);
export const claimHistory = sqliteTable(
  'claim_history',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    claimId: text('claim_id').notNull(),
    version: integer('version').notNull(),
    dataClassification: text('data_classification').notNull(),
    snapshotJson: text('snapshot_json').notNull(),
    actorMembershipId: text('actor_membership_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('claim_history_version_uq').on(t.agencyId, t.claimId, t.version),
    foreignKey({
      columns: [t.agencyId, t.claimId],
      foreignColumns: [claimFiles.agencyId, claimFiles.id],
    }),
    foreignKey({
      columns: [t.agencyId, t.actorMembershipId],
      foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
    }),
    check(
      'claim_history_json',
      sql`json_valid(${t.snapshotJson}) AND json_type(${t.snapshotJson})='object'`,
    ),
  ],
);

/** Append-only policy lifecycle evidence; historical status-only rows remain readable. */
function policyLifecycleTable(name: 'policy_cancellations' | 'policy_void_events') {
  return sqliteTable(
    name,
    {
      id: text('id').primaryKey(),
      agencyId: text('agency_id').notNull(),
      policyId: text('policy_id').notNull(),
      beforeVersion: integer('before_version').notNull(),
      afterVersion: integer('after_version').notNull(),
      eventDate: text('event_date').notNull(),
      reasonCode: text('reason_code').notNull(),
      notes: text('notes'),
      lossReasonId: text('loss_reason_id'),
      actorUserId: text('actor_user_id').notNull(),
      actorMembershipId: text('actor_membership_id').notNull(),
      receiptId: text('receipt_id').notNull(),
      createdAt: text('created_at').notNull(),
    },
    (t) => [
      uniqueIndex(name + '_agency_id_uq').on(t.agencyId, t.id),
      uniqueIndex(name + '_policy_uq').on(t.agencyId, t.policyId),
      uniqueIndex(name + '_receipt_uq').on(t.receiptId),
      check(
        name + '_version',
        sql`${t.beforeVersion}>=1 AND ${t.afterVersion}=${t.beforeVersion}+1`,
      ),
      foreignKey({
        columns: [t.agencyId, t.policyId],
        foreignColumns: [policies.agencyId, policies.id],
      }).onDelete('restrict'),
      foreignKey({
        columns: [t.agencyId, t.actorMembershipId],
        foreignColumns: [agencyMemberships.agencyId, agencyMemberships.id],
      }).onDelete('restrict'),
      foreignKey({ columns: [t.actorUserId], foreignColumns: [users.id] }).onDelete('restrict'),
      foreignKey({ columns: [t.receiptId], foreignColumns: [operationReceipts.id] }).onDelete(
        'restrict',
      ),
      foreignKey({
        columns: [t.agencyId, t.lossReasonId],
        foreignColumns: [lossReasons.agencyId, lossReasons.id],
      }).onDelete('restrict'),
    ],
  );
}
export const policyCancellations = policyLifecycleTable('policy_cancellations');
export const policyVoidEvents = policyLifecycleTable('policy_void_events');
export const policyLifecycleTargets = sqliteTable(
  'policy_lifecycle_targets',
  {
    id: text('id').primaryKey(),
    agencyId: text('agency_id').notNull(),
    cancellationId: text('cancellation_id'),
    voidEventId: text('void_event_id'),
    renewalId: text('renewal_id'),
    taskId: text('task_id'),
    beforeVersion: integer('before_version').notNull(),
    afterVersion: integer('after_version').notNull(),
  },
  (t) => [
    check(
      'policy_lifecycle_targets_event_xor',
      sql`(${t.cancellationId} IS NOT NULL) != (${t.voidEventId} IS NOT NULL)`,
    ),
    check(
      'policy_lifecycle_targets_target_xor',
      sql`(${t.renewalId} IS NOT NULL) != (${t.taskId} IS NOT NULL)`,
    ),
    check(
      'policy_lifecycle_targets_version',
      sql`${t.beforeVersion}>=1 AND ${t.afterVersion}=${t.beforeVersion}+1`,
    ),
    uniqueIndex('policy_lifecycle_targets_cancel_renewal_uq').on(t.cancellationId, t.renewalId),
    uniqueIndex('policy_lifecycle_targets_cancel_task_uq').on(t.cancellationId, t.taskId),
    uniqueIndex('policy_lifecycle_targets_void_renewal_uq').on(t.voidEventId, t.renewalId),
    uniqueIndex('policy_lifecycle_targets_void_task_uq').on(t.voidEventId, t.taskId),
    foreignKey({
      columns: [t.agencyId, t.cancellationId],
      foreignColumns: [policyCancellations.agencyId, policyCancellations.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.agencyId, t.voidEventId],
      foreignColumns: [policyVoidEvents.agencyId, policyVoidEvents.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.agencyId, t.renewalId],
      foreignColumns: [renewalOpportunities.agencyId, renewalOpportunities.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.agencyId, t.taskId],
      foreignColumns: [tasks.agencyId, tasks.id],
    }).onDelete('restrict'),
  ],
);
