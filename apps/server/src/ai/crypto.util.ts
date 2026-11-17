import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/**
 * API Key 落库加密（AES-256-GCM）。
 * 密钥取自环境变量 AI_APIKEY_SECRET（需 32 字节）；缺失时回退开发期默认密钥并告警，
 * 与本项目 dev 环境基调一致（不阻断本地联调，生产须配置真实密钥）。
 */
const ALGO = 'aes-256-gcm';
const DEV_SECRET = 'dev-only-ai-secret-please-change-32b';
const RAW = process.env.AI_APIKEY_SECRET ?? DEV_SECRET;
const KEY = Buffer.from(RAW.length >= 32 ? RAW.slice(0, 32) : RAW.padEnd(32, '0'), 'utf8');

if (!process.env.AI_APIKEY_SECRET && process.env.NODE_ENV === 'production') {
  // 生产环境必须配置密钥，否则密钥可被反推
  // eslint-disable-next-line no-console
  console.warn('[ai] 生产环境未设置 AI_APIKEY_SECRET，API Key 使用开发期默认密钥加密，存在泄露风险');
}

/** 加密明文 Key，返回可持久化的 token 串；空值返回 null。 */
export function encryptApiKey(plain?: string | null): string | null {
  if (!plain) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

/** 解密持久化 token 串为明文；非法格式按原样返回（兼容历史明文）。 */
export function decryptApiKey(stored?: string | null): string | null {
  if (!stored) return null;
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return stored;
  const [, ivHex, tagHex, encHex] = parts;
  try {
    const decipher = createDecipheriv(ALGO, KEY, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return stored;
  }
}

/** 列表/详情展示用脱敏：仅保留末 4 位。 */
export function maskApiKey(plain?: string | null): string {
  if (!plain) return '';
  if (plain.length <= 4) return '****';
  return `****${plain.slice(-4)}`;
}
