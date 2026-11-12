import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { OcrQualityReport, OcrRecognizedFields } from '../ocr/ocr-provider';

/**
 * 账户详情「编辑」保存 / 转正请求（原独立「完善个人资料」页逻辑已整体迁入）。
 * 字段一律宽松接收：页面点击「保存」时**先暂存已填内容**，再由服务端按角色计算转正必填项，
 * 校验不通过也返回 200 + missing/errors，而不是直接 400 丢掉用户输入。
 */
export class CompleteProfileDto {
  // —— 基础数据 ——
  @IsOptional() @IsString() @MaxLength(32) nickname?: string;
  @IsOptional() @IsString() @MaxLength(32) realName?: string;
  @IsOptional() @IsString() @MaxLength(500) bio?: string;
  @IsOptional() @IsString() @MaxLength(512) avatar?: string;
  // 空串 = 用户在下拉里选了「请选择性别」并保存，与 PATCH /api/auth/me 同口径清空
  @IsOptional() @IsIn(['M', 'F', 'U', '']) gender?: string;

  // —— 账号安全 ——
  @IsOptional() @IsString() @MaxLength(120) email?: string;
  @IsOptional() @IsString() @MinLength(8) @MaxLength(64) newPassword?: string;

  // —— 归属（所在地）与作用域 ——
  @IsOptional() @IsString() @MaxLength(64) regionId?: string;
  @IsOptional() @IsString() @MaxLength(512) contactAddress?: string;

  // —— 身份认证资料（可随页面保存暂存，**不是转正前置条件**）——
  @IsOptional() @IsString() @MaxLength(32) idCard?: string;
  @IsOptional() @IsString() @MaxLength(512) idCardFront?: string;
  @IsOptional() @IsString() @MaxLength(512) idCardBack?: string;
  /** 身份证人像面识别的结构化字段：民族 / 出生日期 / 住址 */
  @IsOptional() @IsString() @MaxLength(32) nation?: string;
  @IsOptional() @IsString() @MaxLength(32) idCardBirthDate?: string;
  @IsOptional() @IsString() @MaxLength(512) idCardAddress?: string;
  /** 「有效期至 / 长期有效」：与「主体资质材料」共用同一份 User 表资料，单一数据源 */
  @IsOptional() @IsString() @MaxLength(20) idCardExpire?: string;
  @IsOptional() @IsBoolean() idCardLongTerm?: boolean;
}

/**
 * 身份证正反面材料合法性校验请求。
 *  - declared*（或已落库值）为用户手填，服务端逐字段与 OCR 识别结果比对；
 *  - sample / recognized 仅供开发态模拟适配器演练全流程，生产环境由服务端忽略。
 * 注意：本接口仍只做「证件材料合法性与相关性校验」，不是实名认证。
 */
export class VerifyIdentityMaterialDto {
  /** 人像面图片地址（/api/assets/upload 回传） */
  @IsString() @MinLength(1) @MaxLength(512) frontKey!: string;
  /** 国徽面图片地址 */
  @IsString() @MinLength(1) @MaxLength(512) backKey!: string;

  @IsOptional() @IsString() @MaxLength(32) realName?: string;
  @IsOptional() @IsString() @MaxLength(32) idCard?: string;
  /** 手填的其余四字段：与识别结果比对，不一致则 BLOCKED */
  @IsOptional() @IsString() @MaxLength(32) gender?: string;
  @IsOptional() @IsString() @MaxLength(32) nation?: string;
  @IsOptional() @IsString() @MaxLength(32) birthDate?: string;
  @IsOptional() @IsString() @MaxLength(512) address?: string;

  /** 前端图像质量引导结果（清晰度 / 四角完整 / 反光 / 裁剪） */
  @IsOptional() @IsObject() quality?: OcrQualityReport;

  @IsOptional() @IsIn(['normal', 'irrelevant', 'mismatch', 'low-confidence'])
  sample?: 'normal' | 'irrelevant' | 'mismatch' | 'low-confidence';

  /** 开发态模拟识别到的六字段（用于演示「从证件图片自动识别填充」） */
  @IsOptional() @IsObject()
  recognized?: OcrRecognizedFields;
}
