// Model presets for the OpenAI-compatible adapter (chat only), and endpoints whose terms forbid use from
// an app like this. Model ids were read from each provider's docs on 2026-11-27; they are editable and are
// refreshed from GET {baseUrl}/models where the provider has it. See docs/APP-PLAN.md §12.2.

export const PRESETS_CHECKED = '2026-11-27';

export const MODEL_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    group: 'api',
    baseUrl: 'https://api.deepseek.com',
    altBaseUrls: [],
    keyEnv: 'DEEPSEEK_API_KEY',
    models: ['deepseek-v4-pro', 'deepseek-flash'],
    listModels: true,
    docs: 'https://api-docs.deepseek.com/',
    terms: 'https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html',
  },
  {
    id: 'qwen',
    label: 'Qwen (Model Studio)',
    group: 'api',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    altBaseUrls: [
      { label: 'China (Beijing)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      { label: 'Singapore workspace', baseUrl: 'https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1' },
      { label: 'Beijing workspace', baseUrl: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' },
    ],
    keyEnv: 'DASHSCOPE_API_KEY',
    models: ['qwen4-max', 'qwen3.8-flash', 'qwen3.7-max', 'qwen3.7-plus', 'qwen3-coder-flash'],
    listModels: false, // not documented for compatible mode; we try, then fall back to this list
    note: 'Keys work only in the region they were created in.',
    docs: 'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope',
    terms: 'https://www.alibabacloud.com/help/en/model-studio/related-agreements',
  },
  {
    id: 'moonshot',
    label: 'Kimi (Moonshot)',
    group: 'api',
    baseUrl: 'https://api.moonshot.ai/v1',
    altBaseUrls: [{ label: 'China', baseUrl: 'https://api.moonshot.cn/v1' }],
    keyEnv: 'MOONSHOT_API_KEY',
    models: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'],
    listModels: true,
    docs: 'https://platform.kimi.ai/docs/overview',
    terms: 'https://platform.kimi.ai/docs/agreement/modeluse',
  },
  {
    id: 'zhipu',
    label: 'GLM (Zhipu / Z.ai)',
    group: 'api',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    altBaseUrls: [{ label: 'China', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' }],
    keyEnv: 'ZAI_API_KEY',
    models: ['glm-5.3', 'glm-5.2', 'glm-5.1', 'glm-5', 'glm-4.7'],
    listModels: false,
    docs: 'https://docs.z.ai/guides/overview/quick-start',
    terms: 'https://docs.z.ai/legal-agreement/terms-of-use',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    group: 'api',
    baseUrl: 'https://openrouter.ai/api/v1',
    altBaseUrls: [],
    keyEnv: 'OPENROUTER_API_KEY',
    models: ['openrouter/auto'],
    listModels: true,
    docs: 'https://openrouter.ai/docs/quickstart',
    terms: 'https://openrouter.ai/terms',
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    group: 'api',
    baseUrl: 'https://api.openai.com/v1',
    altBaseUrls: [],
    keyEnv: 'OPENAI_API_KEY',
    models: [],
    listModels: true,
    docs: 'https://platform.openai.com/docs/api-reference',
    terms: 'https://openai.com/policies/services-agreement/',
  },
  {
    id: 'gemini',
    label: 'Gemini API (AI Studio key)',
    group: 'api',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    altBaseUrls: [],
    keyEnv: 'GEMINI_API_KEY',
    models: ['gemini-3.8-flash'],
    listModels: true,
    note: 'The terms-safe way to use Gemini models from Agent Hub (agy on a consumer plan is not).',
    docs: 'https://ai.google.dev/gemini-api/docs/openai',
    terms: 'https://aistudio.google.com/docs/terms',
  },
  {
    id: 'ollama',
    label: 'Ollama (local)',
    group: 'local',
    baseUrl: 'http://localhost:11434/v1',
    altBaseUrls: [],
    keyEnv: '',
    models: [],
    listModels: true,
    docs: 'https://docs.ollama.com/api/openai-compatibility',
    terms: '',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    group: 'local',
    baseUrl: 'http://localhost:1234/v1',
    altBaseUrls: [],
    keyEnv: '',
    models: [],
    listModels: true,
    docs: 'https://lmstudio.ai/docs/developer/openai-compat',
    terms: '',
  },
];

/** Subscription "coding plan" endpoints whose terms forbid direct use from your own apps. */
export const BLOCKED_ENDPOINTS = [
  {
    re: /^https?:\/\/coding(-intl)?\.dashscope\.aliyuncs\.com\//i,
    why: 'Qwen Coding Plan endpoints are only for the interactive coding tools Alibaba Cloud lists; direct API use from scripts or apps is prohibited.',
    source: 'https://www.alibabacloud.com/help/en/model-studio/coding-plan',
  },
  {
    re: /^https?:\/\/api\.kimi\.(ai|com)\/coding\b/i,
    why: 'Kimi Code membership endpoints are for personal, interactive use in Kimi Code; scripted use and proxies are not allowed.',
    source: 'https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html',
  },
  {
    re: /^https?:\/\/(api\.z\.ai|open\.bigmodel\.cn)\/api\/coding\//i,
    why: 'The GLM Coding Plan may only be used in officially supported tools, not called directly from your own applications.',
    source: 'https://docs.z.ai/legal-agreement/subscription-terms',
  },
];

export function blockedEndpoint(baseUrl) {
  const u = String(baseUrl || '');
  return BLOCKED_ENDPOINTS.find((b) => b.re.test(u.endsWith('/') ? u : `${u}/`)) || null;
}

/** Qwen Coding Plan keys start with sk-sp- (Model Studio docs). */
export function blockedKeyKind(key) {
  return /^sk-sp-/i.test(String(key || '').trim()) ? 'a Qwen Coding Plan key (sk-sp-…), which may not be used from your own apps' : null;
}

export function presetById(id) {
  return MODEL_PRESETS.find((p) => p.id === id) || null;
}
