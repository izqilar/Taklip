/**
 * 流转附件类型策略与魔数校验（任务 T19 —— 对应文档 §7.2，场景 FS5）。
 *
 * **安全铁律：以魔数判定真实类型，扩展名与 Content-Type 仅作提示。**
 * 既有 `AssetService` 只实现了 `isWebp()` 一个分支（图库场景够用），
 * 但本模块面向「用户上传资质证明 / 合同终稿」这类高价值材料，
 * 若只看 mimetype，攻击者把可执行文件改名成 `合同.pdf` 即可入库 ——
 * 后续任何「鉴权下载」都会把可执行文件发给审核员。因此必须补齐全类型魔数校验。
 *
 * 校验顺序：先看字节头能识别出什么候选类型，再与申报类别比对，
 * 二者不一致即拒绝（`detected` 会一并返回，便于前端提示「你传的实际是 X」）。
 */
import type { FlowAttachmentCategory } from '@h5design/flow-core';

/** 类别 → 允许扩展名 → MIME（§7.2 白名单原文） */
export const CATEGORY_RULES: Record<
  FlowAttachmentCategory,
  { exts: readonly string[]; mimes: readonly string[] }
> = {
  FILE: {
    exts: ['txt', 'rtf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'pdf'],
    mimes: [
      'text/plain',
      'application/rtf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
      'application/pdf',
    ],
  },
  IMAGE: {
    exts: ['jpeg', 'jpg', 'gif', 'png', 'webp'],
    mimes: ['image/jpeg', 'image/gif', 'image/png', 'image/webp'],
  },
  AUDIO: {
    exts: ['mp3', 'wav', 'm4a'],
    mimes: ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/x-m4a'],
  },
  VIDEO: {
    exts: ['mp4', 'mov', 'avi', 'webm'],
    mimes: ['video/mp4', 'video/quicktime', 'video/x-msvideo', 'video/webm'],
  },
};

export interface MagicResult {
  ok: boolean;
  /** 字节头实际判定出的类别；null = 无法识别（应当拒绝） */
  detected: FlowAttachmentCategory | null;
  /** 识别出的具体 mime；null = 未识别 */
  mime: string | null;
  /** 供排障的简述 */
  detail?: string;
}

const ascii = (buf: Buffer, start: number, len: number): string =>
  buf.subarray(start, start + len).toString('latin1');

const hex = (buf: Buffer, start: number, len: number): string =>
  buf.subarray(start, start + len).toString('hex').toUpperCase();

/** 文本类（txt / csv）探测：前 512 字节里无 NUL 且绝大部分可打印 → 视作文本 */
function looksLikeText(buf: Buffer): boolean {
  const probe = buf.subarray(0, Math.min(512, buf.length));
  if (!probe.length) return false;
  for (const b of probe) {
    if (b === 0x00) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) return false;
  }
  return true;
}

/**
 * 按字节头判定真实类型。
 * @param buf 文件内容（≥ 少量头部即可；不足 12 字节的一律无法识别）
 * @param declared 申报类别
 */
export function verifyMagic(buf: Buffer, declared: FlowAttachmentCategory): MagicResult {
  if (!buf || buf.length < 8) {
    return { ok: false, detected: null, mime: null, detail: '文件内容为空或过短' };
  }

  const head = buf.subarray(0, 16);
  const h0 = hex(head, 0, 4);
  const h4 = ascii(head, 4, 4);

  // ── 视频 / 图片 / 音频：RIFF 家族先按后 4 字节细分 ──
  if (h0 === '52494646') {
    const form = ascii(head, 8, 4);
    if (form === 'WEBP') return fin('IMAGE', 'image/webp', declared);
    if (form === 'WAVE') return fin('AUDIO', 'audio/wav', declared);
    if (form === 'AVI ' || form === 'AVI') return fin('VIDEO', 'video/x-msvideo', declared);
    return { ok: false, detected: null, mime: null, detail: '未识别的 RIFF 容器' };
  }

  // ── ISO-BMFF（mp4 / mov / m4a）：第 4..8 字节为 “ftyp” ──
  if (h4 === 'ftyp') {
    const brand = ascii(head, 8, 4);
    // M4A 品牌即音频容器（mp42 等品牌可能是音频也可能是视频，故只认 M4A）
    if (/^M4A/i.test(brand)) return fin('AUDIO', 'audio/mp4', declared);
    if (/^(qt|QT)/.test(brand)) return fin('VIDEO', 'video/quicktime', declared);
    // isom / mp42 / avc1 / M4V 等品牌统一归入 mp4 视频容器
    return fin('VIDEO', 'video/mp4', declared);
  }

  // ── 图片 ──
  if (h0.startsWith('FFD8FF')) return fin('IMAGE', 'image/jpeg', declared);
  if (ascii(head, 0, 3) === 'GIF') return fin('IMAGE', 'image/gif', declared);
  if (h0 === '89504E47') return fin('IMAGE', 'image/png', declared);

  // ── 音频：MP3（ID3 或帧同步头） ──
  if (ascii(head, 0, 3) === 'ID3') return fin('AUDIO', 'audio/mpeg', declared);
  if (h0.startsWith('FFFB') || h0.startsWith('FFF3') || h0.startsWith('FFF2')) {
    return fin('AUDIO', 'audio/mpeg', declared);
  }

  // ── 文档 ──
  if (ascii(head, 0, 4) === '%PDF') return fin('FILE', 'application/pdf', declared);
  if (ascii(head, 0, 5) === '{\\rtf') return fin('FILE', 'application/rtf', declared);
  if (h0 === 'D0CF11E0') return fin('FILE', 'application/msword', declared); // OLE：doc / xls
  if (h0 === '504B0304') {
    // OOXML（docx / xlsx）本质是 zip；此处归入文档类，后续可结合 [Content_Types].xml 细分
    return fin('FILE', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', declared);
  }

  // ── WebM / MKV ──
  if (h0 === '1A45DFA3') return fin('VIDEO', 'video/webm', declared);

  if (looksLikeText(buf)) return fin('FILE', 'text/plain', declared);

  return { ok: false, detected: null, mime: null, detail: '无法识别的文件内容' };
}

function fin(
  detected: FlowAttachmentCategory,
  mime: string,
  declared: FlowAttachmentCategory,
): MagicResult {
  if (detected !== declared) {
    return { ok: false, detected, mime, detail: `实际类型为 ${detected}，与申报类别 ${declared} 不符` };
  }
  return { ok: true, detected, mime };
}

/** 扩展名是否在白名单内（仅作提示性校验，真实类型仍以魔数为准） */
export function extAllowed(category: FlowAttachmentCategory, ext: string): boolean {
  const clean = ext.replace(/^\./, '').toLowerCase();
  return CATEGORY_RULES[category].exts.includes(clean);
}
