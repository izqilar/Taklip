/**
 * 统一 API 层：H5 / 微信小程序双端共用。
 *
 * 基址：
 * - H5   相对 '/api'，本地 vite proxy → 3000，线上同域 nginx → 后端。
 * - 小程序 绝对地址，开发期局域网 IP，上线改 HTTPS 域名（见 API_BASE_PROD）。
 *
 * 设计约束（开发文档 §6.1）：
 * - 双端用运行时 DOM 判断区分，禁止用条件编译指令定义 API_BASE（vue-tsc 重复声明）。
 * - uni.request 无 PATCH，方法仅 GET / POST / PUT / DELETE。
 * - 令牌存内存 + uni.Storage，不写 URL 参数；401 清理会话。
 */

/** 小程序开发期基址；上线改为统一域名（部署配置见 .env.example 说明）。 */
export const API_BASE_DEV = 'http://192.168.2.10:3000';
export const API_BASE_PROD = 'https://your-domain.example.com';

/** H5 有 DOM；小程序逻辑层无 DOM。 */
export const IS_H5 = typeof window !== 'undefined' && typeof document !== 'undefined';

/**
 * 小程序当前基址：开发期指向局域网后端。
 * 上线前把 MP_API_BASE 改为 API_BASE_PROD（或在构建时替换该常量）。
 * 保持单一来源，不引入未注入的构建变量，避免 vue-tsc 重复声明。
 */
export const MP_API_BASE = API_BASE_DEV;
export const API_BASE = IS_H5 ? '/api' : MP_API_BASE;

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

export interface Binding {
  key: string;
  name?: string;
  sample?: string;
  fallback?: string;
  fit?: 'clip' | 'shrink' | 'wrap';
  minFontRatio?: number;
  required?: boolean;
}

export interface SchemaElement {
  id: string;
  type: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  src?: string;
  fill?: string;
  fontSize?: number;
  rotation?: number;
  zIndex?: number;
  opacity?: number;
  visible?: boolean;
  align?: string;
  lineHeight?: number;
  letterSpacing?: number;
  cornerRadius?: number;
  binding?: Binding;
  /** 旧格式占位符，迁移后保留向后兼容 */
  bind?: string;
  [key: string]: unknown;
}

export interface SchemaPage {
  id: string;
  name?: string;
  height?: number;
  elements: SchemaElement[];
}

export interface ProjectSchema {
  id: string;
  title?: string;
  width?: number;
  height?: number;
  pages: SchemaPage[];
  [key: string]: unknown;
}

export interface Template {
  id: string;
  name: string;
  category: string;
  tags?: string[];
  cover?: string | null;
  isOfficial?: boolean;
  useCount?: number;
  price?: number;
  currency?: string;
  schema: ProjectSchema;
}

export interface Project {
  id: string;
  title: string;
  cover?: string | null;
  status: 'draft' | 'published' | 'review_pending' | string;
  publishCode?: string | null;
  schema: ProjectSchema;
  updatedAt?: string;
  version?: number;
}

export interface LoginResult {
  accessToken: string;
  refreshToken?: string;
  [key: string]: unknown;
}

export interface PublishResult {
  id: string;
  title: string;
  status: string;
  publishCode: string;
  url: string;
  needsReview?: boolean;
  autoRejected?: boolean;
}

export interface AssetItem {
  id: string;
  url: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// 错误体系
// ---------------------------------------------------------------------------

/** 规范化错误：客户端只看到可读文案，不暴露堆栈。 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** 把后端错误响应映射为可读文案。 */
function parseError(status: number, body: unknown): ApiError {
  let code: string | undefined;
  let message = '请求失败，请稍后重试';
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    code = typeof b.code === 'string' ? b.code : undefined;
    if (typeof b.message === 'string') {
      message = b.message;
    } else if (Array.isArray(b.message)) {
      message = (b.message as string[]).join('；');
    }
  }
  if (status === 401) message = '登录已过期，请重新登录';
  else if (status === 403) message = '没有权限执行此操作';
  else if (status === 429) message = '操作过于频繁，请稍后再试';
  else if (status >= 500) message = '服务暂时不可用，请稍后重试';
  return new ApiError(message, status, code);
}

// ---------------------------------------------------------------------------
// Token 管理
// ---------------------------------------------------------------------------

const TOKEN_KEY = 'h5_access_token';
const REFRESH_KEY = 'h5_refresh_token';

let memoryToken = '';

export function getToken(): string {
  if (memoryToken) return memoryToken;
  try {
    memoryToken = uni.getStorageSync(TOKEN_KEY) || '';
  } catch {
    memoryToken = '';
  }
  return memoryToken;
}

export function setToken(accessToken: string, refreshToken?: string): void {
  memoryToken = accessToken || '';
  try {
    if (accessToken) uni.setStorageSync(TOKEN_KEY, accessToken);
    else uni.removeStorageSync(TOKEN_KEY);
    if (refreshToken) uni.setStorageSync(REFRESH_KEY, refreshToken);
  } catch {
    /* 存储不可用时退化为内存态 */
  }
}

export function clearToken(): void {
  memoryToken = '';
  try {
    uni.removeStorageSync(TOKEN_KEY);
    uni.removeStorageSync(REFRESH_KEY);
  } catch {
    /* ignore */
  }
}

export function isLoggedIn(): boolean {
  return !!getToken();
}

// ---------------------------------------------------------------------------
// 请求封装
// ---------------------------------------------------------------------------

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  data?: unknown;
  /** 是否附带 JWT，默认 false（公开接口不误带） */
  auth?: boolean;
  /** 5xx / 网络错误自动重试次数，默认 GET 重试 2 次，写操作不重试 */
  retry?: number;
  header?: Record<string, string>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 底层单次请求（uni.request → Promise）。 */
function rawRequest<T>(url: string, method: NonNullable<RequestOptions['method']>, data: unknown, header: Record<string, string>): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    uni.request({
      url,
      method,
      data: data as never,
      header,
      success: (res: UniApp.RequestSuccessCallbackResult) =>
        resolve({ status: res.statusCode, body: res.data }),
      fail: (err: UniApp.GeneralCallbackResult) =>
        reject(new ApiError(err.errMsg || '网络连接失败，请检查网络', 0)),
    });
  });
}

/** 统一请求：拼基址、带令牌、错误映射、有限重试、401 清会话。 */
export async function request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    data,
    auth = false,
    retry = method === 'GET' ? 2 : 0,
    header: extraHeader = {},
  } = options;
  const url = `${API_BASE}${path.startsWith('/') ? path : '/' + path}`;
  const header: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extraHeader,
  };
  if (auth) {
    const token = getToken();
    if (token) header.Authorization = `Bearer ${token}`;
  }

  let lastErr: ApiError | null = null;
  for (let attempt = 0; attempt <= retry; attempt++) {
    try {
      const { status, body } = await rawRequest<T>(url, method, data, header);
      if (status >= 200 && status < 300) return body as T;
      const err = parseError(status, body);
      // 4xx 不重试（401 单独清会话）
      if (status === 401) clearToken();
      if (status >= 400 && status < 500) throw err;
      lastErr = err;
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) throw e;
      lastErr = e instanceof ApiError ? e : new ApiError(String(e), 0);
    }
    if (attempt < retry) await sleep(300 * (attempt + 1));
  }
  throw lastErr ?? new ApiError('请求失败', 0);
}

/** 文件上传：multipart/form-data，uni.uploadFile 与 request 分离。 */
export function uploadFile(filePath: string, token?: string): Promise<AssetItem> {
  const url = `${API_BASE}/assets/upload`;
  return new Promise((resolve, reject) => {
    uni.uploadFile({
      url,
      filePath,
      name: 'file',
      header: token ? { Authorization: `Bearer ${token}` } : {},
      success: (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(parseError(res.statusCode, safeJson(res.data)));
          return;
        }
        const body = safeJson(res.data) as AssetItem;
        resolve(body);
      },
      fail: (err) => reject(new ApiError(err.errMsg || '上传失败', 0)),
    });
  });
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

// ---------------------------------------------------------------------------
// 业务端点（供各页面调用）
// ---------------------------------------------------------------------------

export const api = {
  /** 模板列表（公开），前端二次过滤仅保留含 binding 的可用模板 */
  templates: () => request<Template[]>('/templates'),
  templateCategories: () => request<string[]>('/templates/categories'),
  template: (id: string) => request<Template>(`/templates/${id}`),

  /** 手机号登录 */
  login: (account: string, password: string) =>
    request<LoginResult>('/auth/login', {
      method: 'POST',
      data: { type: 'phone', account, password },
    }),

  /** 小程序 code 换平台 JWT（与平台微信扫码登录共用 wxOpenid 身份） */
  mpLogin: (code: string) =>
    request<LoginResult>('/auth/mp/login', { method: 'POST', data: { code } }),

  /** 用模板创建作品 */
  useTemplate: (id: string, title?: string) =>
    request<Project>(`/templates/${id}/use`, {
      method: 'POST',
      data: title ? { title } : {},
      auth: true,
    }),

  /** 图片上传（JWT） */
  upload: (filePath: string) => uploadFile(filePath, getToken()),

  /** 我的作品列表 */
  projects: () => request<Project[]>('/projects', { auth: true }),

  /** 单个作品（草稿续编） */
  project: (id: string) => request<Project>(`/projects/${id}`, { auth: true }),

  /** 保存个性化后的 schema 到作品 */
  updateProject: (id: string, payload: { schema?: ProjectSchema; title?: string; cover?: string }) =>
    request<Project>(`/projects/${id}`, { method: 'PUT', data: payload, auth: true }),

  /** 发布作品 */
  publish: (projectId: string) =>
    request<PublishResult>(`/publish/${projectId}`, { method: 'POST', auth: true }),

  /** 已发布内容（公开） */
  published: (publishCode: string) => request<{ title: string; schema: ProjectSchema }>(`/p/${publishCode}`),

  /** 分享链接：复用现有 /p/:publishCode 发布页（文档 §9.3） */
  shareUrl: (publishCode: string): string => {
    const base = IS_H5 ? window.location.origin : API_BASE_PROD.replace(/\/api$/, '');
    return `${base}/p/${publishCode}`;
  },
};
