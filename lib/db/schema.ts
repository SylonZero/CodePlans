// Barrel export — loads the right schema at runtime based on DB_PROVIDER.
// TypeScript types are anchored to schema.pg (PostgreSQL mode) for full IDE support.
// In SQLite mode the runtime objects come from schema.sqlite; both export the same
// table names so queries work correctly. Minor TS errors in SQLite mode are suppressed
// by next.config.mjs#typescript.ignoreBuildErrors.
/* eslint-disable @typescript-eslint/no-require-imports */
import '@/lib/runtime-env' // resolves DB_PROVIDER from DATABASE_URL when unset

const _schema: typeof import('./schema.pg') =
  process.env.DB_PROVIDER === 'sqlite'
    ? require('./schema.sqlite')
    : require('./schema.pg')

export const {
  specs,
  specLinks,
  specRevisions,
  comments,
  commentMentions,
  reviews,
  reviewParticipants,
  reviewDecisions,
  reviewDeferrals,
  orgSettings,
  productSettings,
  notifications,
  notificationChannels,
  notificationRules,
  notificationPreferences,
  notificationDeliveries,
  notificationMutes,
  specEvents,
  users,
  organizations,
  organizationMembers,
  integrations,
  products,
  assets,
  assetOwners,
  productMembers,
  productAccessGrants,
  assetDependencies,
  codePlans,
  codePlanAssets,
  releases,
  releaseAssets,
  assetDesignLog,
  assetCapabilities,
  assetCapabilityDeliveries,
  recordProposals,
  recordProposalItems,
  workItems,
  workItemCodePlans,
  tasks,
  syncLog,
  apiKeys,
  emailVerificationTokens,
  passwordResetTokens,
  endedSessions,
  // pg enums — undefined in SQLite mode (not used in app code, only in schema definitions)
  userRoleEnum,
  billingTierEnum,
  assetTypeEnum,
  assetHealthEnum,
  assetStatusEnum,
  dependencyTypeEnum,
  codePlanStatusEnum,
  codePlanTypeEnum,
  taskStatusEnum,
  taskPriorityEnum,
  workItemTypeEnum,
  workItemStatusEnum,
  workItemSeverityEnum,
  prStatusEnum,
  releaseStatusEnum,
} = _schema
