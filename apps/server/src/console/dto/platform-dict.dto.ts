import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsIn,
  MaxLength,
} from 'class-validator';

/** 平台标准字典分类：部门名称 / 角色名称 / 岗位名称 / 键值对 */
export const PLATFORM_DICT_CATEGORIES = ['DEPT_NAME', 'ROLE_NAME', 'POST_NAME', 'KEY_VALUE'] as const;
const STATUSES = ['ACTIVE', 'DISABLED'];

export class CreatePlatformDictDto {
  @IsIn(PLATFORM_DICT_CATEGORIES)
  category!: string;

  /** 稳定标识；留空则服务端以名称生成，键值对也支持留空自动生成 */
  @IsOptional()
  @IsString()
  @MaxLength(160)
  code?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  value?: string;

  /** 已废弃：四类字典均不设适用层，服务端忽略并清空该值（保留字段仅兼容旧客户端传入） */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orgType?: string;

  @IsOptional()
  @IsIn(STATUSES)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}

/** 更新：code / category 为稳定标识，不可修改 */
export class UpdatePlatformDictDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  value?: string;

  /** 已废弃：四类字典均不设适用层，服务端忽略并清空该值（保留字段仅兼容旧客户端传入） */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orgType?: string;

  @IsOptional()
  @IsIn(STATUSES)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}
