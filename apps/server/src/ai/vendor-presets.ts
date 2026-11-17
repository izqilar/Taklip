/**
 * 厂商预设 —— 统一以 OpenAI 兼容 /v1/chat/completions 为内部标准。
 * 各厂商仅差异 baseUrl / 鉴权头 / 模型名；本地与中转类（ollama / ccswitch / custom）
 * 的 apiKey 可空，由运营在「AI接入」详情页填入。
 */

export type VendorKey = 'openai' | 'google' | 'claude' | 'ollama' | 'ccswitch' | 'custom';

export interface VendorPreset {
  key: VendorKey;
  label: string;
  defaultBaseUrl: string;
  /** bearer: Authorization: Bearer；apikey-header: 自定义头；none: 无鉴权（本地） */
  auth: 'bearer' | 'apikey-header' | 'none';
  /** claude 等需要额外固定头 */
  extraHeaders?: Record<string, string>;
  /** apiKey 是否可空（本地/中转） */
  apiKeyOptional?: boolean;
}

export const VENDOR_PRESETS: Record<VendorKey, VendorPreset> = {
  openai: {
    key: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    auth: 'bearer',
  },
  google: {
    key: 'google',
    label: 'Google (Gemini OpenAI 兼容层)',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    auth: 'bearer',
  },
  claude: {
    key: 'claude',
    label: 'Claude (Anthropic)',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    auth: 'apikey-header',
    extraHeaders: { 'anthropic-version': '2023-06-01' },
  },
  ollama: {
    key: 'ollama',
    label: 'Ollama (本地)',
    defaultBaseUrl: 'http://localhost:11434/v1',
    auth: 'none',
    apiKeyOptional: true,
  },
  ccswitch: {
    key: 'ccswitch',
    label: 'cc-switch (中转)',
    defaultBaseUrl: '',
    auth: 'bearer',
    apiKeyOptional: true,
  },
  custom: {
    key: 'custom',
    label: '自定义 (OpenAI 兼容)',
    defaultBaseUrl: '',
    auth: 'bearer',
    apiKeyOptional: true,
  },
};

export function isVendorKey(v: unknown): v is VendorKey {
  return typeof v === 'string' && v in VENDOR_PRESETS;
}
