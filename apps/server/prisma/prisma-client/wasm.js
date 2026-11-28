
Object.defineProperty(exports, "__esModule", { value: true });

const {
  Decimal,
  objectEnumValues,
  makeStrictEnum,
  Public,
  getRuntime,
  skip
} = require('./runtime/index-browser.js')


const Prisma = {}

exports.Prisma = Prisma
exports.$Enums = {}

/**
 * Prisma Client JS version: 5.22.0
 * Query Engine version: 605197351a3c8bdd595af2d2a9bc3025bca48ea2
 */
Prisma.prismaVersion = {
  client: "5.22.0",
  engine: "605197351a3c8bdd595af2d2a9bc3025bca48ea2"
}

Prisma.PrismaClientKnownRequestError = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`PrismaClientKnownRequestError is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)};
Prisma.PrismaClientUnknownRequestError = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`PrismaClientUnknownRequestError is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.PrismaClientRustPanicError = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`PrismaClientRustPanicError is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.PrismaClientInitializationError = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`PrismaClientInitializationError is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.PrismaClientValidationError = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`PrismaClientValidationError is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.NotFoundError = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`NotFoundError is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.Decimal = Decimal

/**
 * Re-export of sql-template-tag
 */
Prisma.sql = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`sqltag is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.empty = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`empty is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.join = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`join is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.raw = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`raw is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.validator = Public.validator

/**
* Extensions
*/
Prisma.getExtensionContext = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`Extensions.getExtensionContext is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}
Prisma.defineExtension = () => {
  const runtimeName = getRuntime().prettyName;
  throw new Error(`Extensions.defineExtension is unable to run in this browser environment, or has been bundled for the browser (running in ${runtimeName}).
In case this error is unexpected for you, please report it in https://pris.ly/prisma-prisma-bug-report`,
)}

/**
 * Shorthand utilities for JSON filtering
 */
Prisma.DbNull = objectEnumValues.instances.DbNull
Prisma.JsonNull = objectEnumValues.instances.JsonNull
Prisma.AnyNull = objectEnumValues.instances.AnyNull

Prisma.NullTypes = {
  DbNull: objectEnumValues.classes.DbNull,
  JsonNull: objectEnumValues.classes.JsonNull,
  AnyNull: objectEnumValues.classes.AnyNull
}



/**
 * Enums
 */

exports.Prisma.TransactionIsolationLevel = makeStrictEnum({
  ReadUncommitted: 'ReadUncommitted',
  ReadCommitted: 'ReadCommitted',
  RepeatableRead: 'RepeatableRead',
  Serializable: 'Serializable'
});

exports.Prisma.RegionScalarFieldEnum = {
  id: 'id',
  code: 'code',
  name: 'name',
  level: 'level',
  regionPath: 'regionPath',
  parentId: 'parentId'
};

exports.Prisma.UserScalarFieldEnum = {
  id: 'id',
  phone: 'phone',
  wxOpenid: 'wxOpenid',
  qqOpenid: 'qqOpenid',
  password: 'password',
  nickname: 'nickname',
  avatar: 'avatar',
  realName: 'realName',
  idCard: 'idCard',
  idCardFront: 'idCardFront',
  idCardBack: 'idCardBack',
  realNameStatus: 'realNameStatus',
  realNameVerifiedAt: 'realNameVerifiedAt',
  bio: 'bio',
  email: 'email',
  vipLevel: 'vipLevel',
  locale: 'locale',
  role: 'role',
  lastLoginAt: 'lastLoginAt',
  points: 'points',
  totalSpent: 'totalSpent',
  userBalance: 'userBalance',
  followingProviderCount: 'followingProviderCount',
  serviceRoles: 'serviceRoles',
  pendingServiceRoles: 'pendingServiceRoles',
  providerStatus: 'providerStatus',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  regionId: 'regionId',
  resetTokenHash: 'resetTokenHash',
  resetTokenExpiry: 'resetTokenExpiry',
  resetTokenUsed: 'resetTokenUsed',
  agentId: 'agentId',
  regionPath: 'regionPath',
  status: 'status',
  isZombie: 'isZombie',
  zombieAt: 'zombieAt',
  suspendedAt: 'suspendedAt',
  suspendedReason: 'suspendedReason',
  pendingRoleChangeId: 'pendingRoleChangeId',
  agentTier: 'agentTier',
  providerTier: 'providerTier',
  tierScore: 'tierScore',
  tierUpdatedAt: 'tierUpdatedAt',
  unionid: 'unionid',
  memberLevel: 'memberLevel',
  gender: 'gender',
  contactAddress: 'contactAddress',
  birthday: 'birthday',
  formalizedAt: 'formalizedAt',
  memberState: 'memberState',
  memberStateUpdatedAt: 'memberStateUpdatedAt',
  stateVersion: 'stateVersion',
  registrationRole: 'registrationRole',
  nation: 'nation',
  idCardBirthDate: 'idCardBirthDate',
  idCardAddress: 'idCardAddress',
  idCardExpire: 'idCardExpire',
  idCardLongTerm: 'idCardLongTerm',
  identityMaterialVerified: 'identityMaterialVerified',
  identityMaterialVerifiedAt: 'identityMaterialVerifiedAt',
  identityMaterialCheckStatus: 'identityMaterialCheckStatus',
  identityMaterialCheckMessage: 'identityMaterialCheckMessage'
};

exports.Prisma.AgentLicenseScalarFieldEnum = {
  id: 'id',
  ownerId: 'ownerId',
  licNo: 'licNo',
  name: 'name',
  type: 'type',
  certNo: 'certNo',
  issuer: 'issuer',
  validFrom: 'validFrom',
  validTo: 'validTo',
  longTerm: 'longTerm',
  expireRemind: 'expireRemind',
  status: 'status',
  description: 'description',
  attachments: 'attachments',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.BusinessApplicationScalarFieldEnum = {
  id: 'id',
  code: 'code',
  applicantId: 'applicantId',
  businessName: 'businessName',
  businessTypes: 'businessTypes',
  scopeRegionPath: 'scopeRegionPath',
  scopeTargets: 'scopeTargets',
  validFrom: 'validFrom',
  validUntil: 'validUntil',
  capabilityProof: 'capabilityProof',
  description: 'description',
  agreementAccepted: 'agreementAccepted',
  status: 'status',
  reason: 'reason',
  reviewNote: 'reviewNote',
  reviewedById: 'reviewedById',
  reviewedAt: 'reviewedAt',
  stageEnteredAt: 'stageEnteredAt',
  cycle: 'cycle',
  settlementStatus: 'settlementStatus',
  settlementError: 'settlementError',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.BusinessTransitionScalarFieldEnum = {
  id: 'id',
  applicationId: 'applicationId',
  fromStatus: 'fromStatus',
  toStatus: 'toStatus',
  action: 'action',
  actorId: 'actorId',
  actorRole: 'actorRole',
  actorName: 'actorName',
  reason: 'reason',
  snapshot: 'snapshot',
  idempotencyKey: 'idempotencyKey',
  createdAt: 'createdAt'
};

exports.Prisma.UserFeatureGrantScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  featureKey: 'featureKey',
  businessTypeCodes: 'businessTypeCodes',
  sourceApplicationId: 'sourceApplicationId',
  scopeRegionPath: 'scopeRegionPath',
  validFrom: 'validFrom',
  validUntil: 'validUntil',
  status: 'status',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.IdentityMaterialCheckScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  frontKey: 'frontKey',
  backKey: 'backKey',
  result: 'result',
  confidence: 'confidence',
  simulated: 'simulated',
  frontFields: 'frontFields',
  backFields: 'backFields',
  message: 'message',
  createdAt: 'createdAt'
};

exports.Prisma.ProjectScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  title: 'title',
  cover: 'cover',
  status: 'status',
  reviewStatus: 'reviewStatus',
  reviewedBy: 'reviewedBy',
  reviewedAt: 'reviewedAt',
  reviewStage: 'reviewStage',
  redlineCategory: 'redlineCategory',
  reviewNote: 'reviewNote',
  publishCode: 'publishCode',
  schema: 'schema',
  draftSchema: 'draftSchema',
  version: 'version',
  viewCount: 'viewCount',
  templateId: 'templateId',
  deletedAt: 'deletedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.TemplateScalarFieldEnum = {
  id: 'id',
  name: 'name',
  category: 'category',
  tags: 'tags',
  cover: 'cover',
  schema: 'schema',
  draftSchema: 'draftSchema',
  draftUpdatedAt: 'draftUpdatedAt',
  liveVersion: 'liveVersion',
  isOfficial: 'isOfficial',
  useCount: 'useCount',
  authorId: 'authorId',
  status: 'status',
  reviewNote: 'reviewNote',
  reviewedBy: 'reviewedBy',
  reviewedAt: 'reviewedAt',
  reviewStage: 'reviewStage',
  redlineCategory: 'redlineCategory',
  price: 'price',
  currency: 'currency',
  paidFonts: 'paidFonts',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.RedlineWordScalarFieldEnum = {
  id: 'id',
  word: 'word',
  category: 'category',
  enabled: 'enabled',
  createdAt: 'createdAt'
};

exports.Prisma.FontScalarFieldEnum = {
  id: 'id',
  family: 'family',
  displayName: 'displayName',
  files: 'files',
  isPaid: 'isPaid',
  category: 'category',
  sortOrder: 'sortOrder',
  createdAt: 'createdAt'
};

exports.Prisma.ProjectVersionScalarFieldEnum = {
  id: 'id',
  projectId: 'projectId',
  schema: 'schema',
  createdAt: 'createdAt'
};

exports.Prisma.AssetScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  url: 'url',
  name: 'name',
  type: 'type',
  storageKey: 'storageKey',
  mime: 'mime',
  compressed: 'compressed',
  sha256: 'sha256',
  derivedFrom: 'derivedFrom',
  status: 'status',
  deletedAt: 'deletedAt',
  durationMs: 'durationMs',
  origin: 'origin',
  size: 'size',
  width: 'width',
  height: 'height',
  createdAt: 'createdAt'
};

exports.Prisma.AssetShareScalarFieldEnum = {
  id: 'id',
  assetId: 'assetId',
  targetType: 'targetType',
  targetId: 'targetId',
  ownerId: 'ownerId',
  sharedAt: 'sharedAt',
  revokedAt: 'revokedAt'
};

exports.Prisma.AssetShareHideScalarFieldEnum = {
  id: 'id',
  shareId: 'shareId',
  userId: 'userId',
  hiddenAt: 'hiddenAt'
};

exports.Prisma.WorkImageRefScalarFieldEnum = {
  id: 'id',
  workId: 'workId',
  assetId: 'assetId',
  usage: 'usage',
  crop: 'crop',
  zIndex: 'zIndex',
  createdAt: 'createdAt'
};

exports.Prisma.TemplateOrderScalarFieldEnum = {
  id: 'id',
  orderNo: 'orderNo',
  buyerId: 'buyerId',
  templateId: 'templateId',
  amount: 'amount',
  platformFee: 'platformFee',
  designerIncome: 'designerIncome',
  status: 'status',
  serviceStatus: 'serviceStatus',
  agentId: 'agentId',
  agentIncome: 'agentIncome',
  createdAt: 'createdAt'
};

exports.Prisma.ProviderWalletScalarFieldEnum = {
  id: 'id',
  providerId: 'providerId',
  balance: 'balance',
  frozen: 'frozen',
  totalIncome: 'totalIncome',
  withdrawn: 'withdrawn',
  updatedAt: 'updatedAt'
};

exports.Prisma.WithdrawalScalarFieldEnum = {
  id: 'id',
  ownerType: 'ownerType',
  providerId: 'providerId',
  agentId: 'agentId',
  walletId: 'walletId',
  amount: 'amount',
  currency: 'currency',
  status: 'status',
  reviewStage: 'reviewStage',
  agentReviewedById: 'agentReviewedById',
  agentReviewedAt: 'agentReviewedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  flowTicketId: 'flowTicketId'
};

exports.Prisma.TemplateAppealScalarFieldEnum = {
  id: 'id',
  templateId: 'templateId',
  providerId: 'providerId',
  reason: 'reason',
  status: 'status',
  adminNote: 'adminNote',
  reviewedBy: 'reviewedBy',
  reviewedAt: 'reviewedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.TicketScalarFieldEnum = {
  id: 'id',
  type: 'type',
  title: 'title',
  content: 'content',
  status: 'status',
  regionPath: 'regionPath',
  reporterId: 'reporterId',
  reporterRole: 'reporterRole',
  targetId: 'targetId',
  assigneeId: 'assigneeId',
  assigneeRole: 'assigneeRole',
  escalatedTo: 'escalatedTo',
  escalatedAt: 'escalatedAt',
  resolvedAt: 'resolvedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.MessageScalarFieldEnum = {
  id: 'id',
  type: 'type',
  scope: 'scope',
  title: 'title',
  content: 'content',
  status: 'status',
  authorId: 'authorId',
  authorRole: 'authorRole',
  regionPath: 'regionPath',
  targetRole: 'targetRole',
  approvedBy: 'approvedBy',
  approvedAt: 'approvedAt',
  rejectNote: 'rejectNote',
  recipientId: 'recipientId',
  bizType: 'bizType',
  bizId: 'bizId',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.ReviewScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  orderId: 'orderId',
  providerId: 'providerId',
  rating: 'rating',
  content: 'content',
  reply: 'reply',
  replyRating: 'replyRating',
  replyAt: 'replyAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.MessageReadScalarFieldEnum = {
  id: 'id',
  messageId: 'messageId',
  userId: 'userId',
  readAt: 'readAt'
};

exports.Prisma.QualificationApplicationScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  kind: 'kind',
  status: 'status',
  reason: 'reason',
  serviceScopes: 'serviceScopes',
  regionPath: 'regionPath',
  regionLabel: 'regionLabel',
  applicantName: 'applicantName',
  phone: 'phone',
  certType: 'certType',
  certNo: 'certNo',
  certExpire: 'certExpire',
  certLongTerm: 'certLongTerm',
  issuer: 'issuer',
  attachments: 'attachments',
  reviewNote: 'reviewNote',
  firstReviewedById: 'firstReviewedById',
  firstReviewedAt: 'firstReviewedAt',
  finalReviewedById: 'finalReviewedById',
  finalReviewedAt: 'finalReviewedAt',
  materialSubmittedAt: 'materialSubmittedAt',
  resubmitOfId: 'resubmitOfId',
  riskFlags: 'riskFlags',
  notifiedAt: 'notifiedAt',
  code: 'code',
  settleStatus: 'settleStatus',
  settleError: 'settleError',
  settledAt: 'settledAt',
  stageEnteredAt: 'stageEnteredAt',
  flowTicketId: 'flowTicketId',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  applicantRoleAtSubmission: 'applicantRoleAtSubmission',
  supersededById: 'supersededById'
};

exports.Prisma.QualificationTransitionScalarFieldEnum = {
  id: 'id',
  applicationId: 'applicationId',
  fromStatus: 'fromStatus',
  toStatus: 'toStatus',
  action: 'action',
  actorId: 'actorId',
  actorRole: 'actorRole',
  actorName: 'actorName',
  reason: 'reason',
  snapshot: 'snapshot',
  idempotencyKey: 'idempotencyKey',
  createdAt: 'createdAt'
};

exports.Prisma.QualificationStageCheckScalarFieldEnum = {
  id: 'id',
  applicationId: 'applicationId',
  stage: 'stage',
  itemCode: 'itemCode',
  passed: 'passed',
  level: 'level',
  detail: 'detail',
  checkedAt: 'checkedAt'
};

exports.Prisma.RecruitLeadScalarFieldEnum = {
  id: 'id',
  name: 'name',
  phone: 'phone',
  regionPath: 'regionPath',
  regionLabel: 'regionLabel',
  intro: 'intro',
  stage: 'stage',
  ownerAgentId: 'ownerAgentId',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  flowTicketId: 'flowTicketId'
};

exports.Prisma.WalletLogScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  type: 'type',
  amount: 'amount',
  balanceAfter: 'balanceAfter',
  status: 'status',
  note: 'note',
  createdAt: 'createdAt'
};

exports.Prisma.AgentWalletScalarFieldEnum = {
  id: 'id',
  agentId: 'agentId',
  balance: 'balance',
  frozen: 'frozen',
  totalIncome: 'totalIncome',
  withdrawn: 'withdrawn',
  updatedAt: 'updatedAt'
};

exports.Prisma.AgentWalletLogScalarFieldEnum = {
  id: 'id',
  agentId: 'agentId',
  type: 'type',
  amount: 'amount',
  balanceAfter: 'balanceAfter',
  refType: 'refType',
  refId: 'refId',
  note: 'note',
  createdAt: 'createdAt'
};

exports.Prisma.CouponScalarFieldEnum = {
  id: 'id',
  code: 'code',
  name: 'name',
  amount: 'amount',
  benefit: 'benefit',
  minSpend: 'minSpend',
  condition: 'condition',
  tier: 'tier',
  validFrom: 'validFrom',
  validUntil: 'validUntil',
  createdAt: 'createdAt'
};

exports.Prisma.UserCouponScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  couponId: 'couponId',
  status: 'status',
  receivedAt: 'receivedAt',
  usedAt: 'usedAt'
};

exports.Prisma.ProviderScheduleScalarFieldEnum = {
  id: 'id',
  providerId: 'providerId',
  date: 'date',
  period: 'period',
  serviceType: 'serviceType',
  status: 'status',
  orderId: 'orderId',
  customer: 'customer',
  note: 'note',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.ProviderContractScalarFieldEnum = {
  id: 'id',
  providerId: 'providerId',
  contractNo: 'contractNo',
  type: 'type',
  name: 'name',
  partyA: 'partyA',
  serviceType: 'serviceType',
  businessMode: 'businessMode',
  region: 'region',
  exclusive: 'exclusive',
  platformRate: 'platformRate',
  deposit: 'deposit',
  settlePeriod: 'settlePeriod',
  signStage: 'signStage',
  signDate: 'signDate',
  expireDate: 'expireDate',
  negotiation: 'negotiation',
  attachments: 'attachments',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.OrgStaffScalarFieldEnum = {
  id: 'id',
  orgType: 'orgType',
  orgId: 'orgId',
  userId: 'userId',
  memberNo: 'memberNo',
  name: 'name',
  phone: 'phone',
  accountStatus: 'accountStatus',
  exitedAt: 'exitedAt',
  serviceType: 'serviceType',
  staffRole: 'staffRole',
  duties: 'duties',
  funcPerms: 'funcPerms',
  dataScope: 'dataScope',
  personality: 'personality',
  deptId: 'deptId',
  templateId: 'templateId',
  templateIds: 'templateIds',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.TeamJoinApplicationScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  orgType: 'orgType',
  orgId: 'orgId',
  regionPath: 'regionPath',
  regionLabel: 'regionLabel',
  reason: 'reason',
  status: 'status',
  reviewNote: 'reviewNote',
  reviewerId: 'reviewerId',
  reviewedAt: 'reviewedAt',
  staffId: 'staffId',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  applicantRoleAtSubmission: 'applicantRoleAtSubmission',
  flowTicketId: 'flowTicketId'
};

exports.Prisma.TeamJoinTransitionScalarFieldEnum = {
  id: 'id',
  applicationId: 'applicationId',
  fromStatus: 'fromStatus',
  toStatus: 'toStatus',
  action: 'action',
  actorId: 'actorId',
  actorRole: 'actorRole',
  actorName: 'actorName',
  reason: 'reason',
  snapshot: 'snapshot',
  idempotencyKey: 'idempotencyKey',
  createdAt: 'createdAt'
};

exports.Prisma.RoleDowngradeApplicationScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  fromRole: 'fromRole',
  targetRole: 'targetRole',
  reason: 'reason',
  successorId: 'successorId',
  toAdmin: 'toAdmin',
  status: 'status',
  frozenAt: 'frozenAt',
  code: 'code',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.RoleDowngradeTransitionScalarFieldEnum = {
  id: 'id',
  applicationId: 'applicationId',
  fromStatus: 'fromStatus',
  toStatus: 'toStatus',
  action: 'action',
  actorId: 'actorId',
  actorRole: 'actorRole',
  actorName: 'actorName',
  reason: 'reason',
  snapshot: 'snapshot',
  idempotencyKey: 'idempotencyKey',
  createdAt: 'createdAt'
};

exports.Prisma.RoleDowngradeStageCheckScalarFieldEnum = {
  id: 'id',
  applicationId: 'applicationId',
  stage: 'stage',
  itemCode: 'itemCode',
  passed: 'passed',
  level: 'level',
  detail: 'detail',
  checkedAt: 'checkedAt'
};

exports.Prisma.RoleHistoryScalarFieldEnum = {
  id: 'id',
  userId: 'userId',
  action: 'action',
  fromRole: 'fromRole',
  toRole: 'toRole',
  reason: 'reason',
  operatorId: 'operatorId',
  operatorRole: 'operatorRole',
  refId: 'refId',
  snapshot: 'snapshot',
  createdAt: 'createdAt'
};

exports.Prisma.ProviderClientScalarFieldEnum = {
  id: 'id',
  providerId: 'providerId',
  clientNo: 'clientNo',
  name: 'name',
  phone: 'phone',
  totalSpend: 'totalSpend',
  lastService: 'lastService',
  tags: 'tags',
  prefs: 'prefs',
  channels: 'channels',
  interactions: 'interactions',
  lastMaintain: 'lastMaintain',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.ProviderClientReachScalarFieldEnum = {
  id: 'id',
  providerId: 'providerId',
  clientId: 'clientId',
  clientNo: 'clientNo',
  type: 'type',
  channel: 'channel',
  amount: 'amount',
  validTo: 'validTo',
  subject: 'subject',
  content: 'content',
  createdAt: 'createdAt'
};

exports.Prisma.AuditLogScalarFieldEnum = {
  id: 'id',
  actorId: 'actorId',
  actorRole: 'actorRole',
  action: 'action',
  targetType: 'targetType',
  targetId: 'targetId',
  reason: 'reason',
  before: 'before',
  after: 'after',
  createdAt: 'createdAt'
};

exports.Prisma.ProviderLicenseScalarFieldEnum = {
  id: 'id',
  providerId: 'providerId',
  licNo: 'licNo',
  name: 'name',
  type: 'type',
  certNo: 'certNo',
  issuer: 'issuer',
  validFrom: 'validFrom',
  validTo: 'validTo',
  longTerm: 'longTerm',
  expireRemind: 'expireRemind',
  status: 'status',
  description: 'description',
  attachments: 'attachments',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.PlatformFeeConfigScalarFieldEnum = {
  id: 'id',
  platformRate: 'platformRate',
  agentRate: 'agentRate',
  providerRate: 'providerRate',
  settlePeriod: 'settlePeriod',
  categoryRates: 'categoryRates',
  minWithdrawCents: 'minWithdrawCents',
  updatedBy: 'updatedBy',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.GuestListScalarFieldEnum = {
  id: 'id',
  ownerId: 'ownerId',
  ownerType: 'ownerType',
  orgId: 'orgId',
  clientId: 'clientId',
  name: 'name',
  columnDefs: 'columnDefs',
  sourceCircleId: 'sourceCircleId',
  deletedAt: 'deletedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.GuestRecordScalarFieldEnum = {
  id: 'id',
  listId: 'listId',
  seq: 'seq',
  data: 'data',
  deletedAt: 'deletedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.BatchRenderProjectScalarFieldEnum = {
  id: 'id',
  ownerId: 'ownerId',
  ownerType: 'ownerType',
  orgId: 'orgId',
  clientId: 'clientId',
  listId: 'listId',
  templateId: 'templateId',
  state: 'state',
  freeRendered: 'freeRendered',
  purchasedHeadcount: 'purchasedHeadcount',
  paidRendered: 'paidRendered',
  lockedAt: 'lockedAt',
  variableMapping: 'variableMapping',
  elementBindings: 'elementBindings',
  editedRecordIds: 'editedRecordIds',
  renderCounts: 'renderCounts',
  purchasedRerender: 'purchasedRerender',
  deletedAt: 'deletedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.RenderSnapshotScalarFieldEnum = {
  projectId: 'projectId',
  listId: 'listId',
  recordIds: 'recordIds',
  renderedData: 'renderedData',
  templateId: 'templateId',
  templateVersion: 'templateVersion',
  lockedAt: 'lockedAt',
  variableMapping: 'variableMapping'
};

exports.Prisma.GuestListSelectionScalarFieldEnum = {
  projectId: 'projectId',
  listId: 'listId',
  selectedRecordIds: 'selectedRecordIds',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.RenderJobScalarFieldEnum = {
  id: 'id',
  projectId: 'projectId',
  status: 'status',
  mode: 'mode',
  targetRecordIds: 'targetRecordIds',
  progress: 'progress',
  total: 'total',
  resultUrls: 'resultUrls',
  error: 'error',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.GuestListFieldDesignScalarFieldEnum = {
  id: 'id',
  ownerType: 'ownerType',
  ownerId: 'ownerId',
  fields: 'fields',
  version: 'version',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.GuestTemplateScalarFieldEnum = {
  id: 'id',
  ownerType: 'ownerType',
  ownerId: 'ownerId',
  name: 'name',
  fields: 'fields',
  isSystem: 'isSystem',
  seq: 'seq',
  version: 'version',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.PlaceholderRegistryScalarFieldEnum = {
  id: 'id',
  key: 'key',
  type: 'type',
  sortOrder: 'sortOrder',
  label: 'label',
  hint: 'hint',
  defaultValue: 'defaultValue',
  scope: 'scope',
  source: 'source',
  requiredDef: 'requiredDef',
  status: 'status',
  legacy: 'legacy',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.MarketingGroupScalarFieldEnum = {
  id: 'id',
  providerId: 'providerId',
  name: 'name',
  description: 'description',
  scene: 'scene',
  sortOrder: 'sortOrder',
  projectId: 'projectId',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.MarketingGroupMemberScalarFieldEnum = {
  id: 'id',
  groupId: 'groupId',
  memberType: 'memberType',
  memberId: 'memberId',
  label: 'label',
  sortOrder: 'sortOrder',
  createdAt: 'createdAt'
};

exports.Prisma.SocialCircleScalarFieldEnum = {
  id: 'id',
  ownerId: 'ownerId',
  ownerType: 'ownerType',
  orgId: 'orgId',
  clientId: 'clientId',
  name: 'name',
  type: 'type',
  description: 'description',
  tags: 'tags',
  visibility: 'visibility',
  collectFieldDefs: 'collectFieldDefs',
  archivedAt: 'archivedAt',
  deletedAt: 'deletedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.CircleMemberScalarFieldEnum = {
  id: 'id',
  circleId: 'circleId',
  userId: 'userId',
  identity: 'identity',
  memberName: 'memberName',
  memberTitle: 'memberTitle',
  relation: 'relation',
  gender: 'gender',
  phoneEnc: 'phoneEnc',
  unit: 'unit',
  wechat: 'wechat',
  qq: 'qq',
  address: 'address',
  extra: 'extra',
  isCreator: 'isCreator',
  guestVisible: 'guestVisible',
  hidden: 'hidden',
  joinSource: 'joinSource',
  remark: 'remark',
  status: 'status',
  joinedAt: 'joinedAt',
  leftAt: 'leftAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.InvitationActivityScalarFieldEnum = {
  id: 'id',
  ownerId: 'ownerId',
  ownerType: 'ownerType',
  orgId: 'orgId',
  clientId: 'clientId',
  circleId: 'circleId',
  listId: 'listId',
  templateId: 'templateId',
  renderProjectId: 'renderProjectId',
  title: 'title',
  type: 'type',
  groomName: 'groomName',
  brideName: 'brideName',
  activityDate: 'activityDate',
  ceremonyAt: 'ceremonyAt',
  banquetAt: 'banquetAt',
  venueName: 'venueName',
  venueAddress: 'venueAddress',
  venueLat: 'venueLat',
  venueLng: 'venueLng',
  hostName: 'hostName',
  collectFieldDefs: 'collectFieldDefs',
  shareCode: 'shareCode',
  status: 'status',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.ActivityGuestScalarFieldEnum = {
  id: 'id',
  activityId: 'activityId',
  recordId: 'recordId',
  circleMemberId: 'circleMemberId',
  userId: 'userId',
  inviteCode: 'inviteCode',
  guestName: 'guestName',
  phoneEnc: 'phoneEnc',
  wxOpenid: 'wxOpenid',
  unionid: 'unionid',
  provisionalProfile: 'provisionalProfile',
  subscribeAuth: 'subscribeAuth',
  subscribeTplId: 'subscribeTplId',
  subscribeGrantedAt: 'subscribeGrantedAt',
  pushStatus: 'pushStatus',
  pushedAt: 'pushedAt',
  firstViewedAt: 'firstViewedAt',
  rsvpSubmitted: 'rsvpSubmitted',
  rsvpAt: 'rsvpAt',
  rsvpData: 'rsvpData',
  joinedCircleAt: 'joinedCircleAt',
  tableNo: 'tableNo',
  shareSubmittedAt: 'shareSubmittedAt',
  remark: 'remark',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.ActivityInteractionScalarFieldEnum = {
  id: 'id',
  activityId: 'activityId',
  guestId: 'guestId',
  userId: 'userId',
  type: 'type',
  content: 'content',
  amountCents: 'amountCents',
  isAnonymous: 'isAnonymous',
  replyRemark: 'replyRemark',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.RecycleItemScalarFieldEnum = {
  id: 'id',
  contentType: 'contentType',
  contentId: 'contentId',
  contentName: 'contentName',
  ownerId: 'ownerId',
  ownerType: 'ownerType',
  orgId: 'orgId',
  clientId: 'clientId',
  deletedAt: 'deletedAt',
  meta: 'meta',
  createdAt: 'createdAt'
};

exports.Prisma.CircleShareScalarFieldEnum = {
  id: 'id',
  circleId: 'circleId',
  shareKind: 'shareKind',
  targetId: 'targetId',
  ownerId: 'ownerId',
  ownerType: 'ownerType',
  orgId: 'orgId',
  clientId: 'clientId',
  fieldKeys: 'fieldKeys',
  memberIds: 'memberIds',
  sharedAt: 'sharedAt',
  revokedAt: 'revokedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.QualificationOperationalConfigScalarFieldEnum = {
  id: 'id',
  slaFirstReviewHours: 'slaFirstReviewHours',
  slaFinalReviewHours: 'slaFinalReviewHours',
  scanEnabled: 'scanEnabled',
  scanIntervalMs: 'scanIntervalMs',
  scanPageSize: 'scanPageSize',
  escalateToAdmin: 'escalateToAdmin',
  remindCooldownHours: 'remindCooldownHours',
  updatedAt: 'updatedAt',
  updatedBy: 'updatedBy'
};

exports.Prisma.FlowTicketScalarFieldEnum = {
  id: 'id',
  code: 'code',
  kind: 'kind',
  status: 'status',
  defVersion: 'defVersion',
  version: 'version',
  title: 'title',
  titleKey: 'titleKey',
  titleParams: 'titleParams',
  summary: 'summary',
  initiatorId: 'initiatorId',
  initiatorRole: 'initiatorRole',
  counterpartRole: 'counterpartRole',
  handlerId: 'handlerId',
  regionPath: 'regionPath',
  priority: 'priority',
  reviewRound: 'reviewRound',
  signCursor: 'signCursor',
  bizDomain: 'bizDomain',
  bizId: 'bizId',
  riskFlags: 'riskFlags',
  stageEnteredAt: 'stageEnteredAt',
  expiresAt: 'expiresAt',
  closedReason: 'closedReason',
  remindedAt: 'remindedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.FlowTransitionScalarFieldEnum = {
  id: 'id',
  ticketId: 'ticketId',
  seq: 'seq',
  fromStatus: 'fromStatus',
  toStatus: 'toStatus',
  action: 'action',
  actorId: 'actorId',
  actorRole: 'actorRole',
  actorRegionPath: 'actorRegionPath',
  reason: 'reason',
  reasonCode: 'reasonCode',
  attachmentIds: 'attachmentIds',
  snapshot: 'snapshot',
  idempotencyKey: 'idempotencyKey',
  notifyStatus: 'notifyStatus',
  createdAt: 'createdAt'
};

exports.Prisma.FlowAttachmentScalarFieldEnum = {
  id: 'id',
  ticketId: 'ticketId',
  transitionId: 'transitionId',
  assetId: 'assetId',
  ownerId: 'ownerId',
  ownerRole: 'ownerRole',
  category: 'category',
  label: 'label',
  createdAt: 'createdAt'
};

exports.Prisma.FlowParticipantScalarFieldEnum = {
  id: 'id',
  ticketId: 'ticketId',
  userId: 'userId',
  role: 'role',
  seat: 'seat',
  signOrder: 'signOrder',
  createdAt: 'createdAt'
};

exports.Prisma.FlowSignRecordScalarFieldEnum = {
  id: 'id',
  ticketId: 'ticketId',
  transitionId: 'transitionId',
  signerId: 'signerId',
  signerRole: 'signerRole',
  order: 'order',
  contentHash: 'contentHash',
  assetId: 'assetId',
  signedAt: 'signedAt',
  method: 'method',
  ip: 'ip',
  userAgent: 'userAgent'
};

exports.Prisma.FlowOperationalConfigScalarFieldEnum = {
  id: 'id',
  scanEnabled: 'scanEnabled',
  scanIntervalMs: 'scanIntervalMs',
  scanPageSize: 'scanPageSize',
  scanMaxActionsPerRun: 'scanMaxActionsPerRun',
  expireScanEnabled: 'expireScanEnabled',
  escalateToAdmin: 'escalateToAdmin',
  remindCooldownHours: 'remindCooldownHours',
  orphanTtlHours: 'orphanTtlHours',
  defaultPageSize: 'defaultPageSize',
  maxPageSize: 'maxPageSize',
  maxBatchReview: 'maxBatchReview',
  notifyStrict: 'notifyStrict',
  slaOverrides: 'slaOverrides',
  updatedAt: 'updatedAt',
  updatedBy: 'updatedBy'
};

exports.Prisma.AiProviderConfigScalarFieldEnum = {
  id: 'id',
  name: 'name',
  vendor: 'vendor',
  baseUrl: 'baseUrl',
  apiKey: 'apiKey',
  model: 'model',
  isDefault: 'isDefault',
  extra: 'extra',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.AiRenderRoleScalarFieldEnum = {
  id: 'id',
  key: 'key',
  name: 'name',
  scene: 'scene',
  persona: 'persona',
  defaultTone: 'defaultTone',
  constraints: 'constraints',
  enabled: 'enabled',
  priority: 'priority',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.ProfileTagScalarFieldEnum = {
  id: 'id',
  code: 'code',
  dimension: 'dimension',
  level: 'level',
  parentCode: 'parentCode',
  labels: 'labels',
  definition: 'definition',
  positives: 'positives',
  negatives: 'negatives',
  sourceType: 'sourceType',
  sensitivity: 'sensitivity',
  viewScope: 'viewScope',
  status: 'status',
  version: 'version',
  effectiveFrom: 'effectiveFrom',
  effectiveTo: 'effectiveTo',
  sortOrder: 'sortOrder',
  remark: 'remark',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.ProfileTagVersionScalarFieldEnum = {
  id: 'id',
  tagId: 'tagId',
  version: 'version',
  snapshot: 'snapshot',
  reason: 'reason',
  operatorId: 'operatorId',
  createdAt: 'createdAt'
};

exports.Prisma.OrgPostScalarFieldEnum = {
  id: 'id',
  code: 'code',
  name: 'name',
  orgType: 'orgType',
  serviceType: 'serviceType',
  sort: 'sort',
  status: 'status',
  builtin: 'builtin',
  perms: 'perms',
  dataScope: 'dataScope',
  remark: 'remark',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.StaffRoleTemplateScalarFieldEnum = {
  id: 'id',
  orgType: 'orgType',
  orgId: 'orgId',
  name: 'name',
  staffRole: 'staffRole',
  serviceType: 'serviceType',
  funcPerms: 'funcPerms',
  dataScope: 'dataScope',
  isDefault: 'isDefault',
  status: 'status',
  remark: 'remark',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.OrgDeptScalarFieldEnum = {
  id: 'id',
  orgType: 'orgType',
  orgId: 'orgId',
  parentId: 'parentId',
  ancestors: 'ancestors',
  name: 'name',
  orderNum: 'orderNum',
  leaderStaffId: 'leaderStaffId',
  leader: 'leader',
  phone: 'phone',
  email: 'email',
  remark: 'remark',
  status: 'status',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.PlatformDictScalarFieldEnum = {
  id: 'id',
  category: 'category',
  code: 'code',
  name: 'name',
  value: 'value',
  orgType: 'orgType',
  sortOrder: 'sortOrder',
  status: 'status',
  remark: 'remark',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt'
};

exports.Prisma.SortOrder = {
  asc: 'asc',
  desc: 'desc'
};

exports.Prisma.NullableJsonNullValueInput = {
  DbNull: Prisma.DbNull,
  JsonNull: Prisma.JsonNull
};

exports.Prisma.JsonNullValueInput = {
  JsonNull: Prisma.JsonNull
};

exports.Prisma.QueryMode = {
  default: 'default',
  insensitive: 'insensitive'
};

exports.Prisma.NullsOrder = {
  first: 'first',
  last: 'last'
};

exports.Prisma.JsonNullValueFilter = {
  DbNull: Prisma.DbNull,
  JsonNull: Prisma.JsonNull,
  AnyNull: Prisma.AnyNull
};
exports.RealNameStatus = exports.$Enums.RealNameStatus = {
  UNVERIFIED: 'UNVERIFIED',
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED'
};

exports.Role = exports.$Enums.Role = {
  USER: 'USER',
  SERVICE_PROVIDER: 'SERVICE_PROVIDER',
  AGENT: 'AGENT',
  ADMIN: 'ADMIN'
};

exports.ProviderStatus = exports.$Enums.ProviderStatus = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED'
};

exports.UserStatus = exports.$Enums.UserStatus = {
  ACTIVE: 'ACTIVE',
  PENDING_RECHECK: 'PENDING_RECHECK',
  DISABLED: 'DISABLED'
};

exports.MemberLevel = exports.$Enums.MemberLevel = {
  PROVISIONAL: 'PROVISIONAL',
  FORMAL: 'FORMAL'
};

exports.ServiceRole = exports.$Enums.ServiceRole = {
  DESIGN: 'DESIGN',
  PHOTO: 'PHOTO',
  VENUE: 'VENUE',
  FLORAL: 'FLORAL',
  STEWARD: 'STEWARD',
  PERFORM: 'PERFORM'
};

exports.TemplateStatus = exports.$Enums.TemplateStatus = {
  DRAFT: 'DRAFT',
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  TAKEN_DOWN: 'TAKEN_DOWN'
};

exports.TicketType = exports.$Enums.TicketType = {
  COMPLAINT: 'COMPLAINT',
  PRAISE: 'PRAISE',
  SUGGESTION: 'SUGGESTION',
  CONSULT: 'CONSULT',
  APPEAL: 'APPEAL',
  AFTERSALE: 'AFTERSALE',
  OTHER: 'OTHER'
};

exports.TicketStatus = exports.$Enums.TicketStatus = {
  OPEN: 'OPEN',
  NEGOTIATING: 'NEGOTIATING',
  ESCALATED: 'ESCALATED',
  ARBITRATING: 'ARBITRATING',
  CLOSED: 'CLOSED'
};

exports.MessageType = exports.$Enums.MessageType = {
  ANNOUNCEMENT: 'ANNOUNCEMENT',
  NOTICE: 'NOTICE',
  APPEAL: 'APPEAL'
};

exports.MessageScope = exports.$Enums.MessageScope = {
  GLOBAL: 'GLOBAL',
  REGION: 'REGION',
  OWN: 'OWN',
  USER: 'USER'
};

exports.MessageStatus = exports.$Enums.MessageStatus = {
  DRAFT: 'DRAFT',
  PENDING: 'PENDING',
  PUBLISHED: 'PUBLISHED',
  REJECTED: 'REJECTED'
};

exports.FlowKind = exports.$Enums.FlowKind = {
  TEMPLATE_APPROVAL: 'TEMPLATE_APPROVAL',
  BUSINESS_DEVELOPMENT: 'BUSINESS_DEVELOPMENT',
  ROLE_UPGRADE: 'ROLE_UPGRADE',
  CONTRACT_SIGNING: 'CONTRACT_SIGNING',
  AGREEMENT_SUPPLEMENT: 'AGREEMENT_SUPPLEMENT',
  QUALIFICATION_UPLOAD: 'QUALIFICATION_UPLOAD',
  TEAM_JOIN: 'TEAM_JOIN',
  WITHDRAWAL_REVIEW: 'WITHDRAWAL_REVIEW'
};

exports.FlowStatus = exports.$Enums.FlowStatus = {
  DRAFT: 'DRAFT',
  PENDING: 'PENDING',
  IN_REVIEW: 'IN_REVIEW',
  SUPPLEMENT_REQUIRED: 'SUPPLEMENT_REQUIRED',
  SUPPLEMENTING: 'SUPPLEMENTING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  SIGNING: 'SIGNING',
  SIGNED: 'SIGNED',
  COMPLETED: 'COMPLETED',
  WITHDRAWN: 'WITHDRAWN',
  VOIDED: 'VOIDED',
  CLOSED: 'CLOSED'
};

exports.FlowAction = exports.$Enums.FlowAction = {
  CREATE: 'CREATE',
  EDIT: 'EDIT',
  SUBMIT: 'SUBMIT',
  REASSIGN: 'REASSIGN',
  CLAIM: 'CLAIM',
  REQUEST_SUPPLEMENT: 'REQUEST_SUPPLEMENT',
  SUBMIT_SUPPLEMENT: 'SUBMIT_SUPPLEMENT',
  RESUME_REVIEW: 'RESUME_REVIEW',
  APPROVE: 'APPROVE',
  REJECT: 'REJECT',
  WITHDRAW: 'WITHDRAW',
  START_SIGNING: 'START_SIGNING',
  SIGN: 'SIGN',
  DECLINE_SIGN: 'DECLINE_SIGN',
  COMPLETE: 'COMPLETE',
  EXPIRE: 'EXPIRE',
  VOID: 'VOID',
  CLOSE: 'CLOSE',
  REOPEN: 'REOPEN'
};

exports.FlowAttachmentCategory = exports.$Enums.FlowAttachmentCategory = {
  FILE: 'FILE',
  IMAGE: 'IMAGE',
  AUDIO: 'AUDIO',
  VIDEO: 'VIDEO'
};

exports.FlowSeat = exports.$Enums.FlowSeat = {
  INITIATOR: 'INITIATOR',
  COUNTERPART: 'COUNTERPART',
  OBSERVER: 'OBSERVER',
  SIGNATORY: 'SIGNATORY'
};

exports.Prisma.ModelName = {
  Region: 'Region',
  User: 'User',
  AgentLicense: 'AgentLicense',
  BusinessApplication: 'BusinessApplication',
  BusinessTransition: 'BusinessTransition',
  UserFeatureGrant: 'UserFeatureGrant',
  IdentityMaterialCheck: 'IdentityMaterialCheck',
  Project: 'Project',
  Template: 'Template',
  RedlineWord: 'RedlineWord',
  Font: 'Font',
  ProjectVersion: 'ProjectVersion',
  Asset: 'Asset',
  AssetShare: 'AssetShare',
  AssetShareHide: 'AssetShareHide',
  WorkImageRef: 'WorkImageRef',
  TemplateOrder: 'TemplateOrder',
  ProviderWallet: 'ProviderWallet',
  Withdrawal: 'Withdrawal',
  TemplateAppeal: 'TemplateAppeal',
  Ticket: 'Ticket',
  Message: 'Message',
  Review: 'Review',
  MessageRead: 'MessageRead',
  QualificationApplication: 'QualificationApplication',
  QualificationTransition: 'QualificationTransition',
  QualificationStageCheck: 'QualificationStageCheck',
  RecruitLead: 'RecruitLead',
  WalletLog: 'WalletLog',
  AgentWallet: 'AgentWallet',
  AgentWalletLog: 'AgentWalletLog',
  Coupon: 'Coupon',
  UserCoupon: 'UserCoupon',
  ProviderSchedule: 'ProviderSchedule',
  ProviderContract: 'ProviderContract',
  OrgStaff: 'OrgStaff',
  TeamJoinApplication: 'TeamJoinApplication',
  TeamJoinTransition: 'TeamJoinTransition',
  RoleDowngradeApplication: 'RoleDowngradeApplication',
  RoleDowngradeTransition: 'RoleDowngradeTransition',
  RoleDowngradeStageCheck: 'RoleDowngradeStageCheck',
  RoleHistory: 'RoleHistory',
  ProviderClient: 'ProviderClient',
  ProviderClientReach: 'ProviderClientReach',
  AuditLog: 'AuditLog',
  ProviderLicense: 'ProviderLicense',
  PlatformFeeConfig: 'PlatformFeeConfig',
  GuestList: 'GuestList',
  GuestRecord: 'GuestRecord',
  BatchRenderProject: 'BatchRenderProject',
  RenderSnapshot: 'RenderSnapshot',
  GuestListSelection: 'GuestListSelection',
  RenderJob: 'RenderJob',
  GuestListFieldDesign: 'GuestListFieldDesign',
  GuestTemplate: 'GuestTemplate',
  PlaceholderRegistry: 'PlaceholderRegistry',
  MarketingGroup: 'MarketingGroup',
  MarketingGroupMember: 'MarketingGroupMember',
  SocialCircle: 'SocialCircle',
  CircleMember: 'CircleMember',
  InvitationActivity: 'InvitationActivity',
  ActivityGuest: 'ActivityGuest',
  ActivityInteraction: 'ActivityInteraction',
  RecycleItem: 'RecycleItem',
  CircleShare: 'CircleShare',
  QualificationOperationalConfig: 'QualificationOperationalConfig',
  FlowTicket: 'FlowTicket',
  FlowTransition: 'FlowTransition',
  FlowAttachment: 'FlowAttachment',
  FlowParticipant: 'FlowParticipant',
  FlowSignRecord: 'FlowSignRecord',
  FlowOperationalConfig: 'FlowOperationalConfig',
  AiProviderConfig: 'AiProviderConfig',
  AiRenderRole: 'AiRenderRole',
  ProfileTag: 'ProfileTag',
  ProfileTagVersion: 'ProfileTagVersion',
  OrgPost: 'OrgPost',
  StaffRoleTemplate: 'StaffRoleTemplate',
  OrgDept: 'OrgDept',
  PlatformDict: 'PlatformDict'
};

/**
 * This is a stub Prisma Client that will error at runtime if called.
 */
class PrismaClient {
  constructor() {
    return new Proxy(this, {
      get(target, prop) {
        let message
        const runtime = getRuntime()
        if (runtime.isEdge) {
          message = `PrismaClient is not configured to run in ${runtime.prettyName}. In order to run Prisma Client on edge runtime, either:
- Use Prisma Accelerate: https://pris.ly/d/accelerate
- Use Driver Adapters: https://pris.ly/d/driver-adapters
`;
        } else {
          message = 'PrismaClient is unable to run in this browser environment, or has been bundled for the browser (running in `' + runtime.prettyName + '`).'
        }
        
        message += `
If this is unexpected, please open an issue: https://pris.ly/prisma-prisma-bug-report`

        throw new Error(message)
      }
    })
  }
}

exports.PrismaClient = PrismaClient

Object.assign(exports, Prisma)
