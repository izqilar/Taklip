import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsArray,
  IsInt,
  IsIn,
  IsObject,
  MaxLength,
  Min,
} from 'class-validator';

const LEVELS = ['L1', 'L2', 'L3'];
const SOURCES = ['SELF', 'INFERRED', 'REVIEW', 'FACT'];
const SENSITIVITIES = ['NORMAL', 'BUSINESS', 'SENSITIVE'];
const STATUSES = ['DRAFT', 'ACTIVE', 'DISABLED'];
const VIEWS = ['U', 'S', 'A', 'M'];

/** 新增画像标签。code 稳定标识由服务端生成/校验，6 语 labels 必填。 */
export class CreateProfileTagDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  code?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  dimension!: string;

  @IsIn(LEVELS)
  level!: 'L1' | 'L2' | 'L3';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  parentCode?: string;

  @IsObject()
  labels!: Record<string, string>;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  definition?: string;

  @IsOptional()
  @IsArray()
  positives?: string[];

  @IsOptional()
  @IsArray()
  negatives?: string[];

  @IsIn(SOURCES)
  sourceType!: 'SELF' | 'INFERRED' | 'REVIEW' | 'FACT';

  @IsIn(SENSITIVITIES)
  sensitivity!: 'NORMAL' | 'BUSINESS' | 'SENSITIVE';

  @IsArray()
  viewScope!: string[];

  @IsOptional()
  @IsIn(STATUSES)
  status?: 'DRAFT' | 'ACTIVE' | 'DISABLED';

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  reason!: string;
}

/** 更新口径：任何字段变更即升版并写快照。 */
export class UpdateProfileTagDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  dimension?: string;

  @IsOptional()
  @IsIn(LEVELS)
  level?: 'L1' | 'L2' | 'L3';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  parentCode?: string | null;

  @IsOptional()
  @IsObject()
  labels?: Record<string, string>;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  definition?: string;

  @IsOptional()
  @IsArray()
  positives?: string[];

  @IsOptional()
  @IsArray()
  negatives?: string[];

  @IsOptional()
  @IsIn(SOURCES)
  sourceType?: 'SELF' | 'INFERRED' | 'REVIEW' | 'FACT';

  @IsOptional()
  @IsIn(SENSITIVITIES)
  sensitivity?: 'NORMAL' | 'BUSINESS' | 'SENSITIVE';

  @IsOptional()
  @IsArray()
  viewScope?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  reason!: string;
}

/** 仅启停，不改口径（不升版，但写审计）。 */
export class SetProfileTagStatusDto {
  @IsIn(STATUSES)
  status!: 'DRAFT' | 'ACTIVE' | 'DISABLED';

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  reason!: string;
}

export const PROFILE_TAG_LEVELS = LEVELS;
export const PROFILE_TAG_SOURCES = SOURCES;
export const PROFILE_TAG_SENSITIVITIES = SENSITIVITIES;
export const PROFILE_TAG_STATUSES = STATUSES;
export const PROFILE_TAG_VIEWS = VIEWS;
