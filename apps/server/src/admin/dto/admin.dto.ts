import {
  IsString,
  IsOptional,
  IsIn,
  IsInt,
  Min,
  Max,
  MinLength,
  MaxLength,
  IsObject,
  IsBoolean,
} from 'class-validator';
import type { Role, UserStatus, ProviderStatus } from '../../../prisma/prisma-client';

/** 启用/禁用账号 */
export class UpdateUserStatusDto {
  @IsIn(['ACTIVE', 'DISABLED'])
  status!: UserStatus;
}

/** 分配角色（管理员操作） */
export class AssignRoleDto {
  @IsString()
  role!: Role;
}

/** 列表查询参数 */
export class ListUsersQueryDto {
  @IsOptional()
  page?: string;
  @IsOptional()
  pageSize?: string;
  @IsOptional()
  role?: Role;
  @IsOptional()
  keyword?: string;
  /** 按区域路径前缀过滤（代理商辖区查看用户/服务商时使用） */
  @IsOptional()
  regionPath?: string;
}

/**
 * 编辑服务商（运营端「服务商管理·编辑」弹窗）
 * 四个字段均可选，前端只传发生变化的字段。
 * reason 为编辑理由（必填留痕），与 rejectProvider.reason 一致，仅作审计入参。
 */
export class UpdateProviderReviewDto {
  @IsOptional()
  @IsString()
  nickname?: string;

  @IsOptional()
  @IsString()
  regionId?: string;

  @IsOptional()
  @IsIn(['PENDING', 'APPROVED', 'REJECTED'])
  providerStatus?: ProviderStatus;

  @IsString()
  reason!: string;
}

/**
 * 更新平台分账费率（运营端「财务中心 · 分账费率」页）。
 * 全部字段可选，前端只传发生变化的字段。
 * providerRate 不接收前端入参：恒 = 100 - platformRate - agentRate，由服务端推导落库，
 * 避免三方比例被手工写歪（三者之和必须恒为 100）。
 */
export class UpdateFeeConfigDto {
  /** 平台抽成（百分比整数 0-100） */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  platformRate?: number;

  /** 代理商分账（百分比整数 0-100） */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  agentRate?: number;

  /** 结算周期 */
  @IsOptional()
  @IsIn(['MONTH', 'HALF_MONTH', 'WEEK'])
  settlePeriod?: string;

  /** 类目费率覆盖 { [品类]: 平台抽成百分比 }；未命中的类目回落到 platformRate */
  @IsOptional()
  @IsObject()
  categoryRates?: Record<string, number>;

  /** 最低提现门槛（分），0 表示不限制 */
  @IsOptional()
  @IsInt()
  @Min(0)
  minWithdrawCents?: number;
}

/** 占位符类型枚举 */
export type PlaceholderType = 'text' | 'image' | 'datetime' | 'address';
/** 占位符作用域枚举：record=名单字段型（从 record.data 取数）；batch=批次常量型（生成期一次性填写） */
export type PlaceholderScope = 'record' | 'batch';
/** 占位符状态枚举 */
export type PlaceholderStatus = 'visible' | 'hidden';

/** 列表查询参数（运营端「占位符管理」） */
export class ListPlaceholdersQueryDto {
  @IsOptional()
  type?: PlaceholderType;
  @IsOptional()
  scope?: PlaceholderScope;
  /** 关键字：跨 key 与单语言标签模糊匹配 */
  @IsOptional()
  keyword?: string;
  @IsOptional()
  page?: string;
  @IsOptional()
  pageSize?: string;
}

/** 新建占位符（运营端「占位符管理」）。key 唯一且为 ASCII，服务端二次校验。 */
export class CreatePlaceholderDto {
  @IsString()
  key!: string;
  @IsIn(['text', 'image', 'datetime', 'address'])
  type!: PlaceholderType;
  /** 单语言标签（管理员按当前语言录入） */
  @IsString()
  label!: string;
  @IsOptional()
  @IsString()
  hint?: string;
  @IsOptional()
  @IsString()
  defaultValue?: string;
  @IsOptional()
  @IsIn(['record', 'batch'])
  scope?: PlaceholderScope;
  @IsOptional()
  @IsBoolean()
  requiredDef?: boolean;
  @IsOptional()
  @IsIn(['visible', 'hidden'])
  status?: PlaceholderStatus;
  /** 序号：不传则追加到末尾；传入则按「插入式」重排（原位置及之后依次后移） */
  @IsOptional()
  @IsInt()
  sortOrder?: number;
}

/** 编辑占位符（全部字段可选，前端只传变化项；key 不可改）。 */
export class UpdatePlaceholderDto {
  @IsOptional()
  @IsIn(['text', 'image', 'datetime', 'address'])
  type?: PlaceholderType;
  @IsOptional()
  @IsString()
  label?: string;
  @IsOptional()
  @IsString()
  hint?: string;
  @IsOptional()
  @IsString()
  defaultValue?: string;
  @IsOptional()
  @IsIn(['record', 'batch'])
  scope?: PlaceholderScope;
  @IsOptional()
  @IsBoolean()
  requiredDef?: boolean;
  @IsOptional()
  @IsIn(['visible', 'hidden'])
  status?: PlaceholderStatus;
  /** 序号：改动即触发「插入式」重排（B 改为 3 → B 落第 3 位，原第 3 位及其后依次后移） */
  @IsOptional()
  @IsInt()
  sortOrder?: number;
}

/* ───────── 超级管理员：代管编辑任意账号档案（四视角全内容可编辑） ───────── */

/**
 * 运营端「账户详情」代管编辑入参（ADMIN 专用）。
 *
 * 设计约束：
 * - 全部字段可选，前端只传「发生变化」的字段，未声明字段由 ValidationPipe 静默忽略 → 必须在此登记齐全；
 * - 空串语义 = 显式清空该字段（与 PATCH /api/auth/me 同口径），不可用 undefined 表达清空；
 * - 不包含 role / status / password：角色走 users/:id/role、启停走 users/:id/status、
 *   密码走 users/:id/reset-password，各自独立留痕，避免一次请求混合多种高风险动作；
 * - reason 为代管编辑理由（必填留痕，审计可见），与 UpdateProviderReviewDto.reason 同用途。
 */
export class AdminUpdateUserProfileDto {
  /** 编辑理由（审计留痕，必填） */
  @IsString()
  reason!: string;

  @IsOptional()
  @IsString()
  nickname?: string;

  @IsOptional()
  @IsString()
  realName?: string;

  @IsOptional()
  @IsString()
  email?: string;

  /** 手机号（脱敏展示字段，超管可改；服务端校验唯一性 409） */
  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  bio?: string;

  @IsOptional()
  @IsString()
  locale?: string;

  @IsOptional()
  @IsIn(['M', 'F', 'U', ''])
  gender?: string;

  @IsOptional()
  @IsString()
  nation?: string;

  @IsOptional()
  @IsString()
  idCardBirthDate?: string;

  @IsOptional()
  @IsString()
  idCardAddress?: string;

  @IsOptional()
  @IsString()
  contactAddress?: string;

  /** 身份证号（脱敏展示字段，超管可写；服务端验真 + 变更即撤销材料校验结论） */
  @IsOptional()
  @IsString()
  idCard?: string;

  @IsOptional()
  @IsString()
  idCardFront?: string;

  @IsOptional()
  @IsString()
  idCardBack?: string;

  /** 「身份认证资料」有效期至 / 长期有效：与 web 端同表字段，超管代管也可保存 */
  @IsOptional()
  @IsString()
  idCardExpire?: string;

  @IsOptional()
  @IsBoolean()
  idCardLongTerm?: boolean;

  @IsOptional()
  @IsString()
  avatar?: string;

  /** 会员等级 0..3（普通 / 银卡 / 金卡 / 黑金） */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  vipLevel?: number;

  /** 所在地区域 id（服务端据此派生 regionPath，不接受前端自断言路径） */
  @IsOptional()
  @IsString()
  regionId?: string;
}

/** 超级管理员重置他人登录密码（ADMIN 专用，禁止作用于管理员账号） */
export class AdminResetPasswordDto {
  @IsString()
  @MinLength(6, { message: '密码至少 6 位' })
  @MaxLength(64, { message: '密码过长' })
  newPassword!: string;

  @IsString()
  reason!: string;
}
