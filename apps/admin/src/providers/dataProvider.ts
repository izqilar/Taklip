import type { DataProvider } from '@refinedev/core';
import { API_URL, getStoredUser, authHeaders } from '../utility';
import { getSubject } from './scopeStore';
import {
  ROLE_MISMATCH_CODE,
  IDENTITY_CHANGED_MESSAGE,
  reportFromServerIdentity,
} from './identityDrift';

/**
 * 统一策略层拒绝码（与 web `api/client.ts`、服务端 `AccessPolicyService` 同源）。
 * 运营端不自建第二套提示文案：派发与 web 同名的 `app:policy-denied` 事件，
 * 由 App 根的 MemberPolicyNotice 展示服务端原文并引导到 web「完善个人资料」。
 */
const POLICY_DENIED_CODES = new Set([
  'PRE_ACTIVE_RESTRICTED',
  'IDENTITY_MATERIAL_REQUIRED',
  'FEATURE_ROLE_FORBIDDEN',
  // 入团审批：申请方身份资料不全（校验对象是申请方，非登录审批方）
  'APPLICANT_IDENTITY_INCOMPLETE',
]);

/**
 * 视察窗口 subject 注入：ADMIN 在服务商/代理商/用户视角下选定被视察对象后，
 * 对 provider/* / wallet/* / agent/* / flow/* 的 GET 请求追加 ?subject=<id>，使总台视察窗口看到的数据
 * 与被视察账号登录后看到的数据严格一致（后端据此改写作用域）。
 * 仅 ADMIN + 只读 GET 生效；SP/Agent/User 自身登录不带 subject，走各自的 req.user.id。
 * 注意：
 *  - api/messages/audit（权威公告审核队列）属总台职能，不注入 subject。
 *  - 用户视角(user/*)的各页面本身通过 useScopeUserId() 把 subject 作为 userId 查询参数下发，
 *    故此处【不要】再注入 ?userId=，否则会与页面参数重复成数组导致后端解析失败。
 */
/**
 * 视察窗口 subject 注入（导出复用）：
 * 除 dataProvider 自身外，编辑器宿主页（SPWorkEditor / SPTemplateEditor 的裸 fetch）
 * 与内核服务层（editorServices 的 draft/publish 路径）也必须走同一口径，
 * 否则 ADMIN 视察视角下「列表能看到、编辑加载 404」。
 *
 * @param method 请求方法（默认 GET）。GET 注入 provider|wallet|export|agent|flow 与 messages
 *        （flow/ 为「流转中心」视察视角按被视察者角色/辖区读工单所必需）；
 *        写操作（POST/PUT/PATCH/DELETE）仅注入 provider|export 与 agent/team/join-applications/*
 *        —— 服务端这些端点通过 subjectId(req, subject) 以显式 subject 解析归属
 *        （发布/取消发布/删作品/升级为服务/保存草稿/导出/加入申请接收·拒绝），
 *        使 ADMIN 视察视角可代被视察对象执行操作。
 */
export function withSubject(path: string, method?: string): string {
  // 调用方已显式指定 subject（如流转中心深链按「工单受理组织」覆盖视察对象）时不得再注入，
  // 否则 ?subject=A&subject=B 被 Express 解析成数组，服务端视察守卫会静默跳过改写。
  if (/[?&]subject=/.test(path)) return path;
  const role = getStoredUser<{ role?: string }>()?.role;
  const subject = getSubject();
  if (role === 'ADMIN' && subject) {
    const p = path.replace(/^\//, '');
    const isGet = (method ?? 'GET').toUpperCase() === 'GET';
    // 「messages」原本严格相等匹配，一旦带上 ?kind= 通道参数就不再命中、subject 丢失，
    // ADMIN 视察视角会退回成总台自身数据。改为前缀匹配，兼容 messages / messages?kind=…
    const matched = isGet
      ? /^(provider|wallet|export|agent|flow)\//.test(p) || /^messages(\?|$)/.test(p)
      : /^(provider|export)\//.test(p) || /^agent\/team\/join-applications\//.test(p);
    if (matched) {
      const sep = path.includes('?') ? '&' : '?';
      return `${path}${sep}subject=${encodeURIComponent(subject)}`;
    }
  }
  return path;
}

/**
 * 响应解析 + 错误规范化。
 *
 * 抛出的错误**必须带上 statusCode 与 url**：
 *  - statusCode：authProvider.onError 据此识别 401（会话过期）并跳登录；页面也据此
 *    判断 404 特殊态（如「钱包未创建」空态，见 consolePages SPWallet）。
 *    若只抛裸 Error，页面拿不到状态码，只能按字符串猜。
 *  - url：用于把「权限探测」请求从 401 登出逻辑里豁免掉（见 authProvider.onError）。
 */
async function parse(res: Response, url?: string): Promise<any> {
  const text = await res.text();
  let body: any = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (!res.ok) {
    // ★ 账号资质变更（403 + code=ROLE_MISMATCH）：运营端唯一的统一入口。
    // 服务端 RolesGuard 已在响应体回带当前权威身份，零额外请求即可与本地快照比对。
    // 命中后由漂移守卫弹友好提示并安排「清登录态 → 跳登录页」，错误文案同步替换为友好提示，
    // 避免 Refine / 业务页把「权限不足，无法访问此资源」这类原始错误直接抛给用户。
    if (res.status === 403 && (body as any)?.code === ROLE_MISMATCH_CODE && (body as any)?.identity) {
      const drifted = reportFromServerIdentity((body as any).identity);
      // 🔴 只有平台角色「真的变了」才是资质漂移（替换文案 + 打 ROLE_MISMATCH 码）。
      // 角色未变的 403（典型：入团 USER 经票据进了运营端、访问 ADMIN-only 看板接口）
      // 只是普通权限不足，不能标成「账号资质已变更」，否则业务页会误显示该文案。
      if (drifted) {
        const err = new Error(IDENTITY_CHANGED_MESSAGE) as Error & {
          statusCode?: number;
          url?: string;
          code?: string;
        };
        err.statusCode = 403;
        err.code = ROLE_MISMATCH_CODE;
        if (url) err.url = url;
        throw err;
      }
      // 未漂移：让下面的通用错误体解析处理，保留服务端原始 message（权限不足…）。
    }

    // ★ 会员状态 / 高风险材料 / 角色功能准入被统一策略层拒绝：
    // 仍照常抛 Error 供调用方处理，但额外派发全站唯一事件，保证两端提示语与引导一致。
    // 不设置 policy:next（跨端 localStorage/sessionStorage 不同源，无法承诺返回原目标功能）。
    if (
      res.status === 403 &&
      typeof (body as any)?.code === 'string' &&
      POLICY_DENIED_CODES.has((body as any).code) &&
      typeof window !== 'undefined'
    ) {
      const bodyAny = body as any;
      window.dispatchEvent(
        new CustomEvent('app:policy-denied', {
          detail: {
            code: bodyAny.code,
            message: typeof bodyAny.message === 'string' ? bodyAny.message : '',
            guide: typeof bodyAny.guide === 'string' ? bodyAny.guide : '/user/account',
            feature: bodyAny.feature,
            missing: Array.isArray(bodyAny.missing) ? bodyAny.missing : undefined,
            source: 'admin',
          },
        }),
      );
    }

    let message = `请求失败 (${res.status})`;
    let i18nKey: string | undefined;
    let blockers: any[] | undefined;
    // 结构化业务错误（如「回收站·彻底删除」命中生效留痕闸门）：
    // 异常过滤器把 HttpException 的响应对象直接作为 body 透传（{ code, messageKey, blockers }），
    // 也可能包裹为 { message }。两态都兼容，把明细数组透传给前端按当前语言组合提示。
    if (body && typeof body === 'object') {
      if (typeof body.messageKey === 'string') {
        i18nKey = body.messageKey;
        if (Array.isArray(body.blockers)) blockers = body.blockers;
      } else if (typeof body.message === 'string') {
        message = body.message;
      } else if (body.message && typeof body.message === 'object') {
        if (typeof body.message.messageKey === 'string') {
          i18nKey = body.message.messageKey;
          if (Array.isArray(body.message.blockers)) blockers = body.message.blockers;
        } else {
          message = Array.isArray(body.message) ? body.message.join('; ') : '请求失败';
        }
      }
    } else if (typeof body === 'string') {
      message = body;
    }
    const err = new Error(message) as Error & {
      statusCode?: number;
      url?: string;
      blockers?: any[];
      i18nKey?: string;
    };
    err.statusCode = res.status;
    if (i18nKey) err.i18nKey = i18nKey;
    if (blockers) err.blockers = blockers;
    if (url) err.url = url;
    throw err;
  }
  return body;
}

/**
 * 通用 dataProvider：resource 名即后端路由路径（如 "admin/users"）。
 * 后端列表返回 { total, items }，详情/写操作返回裸对象（或 { data }）。
 */
export const dataProvider: DataProvider = {
  getApiUrl: () => API_URL,

  getList: async ({ resource, pagination, filters }) => {
    const query = new URLSearchParams();
    if (pagination) {
      const p = pagination as { current?: number; pageSize?: number; mode?: string };
      query.set('page', String(p.current ?? 1));
      query.set('pageSize', String(p.pageSize ?? 10));
    }
    (filters ?? []).forEach((f: any) => {
      if (f.value == null || f.value === '') return;
      if (f.operator === 'contains' || f.operator === 'eq') {
        query.set(f.field, String(f.value));
      }
    });
    const listUrl = withSubject(`${resource}?${query.toString()}`);
    const res = await fetch(`${API_URL}/${listUrl}`, { headers: authHeaders() });
    const body = await parse(res, `${API_URL}/${listUrl}`);
    const data: any[] = Array.isArray(body) ? body : body.items ?? body.data ?? [];
    const total: number = typeof body.total === 'number' ? body.total : data.length;
    return { data, total };
  },

  getOne: async ({ resource, id }) => {
    const oneUrl = withSubject(`${resource}/${id}`);
    const res = await fetch(`${API_URL}/${oneUrl}`, { headers: authHeaders() });
    const body = await parse(res, `${API_URL}/${oneUrl}`);
    return { data: body.data ?? body };
  },

  getMany: async () => ({ data: [] }),

  create: async ({ resource, variables }) => {
    // 写操作同样要注入 subject：ADMIN 视察视角下「新建」归属必须落到被视察对象，
    // 否则会静默创建在 ADMIN 名下（列表看不到、被视察对象也看不到）。
    const url = withSubject(resource, 'POST');
    const res = await fetch(`${API_URL}/${url}`, {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(variables),
    });
    const body = await parse(res, `${API_URL}/${url}`);
    return { data: body.data ?? body };
  },

  update: async ({ resource, id, variables }) => {
    // 同上：更新也要按被视察对象归属执行。
    const url = withSubject(`${resource}/${id}`, 'PATCH');
    const res = await fetch(`${API_URL}/${url}`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(variables),
    });
    const body = await parse(res, `${API_URL}/${url}`);
    return { data: body.data ?? body };
  },

  deleteOne: async () => {
    throw new Error('该后台不支持删除用户');
  },

  custom: async ({ url, method, payload, headers }) => {
    // 写操作同样注入 subject（provider/export 域）：ADMIN 视察视角下发布/删除/升级/
    // 导出按被视察对象归属执行；非视察登录（SP/USER 自身）getSubject() 为空，不受影响。
    const finalUrl = withSubject(url, method);
    const res = await fetch(`${API_URL}/${finalUrl}`, {
      // 统一大写：fetch 仅对 GET/HEAD/POST/PUT/DELETE/OPTIONS 自动规范，
      // 小写的 'patch' 原样发送会导致浏览器 CORS 方法比对（大小写敏感）失败，抛 "Failed to fetch"。
      method: (method ?? 'GET').toUpperCase(),
      headers: { ...authHeaders(), 'Content-Type': 'application/json', ...(headers ?? {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const body = await parse(res, `${API_URL}/${finalUrl}`);
    return { data: body };
  },
};
