import { IsString, IsOptional, IsEnum, IsIn, IsBoolean, MinLength, MaxLength, Matches } from 'class-validator';

export class RegisterDto {
  @IsString()
  @Matches(/^1\d{10}$/, { message: '手机号格式不正确' })
  phone!: string;

  @IsString()
  @MinLength(8, { message: '密码至少 8 位' })
  @MaxLength(64, { message: '密码过长' })
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32, { message: '昵称过长' })
  nickname?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32, { message: '真实姓名过长' })
  realName?: string;

  /**
   * 注册角色（注册管线改造）：USER / SERVICE_PROVIDER / AGENT 三选一。
   * 注册成功后一律落为「预备会员」(memberState=PRE_ACTIVE)，并跳转「账户详情」编辑态；
   * 有偿功能由统一策略层按会员状态拦截，角色对应的经营 / 管辖权限仍须按既有资格申请链获取。
   * 注册接口绝不接受 regionId / regionPath（区域维度只能由管理员核验后写入，审查 M1）。
   */
  @IsOptional()
  @IsIn(['USER', 'SERVICE_PROVIDER', 'AGENT'])
  role?: 'USER' | 'SERVICE_PROVIDER' | 'AGENT';

  /**
   * 兼容旧前端的注册意图字段：user / provider / agent。
   * 与 role 同时提供时以 role 为准；仅提供 intent 时服务端映射为对应角色。
   */
  @IsOptional()
  @IsString()
  intent?: string;
}

/**
 * 登录标识类型（D6 决策：显式 type 字段，前端用分段/下拉选择，避免歧义与枚举泄露）。
 * - phone：手机号（原有唯一登录标识）
 * - email：邮箱（schema 已加 @unique，G-1）
 * - userId：用户 ID（cuid，天然唯一）
 * - username：用户名/昵称（D2：强制唯一化的 nickname 字段承接该语义）
 * 注意：realName 不纳入登录标识（D3：非唯一 + PII）。
 */
export type LoginIdentifierType = 'phone' | 'email' | 'userId' | 'username';

export class LoginDto {
  @IsEnum(['phone', 'email', 'userId', 'username'] as LoginIdentifierType[], {
    message: '登录标识类型不合法',
  })
  type!: LoginIdentifierType;

  @IsString()
  @MinLength(1)
  account!: string;

  @IsString()
  @MinLength(6, { message: '密码至少 6 位' })
  @MaxLength(64, { message: '密码过长' })
  password!: string;
}

/** 忘记密码：提交任一可用登录标识，定位账户并发放重置凭证（G-4） */
export class ForgotPasswordDto {
  @IsString()
  @MinLength(1)
  identifier!: string; // phone / email / userId / username 任一
}

/** 重置密码：凭重置令牌（邮件链接令牌 或 SMS 验证码）设置新密码（G-4） */
export class ResetPasswordDto {
  @IsString()
  @MinLength(1)
  token!: string; // 邮件链接令牌 或 SMS 验证码

  @IsString()
  @MinLength(6, { message: '密码至少 6 位' })
  @MaxLength(64, { message: '密码过长' })
  newPassword!: string;
}

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(32, { message: '昵称过长' })
  nickname?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512, { message: '头像地址过长' })
  avatar?: string;

  @IsOptional()
  @IsString()
  @Matches(/^1\d{10}$/, { message: '手机号格式不正确' })
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32, { message: '真实姓名过长' })
  realName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '个人简介过长' })
  bio?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, { message: '邮箱格式不正确' })
  email?: string;

  /**
   * 证件号（大陆二代身份证 18 位，末位可为 X）。
   * 提交/变更即置 realNameStatus=PENDING，等待管理员裁定（见 AuthService.updateProfile）。
   */
  @IsOptional()
  @IsString()
  @Matches(/^$|^\d{17}[\dXx]$/, { message: '身份证号格式不正确（应为 18 位，末位可为 X）' })
  idCard?: string;

  /** 身份证人像面影像 URL（POST /api/assets/upload 回传的 /uploads/xxx） */
  @IsOptional()
  @IsString()
  @MaxLength(512, { message: '证件影像地址过长' })
  idCardFront?: string;

  /** 身份证国徽面影像 URL */
  @IsOptional()
  @IsString()
  @MaxLength(512, { message: '证件影像地址过长' })
  idCardBack?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10, { message: '语言代码过长' })
  locale?: string;

  /**
   * 「完善个人资料」↔「账户详情」一致性：账户详情页同样是这三个字段的写入入口。
   * 与 CompleteProfileDto 同口径（gender 只认 M/F/U，空串表示清空；regionId 由服务端派生 regionPath）。
   */
  @IsOptional()
  @IsIn(['M', 'F', 'U', ''])
  gender?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64, { message: '所在地 id 过长' })
  regionId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512, { message: '通讯地址过长' })
  contactAddress?: string;

  /**
   * 账户详情「身份认证资料」OCR 结构化字段：由身份证人像面识别回填，或手动填写后参与比对校验。
   * 与 CompleteProfileDto 同口径，两个写入入口（PATCH /api/auth/me、POST /api/user/profile/complete）
   * 必须同时登记，否则 ValidationPipe 会静默忽略未声明字段。
   */
  @IsOptional()
  @IsString()
  @MaxLength(32, { message: '民族过长' })
  nation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32, { message: '出生日期过长' })
  idCardBirthDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512, { message: '证件住址过长' })
  idCardAddress?: string;

  /**
   * 「身份认证资料」新增两字段（2026-11-12）：与「主体资质材料」共用同一份 User 表资料。
   * 三个写入入口（PATCH /api/auth/me、POST /api/user/profile/complete、
   * PATCH /api/admin/users/:id/profile）必须同时登记，否则 ValidationPipe 静默丢弃。
   */
  @IsOptional()
  @IsString()
  @MaxLength(20, { message: '证件有效期过长' })
  idCardExpire?: string;

  @IsOptional()
  @IsBoolean()
  idCardLongTerm?: boolean;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(6, { message: '密码至少 6 位' })
  @MaxLength(64, { message: '密码过长' })
  oldPassword!: string;

  @IsString()
  @MinLength(6, { message: '密码至少 6 位' })
  @MaxLength(64, { message: '密码过长' })
  newPassword!: string;
}
