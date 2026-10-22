/**
 * 分享工具集（A2 发布页分享 / A3 已发布管理 共用）
 * - buildShareUrl：统一生成 /p/:publishCode 公开访问链接
 * - generateQrDataUrl：生成可扫码的分享二维码（dataURL）
 * - downloadDataUrl：触发浏览器下载
 * - copyToClipboard：复制文本（带 execCommand 兜底，兼容非安全上下文）
 * - setOgTags：写入 OG 元信息，提升 IM 粘贴预览
 */
import QRCode from 'qrcode';

/**
 * 解析 Web 端（用户 H5）基址：优先 VITE_WEB_BASE（局域网 / 公网一键切换），
 * 否则回退当前页面 origin。用于分享二维码与链接——确保手机微信扫码打开的是
 * 「本机可达的地址」而非 localhost（dev 下页面若以 localhost 打开，二维码编码
 * localhost 会让手机跨设备不可达）。
 *
 * 配置见 apps/web/.env.example 的 VITE_WEB_BASE（局域网调试设为本机局域网 IP，
 * 例如 http://10.110.79.172:5173；生产公网设为公网域名）。
 */
export function resolveWebBase(): string {
  const env = (import.meta.env.VITE_WEB_BASE as string | undefined)?.trim();
  if (env) return env.replace(/\/+$/, '');
  if (typeof window !== 'undefined') return window.location.origin;
  return '';
}

/** 由发布码生成标准分享 URL（统一来源，替换散落的拼接逻辑） */
export function buildShareUrl(publishCode: string): string {
  const base = resolveWebBase();
  if (!base) return `/p/${publishCode}`;
  return `${base}/p/${publishCode}`;
}

/**
 * 以 no-cors 探测基址是否可达（带超时）。
 * no-cors 下服务器无论返回什么状态码都会 resolve（opaque 响应），
 * 只有网络层失败（DNS / 连接拒绝 / 超时）才会 reject —— 正是我们要判定的「可达」。
 */
async function probeBase(base: string, timeoutMs: number): Promise<boolean> {
  if (!base) return false;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    await fetch(`${base}/favicon.ico`, { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
    clearTimeout(timer);
    return true;
  } catch {
    return false;
  }
}

/**
 * 解析「当前设备可达」的 Web 端基址（分享二维码 / 复制链接专用，2026-10-22）。
 *
 * 候选顺序：`VITE_WEB_BASE`（局域网 / 公网一键切换）→ 当前页面 `origin`；
 * 逐个探测，取第一个可达者；均不可达时回退 `VITE_WEB_BASE` → `origin`。
 *
 * 背景：`VITE_WEB_BASE` 写死的是局域网 IP，机器换网络 / DHCP 换租约后即成死链，
 * 宾客打开复制的链接或扫码后报「无法访问此网站」。探测保证链接与二维码
 * 始终指向一个真实可达的地址（手机扫码场景优先用配置的局域网地址）。
 */
export async function resolveReachableWebBase(timeoutMs = 1500): Promise<string> {
  const candidates: string[] = [];
  const env = (import.meta.env.VITE_WEB_BASE as string | undefined)?.trim().replace(/\/+$/, '');
  if (env) candidates.push(env);
  if (typeof window !== 'undefined' && window.location.origin) {
    if (!candidates.includes(window.location.origin)) candidates.push(window.location.origin);
  }
  for (const base of candidates) {
    if (await probeBase(base, timeoutMs)) return base;
  }
  return candidates[0] ?? '';
}

/** 生成二维码 dataURL（可嵌入 <img> 或下载） */
export async function generateQrDataUrl(url: string, size = 240): Promise<string> {
  return QRCode.toDataURL(url, {
    width: size,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' },
  });
}

/** 触发浏览器下载一个 dataURL 文件 */
export function downloadDataUrl(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/** 复制文本到剪贴板，优先 Clipboard API，失败回退 execCommand */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 回退到 execCommand */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-10000px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** 写入 / 更新 OG 元信息（仅影响「当前页」，SPA 局限，外部卡片预览需服务端渲染） */
export function setOgTags(opts: { title?: string; url?: string; image?: string }): void {
  const ensure = (property: string, content: string) => {
    let el = document.querySelector(`meta[property="${property}"]`) as HTMLMetaElement | null;
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute('property', property);
      document.head.appendChild(el);
    }
    el.setAttribute('content', content);
  };
  if (opts.title) ensure('og:title', opts.title);
  if (opts.url) ensure('og:url', opts.url);
  if (opts.image) ensure('og:image', opts.image);
}
