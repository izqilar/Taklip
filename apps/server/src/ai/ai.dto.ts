import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { VendorKey } from './vendor-presets';

export type AiTone = 'formal' | 'concise' | 'warm' | 'polite';

const TONES: AiTone[] = ['formal', 'concise', 'warm', 'polite'];
const VENDORS: VendorKey[] = ['openai', 'google', 'claude', 'ollama', 'ccswitch', 'custom'];

/** POST /api/ai/polish —— 四视角通用润色入口（需登录） */
export class PolishDto {
  @IsString() @IsNotEmpty() @MaxLength(8000)
  text!: string;

  @IsOptional() @IsString() @MaxLength(40)
  providerId?: string;

  @IsOptional() @IsString() @MaxLength(40)
  scene?: string;

  @IsOptional() @IsString() @MaxLength(60)
  role?: string;

  @IsOptional() @IsEnum(TONES)
  tone?: AiTone;

  @IsOptional() @IsString() @MaxLength(20)
  lang?: string;
}

/** 新增模型接入 */
export class CreateProviderDto {
  @IsString() @IsNotEmpty() @MaxLength(80)
  name!: string;

  @IsEnum(VENDORS)
  vendor!: VendorKey;

  @IsString() @IsNotEmpty() @MaxLength(500)
  baseUrl!: string;

  @IsOptional() @IsString()
  apiKey?: string;

  @IsString() @IsNotEmpty() @MaxLength(200)
  model!: string;

  @IsOptional() @IsBoolean()
  isDefault?: boolean;

  @IsOptional() @IsObject()
  extra?: Record<string, unknown>;
}

/** 更新模型接入（apiKey 仅当非空时覆盖） */
export class UpdateProviderDto {
  @IsOptional() @IsString() @MaxLength(80)
  name?: string;

  @IsOptional() @IsEnum(VENDORS)
  vendor?: VendorKey;

  @IsOptional() @IsString() @MaxLength(500)
  baseUrl?: string;

  @IsOptional() @IsString()
  apiKey?: string;

  @IsOptional() @IsString() @MaxLength(200)
  model?: string;

  @IsOptional() @IsBoolean()
  isDefault?: boolean;

  @IsOptional() @IsObject()
  extra?: Record<string, unknown>;
}

/** 测试连接（未落库） */
export class TestProviderDto {
  @IsEnum(VENDORS)
  vendor!: VendorKey;

  @IsString() @IsNotEmpty() @MaxLength(500)
  baseUrl!: string;

  @IsOptional() @IsString()
  apiKey?: string;

  @IsString() @IsNotEmpty() @MaxLength(200)
  model!: string;

  @IsOptional() @IsObject()
  extra?: Record<string, unknown>;
}

/**
 * 拉取可用模型（未落库）。
 * 与 TestProviderDto 的区别：**不要求 model** —— 「获取模型」的典型场景就是还没选模型。
 */
export class FetchModelsDto {
  @IsEnum(VENDORS)
  vendor!: VendorKey;

  @IsString() @IsNotEmpty() @MaxLength(500)
  baseUrl!: string;

  @IsOptional() @IsString()
  apiKey?: string;

  @IsOptional() @IsObject()
  extra?: Record<string, unknown>;
}

/** 新增渲染角色 */
export class CreateRoleDto {
  @IsString() @IsNotEmpty() @MaxLength(60)
  key!: string;

  @IsString() @IsNotEmpty() @MaxLength(80)
  name!: string;

  @IsString() @IsNotEmpty() @MaxLength(40)
  scene!: string;

  @IsString() @IsNotEmpty() @MaxLength(4000)
  persona!: string;

  @IsOptional() @IsEnum(TONES)
  defaultTone?: AiTone;

  @IsOptional() @IsString() @MaxLength(2000)
  constraints?: string;

  @IsOptional() @IsBoolean()
  enabled?: boolean;

  @IsOptional() @IsInt() @Type(() => Number)
  priority?: number;
}

/** 更新渲染角色 */
export class UpdateRoleDto {
  @IsOptional() @IsString() @MaxLength(80)
  name?: string;

  @IsOptional() @IsString() @MaxLength(40)
  scene?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  persona?: string;

  @IsOptional() @IsEnum(TONES)
  defaultTone?: AiTone;

  @IsOptional() @IsString() @MaxLength(2000)
  constraints?: string;

  @IsOptional() @IsBoolean()
  enabled?: boolean;

  @IsOptional() @IsInt() @Type(() => Number)
  priority?: number;
}
