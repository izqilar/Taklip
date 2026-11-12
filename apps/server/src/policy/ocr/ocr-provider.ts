/**
 * 身份证「材料合法性校验」可插拔识别适配器。
 *
 * ⚠️ 定位声明（不可改写）：本层只校验用户提交的是否为**合法、相关、可识别的身份证件材料**，
 * 校验人像面关键信息与用户填写的「姓名 / 性别 / 民族 / 出生日期 / 身份证号 / 住址」是否一致，
 * 或用识别结果回填这些字段；它**不是严格意义上的实名认证**，不包含活体检测、人脸比对、公安库核验。
 *
 * 判定语义：
 *  - VERIFIED       证件材料合法、正反面相关、关键字段可识别且信息一致 → 允许高风险功能；
 *  - QUALITY_RETRY  图像模糊 / 反光 / 裁剪不全 / 分辨率过低等质量导致低置信度 → 允许重拍重试，不阻断；
 *  - BLOCKED        明确无关图片、伪造嫌疑、或正反面信息明显不一致 → 阻断并提示提供有效身份证明资质。
 *
 * 生产接入：配置 ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET 并设置
 * IDENTITY_OCR_PROVIDER=aliyun 即启用真实 OCR；否则使用确定性的开发态模拟适配器（simulated=true），
 * 便于在无资质环境演练全流程，且不会把模拟结果冒充实名认证结论。
 *
 * 🔴 安全边界：
 *  - 生产环境未配置真实 OCR ⇒ **启动期直接失败**，绝不静默回退模拟适配器；
 *  - 显式指定 aliyun 但凭证缺失 ⇒ 同样直接失败，不再 catch 后回退；
 *  - sample / recognized 仅由 simulated 适配器接受，与 NODE_ENV 解耦。
 */
import { existsSync, readFileSync } from 'fs';
import { isAbsolute, join } from 'path';

export const OCR_PROVIDER = 'OCR_PROVIDER';

export type MaterialCheckStatus = 'VERIFIED' | 'QUALITY_RETRY' | 'BLOCKED';

export interface OcrQualityReport {
  blur?: boolean;
  glare?: boolean;
  cropped?: boolean;
  lowRes?: boolean;
}

/**
 * 身份证人像面可识别的结构化字段（账户详情「身份认证资料」六字段真源）。
 * gender 允许「男 / 女」或 M / F / U；birthDate 允许 YYYY-MM-DD 或 YYYY年M月D日。
 */
export interface OcrRecognizedFields {
  name?: string;
  gender?: string;
  nation?: string;
  birthDate?: string;
  idNumber?: string;
  address?: string;
}

export interface OcrInput {
  frontKey: string;
  backKey: string;
  /** 用户手填 / 已落库的六字段，用于与识别结果逐字段比对 */
  declaredRealName?: string;
  declaredIdCard?: string;
  declaredGender?: string;
  declaredNation?: string;
  declaredBirthDate?: string;
  declaredAddress?: string;
  /** 前端图像质量引导结果（只作提示，不作为证件无效的判定） */
  quality?: OcrQualityReport;
  /** 开发态模拟场景，生产环境忽略 */
  sample?: 'normal' | 'irrelevant' | 'mismatch' | 'low-confidence';
  /** 开发态指定的识别字段（用于演示「从证件图片自动识别填充」六字段） */
  recognized?: OcrRecognizedFields;
}

export interface OcrResult {
  status: MaterialCheckStatus;
  confidence: number;
  front?: OcrRecognizedFields;
  back?: { authority?: string; validUntil?: string };
  issues: string[];
  message: string;
  simulated: boolean;
  provider: string;
}

export interface OcrProvider {
  readonly name: string;
  /** 是否为开发态模拟适配器：为 true 时才接受 sample / recognized 等演练参数 */
  readonly simulated: boolean;
  verify(input: OcrInput): Promise<OcrResult>;
}

/** 环境变量清洗：setx 写入的值常带尖括号 / 首尾空白，OCR SDK 不会容忍 */
function readCredential(name: string): string {
  return String(process.env[name] ?? '').replace(/[<>\s]/g, '');
}

const QUALITY_RETRY_MESSAGE =
  '证件照片存在模糊、反光、裁剪不全或分辨率不足等情况，关键字段识别置信度偏低。请重拍或重新选择照片后重试。';
const IRRELEVANT_MESSAGE =
  '未能识别到有效的身份证件材料，请提供本人身份证人像面与国徽面照片（勿上传无关图片）。';
const MISMATCH_MESSAGE =
  '身份证正反面关键信息不一致，或与您填写的姓名 / 性别 / 民族 / 出生日期 / 身份证号 / 住址不一致，请核对后重新上传有效的身份证明资质。';
const VERIFIED_MESSAGE = '身份证正反面材料合法、相关且关键字段可识别，材料合法性校验通过。';

/** 前端质量引导：只提示重拍，不直接判定为无效证件 */
function hasQualityIssue(q?: OcrQualityReport): boolean {
  return !!(q && (q.blur || q.glare || q.cropped || q.lowRes));
}

/* ───────── 手填值 ↔ 识别值比对（两个 provider 共用，口径唯一） ───────── */

const norm = (v?: string | null) => String(v ?? '').trim().replace(/\s+/g, '');

/** 性别归一化：男/M/male → M，女/F/female → F */
export function normalizeGender(v?: string | null): string {
  const s = norm(v).toLowerCase();
  if (['男', 'm', 'male'].includes(s)) return 'M';
  if (['女', 'f', 'female'].includes(s)) return 'F';
  return s.toUpperCase();
}

/** 日期归一化：2026年1月5日 / 2026/1/5 / 2026-01-05 → 2026-01-05 */
function normalizeDate(v?: string | null): string {
  const s = norm(v);
  const m = s.match(/^(\d{4})[年\-/.](\d{1,2})[月\-/.](\d{1,2})日?$/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : s;
}

/** 空值（未提供 / 未识别）不参与比对：只有两边都有值才可能判不一致 */
function sameText(a?: string | null, b?: string | null): boolean {
  return !norm(a) || !norm(b) || norm(a) === norm(b);
}
function sameGender(a?: string | null, b?: string | null): boolean {
  return !norm(a) || !norm(b) || normalizeGender(a) === normalizeGender(b);
}
function sameDate(a?: string | null, b?: string | null): boolean {
  return !norm(a) || !norm(b) || normalizeDate(a) === normalizeDate(b);
}
function sameId(a?: string | null, b?: string | null): boolean {
  return !norm(a) || !norm(b) || norm(a).toUpperCase() === norm(b).toUpperCase();
}

/** 六字段全量一致性：任一「两边都有值且不相等」即视为材料/填写信息不一致 */
export function recognizedMatchesDeclared(input: OcrInput, front: OcrRecognizedFields): boolean {
  return (
    sameText(input.declaredRealName, front.name) &&
    sameGender(input.declaredGender, front.gender) &&
    sameText(input.declaredNation, front.nation) &&
    sameDate(input.declaredBirthDate, front.birthDate) &&
    sameId(input.declaredIdCard, front.idNumber) &&
    sameText(input.declaredAddress, front.address)
  );
}

/** 开发态模拟适配器：确定性结果，供无 OCR 资质环境演练与 E2E 验收 */
export class DevOcrProvider implements OcrProvider {
  readonly name = 'dev-simulated';
  readonly simulated = true;

  async verify(input: OcrInput): Promise<OcrResult> {
    const base = {
      issues: [] as string[],
      simulated: true,
      provider: this.name,
    };

    // ① 图像质量导致的低置信度 → 可重试，不阻断
    if (hasQualityIssue(input.quality) || input.sample === 'low-confidence') {
      return {
        ...base,
        status: 'QUALITY_RETRY',
        confidence: 0.42,
        issues: ['图像质量不足'],
        message: QUALITY_RETRY_MESSAGE,
      };
    }

    // ② 明确无关图片 → 阻断
    if (input.sample === 'irrelevant') {
      return {
        ...base,
        status: 'BLOCKED',
        confidence: 0.05,
        issues: ['未检测到身份证件版式'],
        message: IRRELEVANT_MESSAGE,
      };
    }

    // 识别结果：模拟态优先取客户端演练参数，缺失时回落到用户手填值，
    // 使「不填也能识别填充」与「手填后比对」两条路径都可在无资质环境演练。
    const r = input.recognized ?? {};
    const front: OcrRecognizedFields = {
      name: r.name ?? input.declaredRealName,
      gender: r.gender ?? input.declaredGender,
      nation: r.nation ?? input.declaredNation,
      birthDate: r.birthDate ?? input.declaredBirthDate,
      idNumber: r.idNumber ?? input.declaredIdCard,
      address: r.address ?? input.declaredAddress,
    };
    const back = { authority: '（模拟）公安机关', validUntil: '长期' };

    // ③ 正反面信息明显不一致 / 与手填六字段不一致 → 阻断
    const mismatch = input.sample === 'mismatch' || !recognizedMatchesDeclared(input, front);
    if (mismatch) {
      return {
        ...base,
        status: 'BLOCKED',
        confidence: 0.88,
        front,
        back,
        issues: ['填写信息与证件识别结果不一致'],
        message: MISMATCH_MESSAGE,
      };
    }

    // ④ 关键字段不可识别（且非明确无关图片）→ 低置信度可重试，避免误阻断
    if (!front.name && !front.idNumber) {
      return {
        ...base,
        status: 'QUALITY_RETRY',
        confidence: 0.5,
        issues: ['关键字段不可识别'],
        message: QUALITY_RETRY_MESSAGE,
      };
    }

    return {
      ...base,
      status: 'VERIFIED',
      confidence: 0.96,
      front,
      back,
      message: VERIFIED_MESSAGE,
    };
  }
}

/** 真实 OCR 适配器（阿里云身份证识别），仅在显式配置凭证与开关时启用 */
export class AliyunOcrProvider implements OcrProvider {
  readonly name = 'aliyun-ocr';
  readonly simulated = false;

  private readonly ak: string;
  private readonly sk: string;
  private readonly regionId: string;

  constructor() {
    this.ak = readCredential('ALIBABA_CLOUD_ACCESS_KEY_ID');
    this.sk = readCredential('ALIBABA_CLOUD_ACCESS_KEY_SECRET');
    this.regionId = readCredential('ALIBABA_CLOUD_REGION_ID') || 'cn-hangzhou';
    if (!this.ak || !this.sk) {
      throw new Error('缺少 ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET');
    }
  }

  /** 把上传得到的 URL / storageKey 转为 OCR 可接受的请求参数 */
  private toRequest(key: string): Record<string, unknown> {
    if (/^https?:\/\//i.test(key)) return { url: key };
    const candidates = [
      key,
      isAbsolute(key) ? key : join(process.cwd(), key.replace(/^\/+/, '')),
      isAbsolute(key) ? key : join(process.cwd(), 'uploads', key.replace(/^\/+/, '')),
    ];
    for (const file of candidates) {
      try {
        if (existsSync(file)) {
          return { body: readFileSync(file) };
        }
      } catch {
        /* 继续尝试下一个候选路径 */
      }
    }
    // 本地文件不可读时仍把原始地址交给 OCR 服务判定（可能因地址不可达返回低置信度）
    return { url: key };
  }

  private async recognize(client: any, RequestCtor: any, key: string): Promise<any> {
    const resp = await client.recognizeIdcard(new RequestCtor(this.toRequest(key)));
    const body = resp?.body ?? {};
    if (body.code && String(body.code) !== '200' && String(body.code) !== '0') {
      throw new Error(String(body.message || body.code));
    }
    const data = typeof body.data === 'string' ? JSON.parse(body.data) : (body.data ?? {});
    return data?.data ?? data ?? {};
  }

  async verify(input: OcrInput): Promise<OcrResult> {
    const base = {
      issues: [] as string[],
      simulated: false,
      provider: this.name,
    };
    // 前端质量引导优先：明显质量问题时先让用户重拍，避免无谓调用与误判
    if (hasQualityIssue(input.quality)) {
      return { ...base, status: 'QUALITY_RETRY', confidence: 0.4, issues: ['图像质量不足'], message: QUALITY_RETRY_MESSAGE };
    }

    let frontRaw: any = {};
    let backRaw: any = {};
    try {
      // 动态加载：未安装 / 未配置凭证的环境不会在启动期报错
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const OcrApiMod = require('@alicloud/ocr-api20210707');
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const OpenApiMod = require('@alicloud/openapi-client');
      const OcrClient = OcrApiMod.default;
      const config = new OpenApiMod.Config({
        accessKeyId: this.ak,
        accessKeySecret: this.sk,
        regionId: this.regionId,
      });
      config.endpoint = `ocr-api.${this.regionId}.aliyuncs.com`;
      const client = new OcrClient(config);
      frontRaw = await this.recognize(client, OcrApiMod.RecognizeIdcardRequest, input.frontKey);
      backRaw = await this.recognize(client, OcrApiMod.RecognizeIdcardRequest, input.backKey);
    } catch {
      // 服务不可达 / 图片不可读属于可重试问题，不把技术故障误判为证件无效
      return { ...base, status: 'QUALITY_RETRY', confidence: 0.35, issues: ['OCR 服务调用失败'], message: QUALITY_RETRY_MESSAGE };
    }

    const face = frontRaw?.faceResult ?? frontRaw ?? {};
    const emblem = backRaw?.backResult ?? backRaw ?? {};
    // 阿里云身份证人像面字段兼容：name / sex / ethnicGroup(nationality) / birthDate / idNumber(num) / address
    const front: OcrRecognizedFields = {
      name: face?.name ?? face?.Name ?? undefined,
      gender: face?.sex ?? face?.gender ?? face?.Sex ?? undefined,
      nation: face?.ethnicGroup ?? face?.nationality ?? face?.nation ?? face?.EthnicGroup ?? undefined,
      birthDate: face?.birthDate ?? face?.birthday ?? face?.BirthDate ?? undefined,
      idNumber: face?.idNumber ?? face?.IdNumber ?? face?.num ?? undefined,
      address: face?.address ?? face?.Address ?? undefined,
    };
    const back = {
      authority: emblem?.authority ?? emblem?.issue ?? undefined,
      validUntil: emblem?.validDate ?? emblem?.endDate ?? undefined,
    };

    // 完全无版式 / 无关键字段：若带有明确「非证件」信号才阻断，否则按低置信度允许重试
    const noFields = !front.name && !front.idNumber && !back.authority && !back.validUntil;
    const explicitNonId =
      frontRaw?.code === 'InvalidImage' || backRaw?.code === 'InvalidImage' ||
      /not\s*id\s*card|invalid\s*image|非身份证/i.test(String(frontRaw?.message ?? ''));
    if (noFields) {
      return explicitNonId
        ? { ...base, status: 'BLOCKED', confidence: 0.1, issues: ['未检测到身份证件版式'], message: IRRELEVANT_MESSAGE }
        : { ...base, status: 'QUALITY_RETRY', confidence: 0.45, issues: ['关键字段不可识别'], message: QUALITY_RETRY_MESSAGE };
    }

    // 一致性：六字段逐项比对识别结果与用户手填值，任一不符 → 阻断
    if (!recognizedMatchesDeclared(input, front)) {
      return {
        ...base, status: 'BLOCKED', confidence: 0.9, front, back,
        issues: ['填写信息与证件识别结果不一致'], message: MISMATCH_MESSAGE,
      };
    }

    return { ...base, status: 'VERIFIED', confidence: 0.95, front, back, message: VERIFIED_MESSAGE };
  }
}

/**
 * provider 工厂（启动期执行，@Global PolicyModule 的 useFactory）：
 *  - 显式 aliyun：凭证缺失直接抛错 → 服务启动失败，杜绝「配置了真实 OCR 却跑成模拟」；
 *  - 生产环境未配置真实 OCR：直接抛错，禁止用模拟结果解锁 highRisk；
 *  - 非生产环境未配置：开发态模拟（结果 simulated=true 明示），供 E2E 演练三态。
 */
export function resolveOcrProvider(): OcrProvider {
  const requested = String(process.env.IDENTITY_OCR_PROVIDER ?? '').trim().toLowerCase();
  if (requested === 'aliyun') {
    // 不 catch：构造函数在凭证缺失时抛错，让启动显式失败
    return new AliyunOcrProvider();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      '生产环境必须配置 IDENTITY_OCR_PROVIDER=aliyun 及 ALIBABA_CLOUD_ACCESS_KEY_ID / ' +
        'ALIBABA_CLOUD_ACCESS_KEY_SECRET；禁止用开发态模拟 OCR 解锁高风险功能',
    );
  }
  return new DevOcrProvider();
}
