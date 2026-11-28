import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { DEFAULT_MESSAGES, type AiPolishMessages, type AiRenderRoleLite } from './types';
import { AI_CONFIG_VERSION_KEY, readAiConfigVersion } from './ai-config-sync';

export interface AiPolishContextValue {
  /** 后端是否配置了可用 provider（无则所有按钮自动隐藏） */
  globalEnabled: boolean;
  defaultVendor?: string;
  /** 启用的渲染角色（来自 GET /api/ai/roles） */
  roles: AiRenderRoleLite[];
  /** 解析某场景命中的渲染角色：显式 role > scene 映射 > 无 */
  resolveRole: (scene?: string, role?: string) => AiRenderRoleLite | undefined;
  /** API 基址（web 传 '/api'，admin 传 API_URL） */
  baseUrl: string;
  /** 取当前 JWT（不传则不带鉴权头） */
  getToken?: () => string | null;
  messages: AiPolishMessages;
  /** 重新拉取 config + roles（provider/角色变更后调用） */
  refresh: () => Promise<void>;
}

export const AiPolishContext = createContext<AiPolishContextValue | null>(null);

export interface AiPolishProviderProps {
  children: ReactNode;
  baseUrl?: string;
  getToken?: () => string | null;
  messages?: Partial<AiPolishMessages>;
  /** 注入自定义 fetch（测试/SSR 用），默认全局 fetch */
  fetchImpl?: typeof fetch;
}

/**
 * AI 润色全局 Provider —— 在应用根部挂载一次。
 * 进入时并行拉取 /api/ai/config 与 /api/ai/roles，缓存结果供所有 LongText* 组件使用。
 */
export function AiPolishProvider({
  children,
  baseUrl = '/api',
  getToken,
  messages,
  fetchImpl,
}: AiPolishProviderProps) {
  const [globalEnabled, setGlobalEnabled] = useState(false);
  const [defaultVendor, setDefaultVendor] = useState<string | undefined>();
  const [roles, setRoles] = useState<AiRenderRoleLite[]>([]);
  const merged: AiPolishMessages = { ...DEFAULT_MESSAGES, ...(messages ?? {}) };
  /** 最近一次 config/roles 拉取时间（focus / visibilitychange 兜底重拉的节流依据） */
  const lastLoadAtRef = useRef(0);

  const load = useCallback(async () => {
    lastLoadAtRef.current = Date.now();
    const f = fetchImpl ?? fetch;
    const headers: Record<string, string> = {};
    if (getToken) {
      const t = getToken();
      if (t) headers['Authorization'] = `Bearer ${t}`;
    }
    try {
      const [cfgRes, rolesRes] = await Promise.all([
        f(`${baseUrl}/ai/config`, { headers }),
        f(`${baseUrl}/ai/roles`, { headers }),
      ]);
      const cfg = cfgRes.ok ? await cfgRes.json() : {};
      const rs = rolesRes.ok ? await rolesRes.json() : [];
      setGlobalEnabled(!!cfg?.globalEnabled);
      setDefaultVendor(cfg?.defaultVendor);
      setRoles(Array.isArray(rs) ? rs : []);
    } catch {
      // 网络异常不阻断：按钮保持隐藏，降级为无 AI
    }
  }, [baseUrl, getToken, fetchImpl]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 页面重新可见 / 聚焦时的兜底重拉（1.5s 节流，避免 visibilitychange + focus 双触发重复请求） */
  const reloadThrottled = useCallback(() => {
    if (Date.now() - lastLoadAtRef.current < 1500) return;
    void load();
  }, [load]);

  /**
   * 🔴 跨页面同步：AI 配置在管理总台变更后，其他已打开的页面各自持有的 Provider 实例
   * 不会自动感知。监听同源 localStorage 版本戳 + 页面重新可见/聚焦，触发 reload，
   * 保证「全平台停用全部模型 ⇒ 所有页面润色按钮隐藏」在无刷新时也成立。
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let lastVersion = readAiConfigVersion();

    const onStorage = (e: StorageEvent) => {
      if (e.key !== AI_CONFIG_VERSION_KEY) return;
      const v = Number(e.newValue ?? '0') || 0;
      if (v !== lastVersion) {
        lastVersion = v;
        void load();
      }
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const v = readAiConfigVersion();
      if (v !== lastVersion) {
        lastVersion = v;
        void load();
      } else {
        // 🔴 跨端兜底：web(:5173) 与 admin(:5174) 的 localStorage 互相隔离，
        //    运营端「模型接入」启用/停用后写的版本戳到不了 web 端 ⇒ web 端 Provider
        //    一直缓存旧的 globalEnabled，出现「运营端有 AI 润色按钮、web 端同字段没有」。
        //    页面重新可见时无条件重拉一次 config，保证两端按钮显隐最终一致。
        reloadThrottled();
      }
    };
    const onFocus = () => {
      const v = readAiConfigVersion();
      if (v !== lastVersion) {
        lastVersion = v;
        void load();
      } else {
        reloadThrottled();
      }
    };

    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
    };
  }, [load, reloadThrottled]);

  const resolveRole = useCallback(
    (scene?: string, role?: string): AiRenderRoleLite | undefined => {
      if (role) {
        const r = roles.find((x) => x.key === role);
        if (r) return r;
      }
      if (scene) {
        const r = roles.find((x) => x.scene === scene);
        if (r) return r;
      }
      return undefined;
    },
    [roles],
  );

  const value: AiPolishContextValue = {
    globalEnabled,
    defaultVendor,
    roles,
    resolveRole,
    baseUrl,
    getToken,
    messages: merged,
    refresh: load,
  };

  return <AiPolishContext.Provider value={value}>{children}</AiPolishContext.Provider>;
}

/** 读取 AI 润色上下文；必须在 <AiPolishProvider> 内使用 */
export function useAiPolishContext(): AiPolishContextValue {
  const ctx = useContext(AiPolishContext);
  if (!ctx) throw new Error('useAiPolishContext 必须在 <AiPolishProvider> 内使用');
  return ctx;
}
