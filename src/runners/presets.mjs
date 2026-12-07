// Model presets for the OpenAI-compatible adapter (with autonomous in-process Agent Hub MCP tools),
// curated ACP v1 stdio presets, native per-turn CLI presets, and endpoints whose terms forbid use
// from an app like this. Model IDs were verified on 2026-12-01; they are editable and refreshed
// from GET {baseUrl}/models where the provider supports it.

export const PRESETS_CHECKED = '2026-12-01';

export const MODEL_PRESETS = [
  // ---------------- Global Frontier ----------------
  {
    id: 'openai',
    label: 'OpenAI API',
    group: 'frontier',
    region: 'global',
    baseUrl: 'https://api.openai.com/v1',
    altBaseUrls: [],
    envKey: 'OPENAI_API_KEY',
    keyEnv: 'OPENAI_API_KEY',
    models: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-5.4', 'gpt-5.4-mini'],
    defaultModel: 'gpt-6.2-sol',
    isLocal: false,
    listModels: true,
    note: 'Direct OpenAI API with your own API key. Use Detect models to refresh your account list.',
    docs: 'https://platform.openai.com/docs/api-reference',
    terms: 'https://openai.com/policies/services-agreement/',
  },
  {
    id: 'gemini',
    label: 'Gemini API (AI Studio)',
    group: 'frontier',
    region: 'global',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    altBaseUrls: [],
    envKey: 'GEMINI_API_KEY',
    keyEnv: 'GEMINI_API_KEY',
    models: ['gemini-3.8-flash', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.1-pro-preview'],
    defaultModel: 'gemini-3.8-flash',
    isLocal: false,
    listModels: true,
    note: 'Direct Gemini API with your own AI Studio key (Mar 23, 2026 Gemini API terms). Unmodified agy CLI is also permitted via Antigravity Supported Interfaces (Dec 1, 2026).',
    docs: 'https://ai.google.dev/gemini-api/docs/openai',
    terms: 'https://ai.google.dev/gemini-api/terms',
  },
  {
    id: 'xai',
    label: 'xAI Grok',
    group: 'frontier',
    region: 'global',
    baseUrl: 'https://api.x.ai/v1',
    altBaseUrls: [{ label: 'US region', baseUrl: 'https://us.api.x.ai/v1' }],
    envKey: 'XAI_API_KEY',
    keyEnv: 'XAI_API_KEY',
    models: ['grok-4.7', 'grok-4.6', 'grok-4.3', 'grok-4.20'],
    defaultModel: 'grok-4.7',
    isLocal: false,
    listModels: true,
    note: 'xAI Grok API with native tool calling and GET /models discovery.',
    docs: 'https://docs.x.ai/docs/api-reference',
    terms: 'https://x.ai/legal/terms-of-service',
  },
  {
    id: 'meta-llama',
    label: 'Meta Llama API',
    group: 'frontier',
    region: 'global',
    baseUrl: 'https://api.llama.com/compat/v1',
    altBaseUrls: [],
    envKey: 'LLAMA_API_KEY',
    keyEnv: 'LLAMA_API_KEY',
    models: ['Llama-4-Maverick-17B-128E-Instruct-FP8', 'Llama-4-Scout-17B-16E-Instruct-FP8'],
    defaultModel: 'Llama-4-Maverick-17B-128E-Instruct-FP8',
    isLocal: false,
    listModels: true,
    note: 'Official Meta Llama OpenAI-compatible API (Maverick 1M ctx, Scout 10M ctx).',
    docs: 'https://llama.developer.meta.com/docs/',
    terms: 'https://www.llama.com/llama4/license/',
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    group: 'frontier',
    region: 'global',
    baseUrl: 'https://api.mistral.ai/v1',
    altBaseUrls: [],
    envKey: 'MISTRAL_API_KEY',
    keyEnv: 'MISTRAL_API_KEY',
    models: ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest', 'codestral-latest'],
    defaultModel: 'mistral-large-latest',
    isLocal: false,
    listModels: true,
    note: 'Mistral Large, Medium, Small & Codestral models via OpenAI-compatible API.',
    docs: 'https://docs.mistral.ai/api/',
    terms: 'https://mistral.ai/terms/',
  },
  {
    id: 'cohere',
    label: 'Cohere',
    group: 'frontier',
    region: 'global',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    altBaseUrls: [],
    envKey: 'COHERE_API_KEY',
    keyEnv: 'COHERE_API_KEY',
    models: ['command-a-plus-05-2026'],
    defaultModel: 'command-a-plus-05-2026',
    isLocal: false,
    listModels: true,
    note: 'Cohere native OpenAI compatibility endpoint with function calling.',
    docs: 'https://docs.cohere.com/docs/compatibility-api',
    terms: 'https://cohere.com/terms-of-use',
  },

  // ---------------- Chinese Frontier (standard pay-as-you-go API endpoints only) ----------------
  {
    id: 'deepseek',
    label: 'DeepSeek',
    group: 'china',
    region: 'global',
    baseUrl: 'https://api.deepseek.com/v1',
    altBaseUrls: [],
    envKey: 'DEEPSEEK_API_KEY',
    keyEnv: 'DEEPSEEK_API_KEY',
    models: ['deepseek-v4-pro', 'deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'],
    defaultModel: 'deepseek-v4-pro',
    isLocal: false,
    listModels: true,
    note: 'Standard DeepSeek pay-as-you-go API (V4 Pro 1M ctx & V4.1 Flash).',
    docs: 'https://api-docs.deepseek.com/',
    terms: 'https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html',
  },
  {
    id: 'qwen',
    label: 'Alibaba Qwen (Global)',
    group: 'china',
    region: 'global',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    altBaseUrls: [
      { label: 'China (Beijing)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      { label: 'Singapore workspace', baseUrl: 'https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1' },
    ],
    envKey: 'DASHSCOPE_API_KEY',
    keyEnv: 'DASHSCOPE_API_KEY',
    models: ['qwen4-max', 'qwen3-coder-plus', 'qwen3-coder-flash', 'qwen3.7-max', 'qwen3.6-plus'],
    defaultModel: 'qwen3-coder-plus',
    isLocal: false,
    listModels: false,
    note: 'International (Singapore) Model Studio endpoint. Region keys are not interchangeable; use standard pay-as-you-go keys (not sk-sp- Coding Plan keys).',
    docs: 'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope',
    terms: 'https://www.alibabacloud.com/help/en/model-studio/related-agreements',
  },
  {
    id: 'qwen-cn',
    label: 'Alibaba Qwen (China)',
    group: 'china',
    region: 'china',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    altBaseUrls: [
      { label: 'Global (Singapore)', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
      { label: 'Beijing workspace', baseUrl: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' },
    ],
    envKey: 'DASHSCOPE_API_KEY',
    keyEnv: 'DASHSCOPE_API_KEY',
    models: ['qwen4-max', 'qwen3-coder-plus', 'qwen3-coder-flash', 'qwen3.7-max', 'qwen3.6-plus'],
    defaultModel: 'qwen3-coder-plus',
    isLocal: false,
    listModels: false,
    note: 'Mainland China (Beijing) Model Studio endpoint. Keys work only in the region created; use standard pay-as-you-go keys (not sk-sp- Coding Plan keys).',
    docs: 'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope',
    terms: 'https://www.alibabacloud.com/help/en/model-studio/related-agreements',
  },
  {
    id: 'kimi',
    label: 'Moonshot Kimi (Global)',
    group: 'china',
    region: 'global',
    baseUrl: 'https://api.moonshot.ai/v1',
    altBaseUrls: [{ label: 'China', baseUrl: 'https://api.moonshot.cn/v1' }],
    envKey: 'MOONSHOT_API_KEY',
    keyEnv: 'MOONSHOT_API_KEY',
    models: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'],
    defaultModel: 'kimi-k3.1-pro',
    isLocal: false,
    listModels: true,
    note: 'Global Moonshot pay-as-you-go API. Domestic and international keys are not interchangeable.',
    docs: 'https://platform.kimi.ai/docs/overview',
    terms: 'https://platform.kimi.ai/docs/agreement/modeluse',
  },
  {
    id: 'kimi-cn',
    label: 'Moonshot Kimi (China)',
    group: 'china',
    region: 'china',
    baseUrl: 'https://api.moonshot.cn/v1',
    altBaseUrls: [{ label: 'Global', baseUrl: 'https://api.moonshot.ai/v1' }],
    envKey: 'MOONSHOT_API_KEY',
    keyEnv: 'MOONSHOT_API_KEY',
    models: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'],
    defaultModel: 'kimi-k3.1-pro',
    isLocal: false,
    listModels: true,
    note: 'Mainland China Moonshot pay-as-you-go API. Domestic and international keys are not interchangeable.',
    docs: 'https://platform.moonshot.cn/docs/overview',
    terms: 'https://platform.kimi.ai/docs/agreement/modeluse',
  },
  {
    id: 'glm',
    label: 'Zhipu GLM / Z.ai (Global)',
    group: 'china',
    region: 'global',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    altBaseUrls: [{ label: 'China (BigModel)', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' }],
    envKey: 'ZAI_API_KEY',
    keyEnv: 'ZAI_API_KEY',
    models: ['glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx', 'glm-5'],
    defaultModel: 'glm-5.3',
    isLocal: false,
    listModels: false,
    note: 'Global Z.ai standard pay-as-you-go API (standard keys, not Coding Plan).',
    docs: 'https://docs.z.ai/guides/overview/quick-start',
    terms: 'https://docs.z.ai/legal-agreement/terms-of-use',
  },
  {
    id: 'glm-cn',
    label: 'Zhipu GLM / BigModel (China)',
    group: 'china',
    region: 'china',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    altBaseUrls: [{ label: 'Global (Z.ai)', baseUrl: 'https://api.z.ai/api/paas/v4' }],
    envKey: 'ZHIPU_API_KEY',
    keyEnv: 'ZHIPU_API_KEY',
    models: ['glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx', 'glm-5'],
    defaultModel: 'glm-5.3',
    isLocal: false,
    listModels: false,
    note: 'Mainland China BigModel standard pay-as-you-go API.',
    docs: 'https://open.bigmodel.cn/dev/api',
    terms: 'https://docs.z.ai/legal-agreement/terms-of-use',
  },
  {
    id: 'minimax',
    label: 'MiniMax (Global)',
    group: 'china',
    region: 'global',
    baseUrl: 'https://api.minimax.io/v1',
    altBaseUrls: [{ label: 'China', baseUrl: 'https://api.minimaxi.com/v1' }],
    envKey: 'MINIMAX_API_KEY',
    keyEnv: 'MINIMAX_API_KEY',
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'],
    defaultModel: 'MiniMax-M3.1-Flash',
    isLocal: false,
    listModels: false,
    note: 'Global MiniMax OpenAI-compatible API (M3/M3.1 family).',
    docs: 'https://platform.minimax.io/docs',
    terms: 'https://www.minimax.io/protocol/terms-of-service',
  },
  {
    id: 'minimax-cn',
    label: 'MiniMax (China)',
    group: 'china',
    region: 'china',
    baseUrl: 'https://api.minimaxi.com/v1',
    altBaseUrls: [{ label: 'Global', baseUrl: 'https://api.minimax.io/v1' }],
    envKey: 'MINIMAX_API_KEY',
    keyEnv: 'MINIMAX_API_KEY',
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'],
    defaultModel: 'MiniMax-M3.1-Flash',
    isLocal: false,
    listModels: false,
    note: 'Mainland China MiniMax OpenAI-compatible API (M3/M3.1 family).',
    docs: 'https://platform.minimaxi.com/document/Introduction',
    terms: 'https://www.minimax.io/protocol/terms-of-service',
  },
  {
    id: 'doubao',
    label: 'ByteDance Doubao (Ark CN)',
    group: 'china',
    region: 'china',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    altBaseUrls: [{ label: 'BytePlus Global (SG)', baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3' }],
    envKey: 'ARK_API_KEY',
    keyEnv: 'ARK_API_KEY',
    models: ['doubao-seed-2.0-code', 'doubao-seed-code'],
    defaultModel: 'doubao-seed-2.0-code',
    isLocal: false,
    listModels: false,
    note: 'Mainland China Volcano Engine Ark standard API (/api/v3).',
    docs: 'https://www.volcengine.com/docs/82379',
    terms: 'https://www.volcengine.com/docs/6256/64902',
  },
  {
    id: 'doubao-intl',
    label: 'BytePlus ModelArk (Global)',
    group: 'china',
    region: 'global',
    baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    altBaseUrls: [
      { label: 'BytePlus EU (West)', baseUrl: 'https://ark.eu-west.bytepluses.com/api/v3' },
      { label: 'Volcano Ark (China)', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    ],
    envKey: 'ARK_API_KEY',
    keyEnv: 'ARK_API_KEY',
    models: ['seed-2-0-code-preview-260328', 'dola-seed-2-1-turbo-260628', 'seed-2-0-pro-260328', 'seed-2-0-lite-260428'],
    defaultModel: 'seed-2-0-code-preview-260328',
    isLocal: false,
    listModels: false,
    note: 'Global BytePlus ModelArk (Singapore / EU) standard API using BytePlus Seed model IDs.',
    docs: 'https://docs.byteplus.com/en/docs/ModelArk/Overview',
    terms: 'https://www.byteplus.com/en/legal/terms-of-service',
  },
  {
    id: 'stepfun',
    label: 'StepFun',
    group: 'china',
    region: 'global',
    baseUrl: 'https://api.stepfun.ai/v1',
    altBaseUrls: [{ label: 'China', baseUrl: 'https://api.stepfun.com/v1' }],
    envKey: 'STEPFUN_API_KEY',
    keyEnv: 'STEPFUN_API_KEY',
    models: ['step-5', 'step-3.7-flash', 'step-3.5-flash'],
    defaultModel: 'step-5',
    isLocal: false,
    listModels: true,
    note: 'StepFun standard API (global .ai or domestic .com endpoint).',
    docs: 'https://platform.stepfun.ai/docs/en/overview/quickstart',
    terms: 'https://www.stepfun.com/terms',
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow (Global)',
    group: 'china',
    region: 'global',
    baseUrl: 'https://api.siliconflow.com/v1',
    altBaseUrls: [{ label: 'China', baseUrl: 'https://api.siliconflow.cn/v1' }],
    envKey: 'SILICONFLOW_API_KEY',
    keyEnv: 'SILICONFLOW_API_KEY',
    models: [
      'deepseek-ai/DeepSeek-V4-Pro',
      'deepseek-ai/DeepSeek-V4.1-Flash',
      'Qwen/Qwen3-Coder-480B-A35B-Instruct',
      'zai-org/GLM-5.3',
    ],
    defaultModel: 'deepseek-ai/DeepSeek-V4-Pro',
    isLocal: false,
    listModels: true,
    note: 'Global SiliconFlow multi-model inference router (uses vendor/model IDs).',
    docs: 'https://docs.siliconflow.com/',
    terms: 'https://cloud.siliconflow.com/terms',
  },
  {
    id: 'siliconflow-cn',
    label: 'SiliconFlow (China)',
    group: 'china',
    region: 'china',
    baseUrl: 'https://api.siliconflow.cn/v1',
    altBaseUrls: [{ label: 'Global', baseUrl: 'https://api.siliconflow.com/v1' }],
    envKey: 'SILICONFLOW_API_KEY',
    keyEnv: 'SILICONFLOW_API_KEY',
    models: [
      'deepseek-ai/DeepSeek-V4-Pro',
      'deepseek-ai/DeepSeek-V4.1-Flash',
      'Qwen/Qwen3-Coder-480B-A35B-Instruct',
      'zai-org/GLM-5.3',
    ],
    defaultModel: 'deepseek-ai/DeepSeek-V4-Pro',
    isLocal: false,
    listModels: true,
    note: 'Mainland China SiliconFlow multi-model inference router (uses vendor/model IDs).',
    docs: 'https://docs.siliconflow.cn/',
    terms: 'https://siliconflow.cn/terms',
  },

  // ---------------- Routers & Fast Inference ----------------
  {
    id: 'openrouter',
    label: 'OpenRouter',
    group: 'router',
    region: 'global',
    baseUrl: 'https://openrouter.ai/api/v1',
    altBaseUrls: [],
    envKey: 'OPENROUTER_API_KEY',
    keyEnv: 'OPENROUTER_API_KEY',
    models: [
      'openrouter/auto-code',
      'openrouter/auto',
      'x-ai/grok-4.7',
      'deepseek/deepseek-v4.1-flash',
      'qwen/qwen4-max',
      'anthropic/claude-sonnet-5.5',
      'openai/gpt-6-astra',
    ],
    defaultModel: 'openrouter/auto-code',
    isLocal: false,
    listModels: true,
    note: 'Unified multi-model router; openrouter/auto-code routes coding tasks automatically.',
    docs: 'https://openrouter.ai/docs/quickstart',
    terms: 'https://openrouter.ai/terms',
  },
  {
    id: 'groq',
    label: 'Groq',
    group: 'router',
    region: 'global',
    baseUrl: 'https://api.groq.com/openai/v1',
    altBaseUrls: [],
    envKey: 'GROQ_API_KEY',
    keyEnv: 'GROQ_API_KEY',
    models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile'],
    defaultModel: 'openai/gpt-oss-120b',
    isLocal: false,
    listModels: true,
    note: 'Ultra-low-latency LPU inference with OpenAI function calling.',
    docs: 'https://console.groq.com/docs/openai',
    terms: 'https://groq.com/terms-of-use/',
  },
  {
    id: 'together',
    label: 'Together AI',
    group: 'router',
    region: 'global',
    baseUrl: 'https://api.together.xyz/v1',
    altBaseUrls: [],
    envKey: 'TOGETHER_API_KEY',
    keyEnv: 'TOGETHER_API_KEY',
    models: [
      'deepseek-ai/DeepSeek-V4.1-Flash',
      'zai-org/GLM-5.3',
      'zai-org/GLM-5.3-Flash',
      'meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8',
    ],
    defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash',
    isLocal: false,
    listModels: true,
    note: 'Hosted open-weight frontier models with live GET /models discovery.',
    docs: 'https://docs.together.ai/docs/openai-api-compatibility',
    terms: 'https://www.together.ai/terms-of-service',
  },
  {
    id: 'fireworks',
    label: 'Fireworks AI',
    group: 'router',
    region: 'global',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    altBaseUrls: [],
    envKey: 'FIREWORKS_API_KEY',
    keyEnv: 'FIREWORKS_API_KEY',
    models: [
      'accounts/fireworks/models/deepseek-v4p1-flash',
      'accounts/fireworks/models/llama4-maverick-instruct-basic',
    ],
    defaultModel: 'accounts/fireworks/models/deepseek-v4p1-flash',
    isLocal: false,
    listModels: true,
    note: 'Fast serverless inference; click Detect models to load current account model IDs.',
    docs: 'https://docs.fireworks.ai/tools-sdks/openai-compatibility',
    terms: 'https://fireworks.ai/terms-of-service',
  },

  // ---------------- Local / Offline (no key required) ----------------
  {
    id: 'ollama',
    label: 'Ollama (local)',
    group: 'local',
    region: 'local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    altBaseUrls: [{ label: 'localhost', baseUrl: 'http://localhost:11434/v1' }],
    envKey: '',
    keyEnv: '',
    models: [],
    defaultModel: '',
    isLocal: true,
    listModels: true,
    note: 'Local Ollama server (no API key required). Tool-capable models get autonomous Hub MCP tools.',
    docs: 'https://docs.ollama.com/api/openai-compatibility',
    terms: '',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    group: 'local',
    region: 'local',
    baseUrl: 'http://127.0.0.1:1234/v1',
    altBaseUrls: [{ label: 'localhost', baseUrl: 'http://localhost:1234/v1' }],
    envKey: '',
    keyEnv: '',
    models: [],
    defaultModel: '',
    isLocal: true,
    listModels: true,
    note: 'Local LM Studio server (no API key required).',
    docs: 'https://lmstudio.ai/docs/developer/openai-compat',
    terms: '',
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp / vLLM',
    group: 'local',
    region: 'local',
    baseUrl: 'http://127.0.0.1:8080/v1',
    altBaseUrls: [{ label: 'vLLM default (8000)', baseUrl: 'http://127.0.0.1:8000/v1' }],
    envKey: '',
    keyEnv: '',
    models: [],
    defaultModel: '',
    isLocal: true,
    listModels: true,
    note: 'Local llama-server or vLLM OpenAI-compatible server (no API key required).',
    docs: 'https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md',
    terms: '',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    group: 'local',
    region: 'local',
    baseUrl: '',
    altBaseUrls: [],
    envKey: '',
    keyEnv: '',
    models: [],
    defaultModel: '',
    isLocal: true,
    listModels: true,
    note: 'Any OpenAI-compatible endpoint (hosted gateway, corporate proxy, or local runtime).',
    docs: '',
    terms: '',
  },
];

/** Curated ACP v1 stdio CLI presets (one-click command & args prefill for the generic `acp` provider). */
export const ACP_PRESETS = [
  {
    id: 'grok',
    label: 'Grok CLI',
    vendor: 'xAI',
    provider: 'acp',
    command: 'grok',
    args: ['agent', 'stdio'],
    fullCommand: ['grok', 'agent', 'stdio'],
    commandLine: 'grok agent stdio',
    envKey: 'XAI_API_KEY',
    modelsArgs: ['models'],
    install: 'npm i -g @xai-official/grok',
    note: 'xAI Grok Build ACP v1 stdio agent.',
  },
  {
    id: 'vibe',
    label: 'Mistral Vibe',
    vendor: 'Mistral AI',
    provider: 'acp',
    command: 'vibe-acp',
    args: [],
    fullCommand: ['vibe-acp'],
    commandLine: 'vibe-acp',
    envKey: 'MISTRAL_API_KEY',
    install: 'uv tool install mistral-vibe',
    note: 'Mistral Vibe dedicated ACP v1 stdio server.',
  },
  {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    vendor: 'Google',
    provider: 'acp',
    command: 'gemini',
    args: ['--acp'],
    fullCommand: ['gemini', '--acp'],
    commandLine: 'gemini --acp',
    envKey: 'GEMINI_API_KEY',
    install: 'npm i -g @google/gemini-cli',
    note: 'Google Gemini CLI speaking ACP v1 over stdio.',
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    vendor: 'OpenCode',
    provider: 'acp',
    command: 'opencode',
    args: ['acp'],
    fullCommand: ['opencode', 'acp'],
    commandLine: 'opencode acp',
    envKey: '',
    modelsArgs: ['models'],
    install: 'npm i -g opencode-ai',
    note: 'OpenCode multi-model coding agent over ACP v1 stdio.',
  },
  {
    id: 'kiro',
    label: 'AWS Kiro',
    vendor: 'AWS',
    provider: 'acp',
    command: 'kiro-cli',
    args: ['acp'],
    fullCommand: ['kiro-cli', 'acp'],
    commandLine: 'kiro-cli acp',
    envKey: '',
    install: 'curl -fsSL https://cli.kiro.dev/install | bash',
    note: 'AWS Kiro CLI (successor to Amazon Q CLI) over ACP v1 stdio.',
  },
  {
    id: 'goose',
    label: 'Block Goose',
    vendor: 'Block',
    provider: 'acp',
    command: 'goose',
    args: ['acp'],
    fullCommand: ['goose', 'acp'],
    commandLine: 'goose acp',
    envKey: '',
    install: 'curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | bash',
    note: 'Block Goose extensible coding agent over ACP v1 stdio.',
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot CLI',
    vendor: 'GitHub',
    provider: 'acp',
    command: 'copilot',
    args: ['--acp', '--stdio'],
    fullCommand: ['copilot', '--acp', '--stdio'],
    commandLine: 'copilot --acp --stdio',
    envKey: '',
    install: 'npm i -g @github/copilot',
    note: 'GitHub Copilot CLI speaking ACP v1 over stdio.',
  },
  {
    id: 'auggie',
    label: 'Augment',
    vendor: 'Augment Code',
    provider: 'acp',
    command: 'auggie',
    args: ['--acp'],
    fullCommand: ['auggie', '--acp'],
    commandLine: 'auggie --acp',
    envKey: '',
    install: 'npm i -g @augmentcode/auggie',
    note: 'Augment Code CLI (`auggie --acp`) over ACP v1 stdio.',
  },
  {
    id: 'cline',
    label: 'Cline',
    vendor: 'Cline',
    provider: 'acp',
    command: 'cline',
    args: ['--acp'],
    fullCommand: ['cline', '--acp'],
    commandLine: 'cline --acp',
    envKey: '',
    install: 'npm i -g cline',
    note: 'Cline CLI speaking ACP v1 over stdio.',
  },
  {
    id: 'droid',
    label: 'Factory Droid',
    vendor: 'Factory',
    provider: 'acp',
    command: 'droid',
    args: ['exec', '--output-format', 'acp'],
    fullCommand: ['droid', 'exec', '--output-format', 'acp'],
    commandLine: 'droid exec --output-format acp',
    envKey: '',
    install: 'curl -fsSL https://app.factory.ai/cli | sh',
    note: 'Factory Droid CLI speaking ACP v1 over stdio.',
  },
];

/** Curated native headless per-turn CLI presets (Chinese coding CLI ecosystem). */
export const CLI_PRESETS = [
  {
    id: 'qwen',
    label: 'Qwen Code',
    vendor: 'Alibaba',
    provider: 'qwen',
    region: 'china',
    command: 'qwen',
    args: ['-p', '<prompt>', '-o', 'stream-json'],
    fullCommand: ['qwen'],
    commandLine: 'qwen',
    outputFormat: 'stream-json',
    envKey: 'DASHSCOPE_API_KEY',
    install: 'npm i -g @qwen-code/qwen-code',
    note: 'Alibaba Qwen Code CLI (`qwen -p <text> -o stream-json`).',
  },
  {
    id: 'kimi',
    label: 'Kimi Code',
    vendor: 'Moonshot AI',
    provider: 'kimi',
    region: 'china',
    command: 'kimi',
    args: ['-p', '<prompt>', '--output-format', 'stream-json'],
    fullCommand: ['kimi'],
    commandLine: 'kimi',
    outputFormat: 'stream-json',
    envKey: 'MOONSHOT_API_KEY',
    install: 'npm i -g @moonshot-ai/kimi-code',
    note: 'Moonshot Kimi Code CLI (`kimi -p <text> --output-format stream-json`).',
  },
  {
    id: 'codebuddy',
    label: 'CodeBuddy',
    vendor: 'Tencent',
    provider: 'codebuddy',
    region: 'china',
    command: 'codebuddy',
    args: ['-p', '<prompt>', '--output-format', 'stream-json'],
    fullCommand: ['codebuddy'],
    commandLine: 'codebuddy',
    outputFormat: 'stream-json',
    envKey: '',
    install: 'npm i -g @tencent-ai/codebuddy-code',
    note: 'Tencent CodeBuddy CLI (`codebuddy -p <text> --output-format stream-json`).',
  },
  {
    id: 'qoder',
    label: 'Qoder',
    vendor: 'Alibaba',
    provider: 'qoder',
    region: 'china',
    command: 'qodercli',
    args: ['-p', '<prompt>', '--output-format', 'json'],
    fullCommand: ['qodercli'],
    commandLine: 'qodercli',
    outputFormat: 'json',
    envKey: '',
    install: 'npm i -g @qoder-ai/qodercli',
    note: 'Alibaba Qoder CLI (`qodercli -p <text> --output-format json`).',
  },
];

const LEGACY_PRESET_ALIASES = Object.freeze({
  moonshot: 'kimi',
  zhipu: 'glm',
});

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
  {
    re: /^https?:\/\/ark\.[^/]+\.volces\.com\/api\/coding\b/i,
    why: 'Volcano Engine Ark Coding Plan endpoints are restricted to officially supported interactive coding tools; use the standard /api/v3 endpoint with a pay-as-you-go key.',
    source: 'https://www.volcengine.com/docs/82379',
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
  const clean = LEGACY_PRESET_ALIASES[id] || id;
  return MODEL_PRESETS.find((p) => p.id === clean) || null;
}

export function acpPresetById(id) {
  return ACP_PRESETS.find((p) => p.id === id) || null;
}

export function cliPresetById(id) {
  return CLI_PRESETS.find((p) => p.id === id) || null;
}

// ---------------- Local Model Pricing & Context Window Table ----------------
// Rates are USD per 1,000,000 tokens (input / output / cachedInput).
// Used to estimate turn cost for non-Claude providers so maxBudgetUsd / dailyBudgetUsd caps
// and live context-window % meters work accurately across all providers with zero external API calls.

export const MODEL_PRICING = Object.freeze([
  // Anthropic Claude
  { match: /^(?:anthropic\/)?(?:claude-)?(?:opus|fable)/i, input: 15.0, output: 75.0, cachedInput: 1.5, contextWindow: 200_000 },
  { match: /^(?:anthropic\/)?(?:claude-)?sonnet/i, input: 3.0, output: 15.0, cachedInput: 0.3, contextWindow: 200_000 },
  { match: /^(?:anthropic\/)?(?:claude-)?haiku/i, input: 0.8, output: 4.0, cachedInput: 0.08, contextWindow: 200_000 },

  // OpenAI GPT / Codex / o-series
  { match: /^(?:openai\/)?gpt-6/i, input: 2.5, output: 15.0, cachedInput: 0.25, contextWindow: 400_000 },
  { match: /^(?:openai\/)?gpt-5(?:\.\d+)?-(?:mini|nano)/i, input: 0.4, output: 1.6, cachedInput: 0.1, contextWindow: 400_000 },
  { match: /^(?:openai\/)?(?:gpt-5|codex)/i, input: 1.25, output: 10.0, cachedInput: 0.125, contextWindow: 400_000 },
  { match: /^(?:openai\/)?gpt-4\.1-(?:mini|nano)/i, input: 0.4, output: 1.6, cachedInput: 0.1, contextWindow: 1_047_576 },
  { match: /^(?:openai\/)?gpt-4\.1/i, input: 2.0, output: 8.0, cachedInput: 0.5, contextWindow: 1_047_576 },
  { match: /^(?:openai\/)?gpt-4o-mini/i, input: 0.15, output: 0.6, cachedInput: 0.075, contextWindow: 128_000 },
  { match: /^(?:openai\/)?gpt-4o/i, input: 2.5, output: 10.0, cachedInput: 1.25, contextWindow: 128_000 },
  { match: /^(?:openai\/)?o[13]-pro/i, input: 20.0, output: 80.0, cachedInput: 5.0, contextWindow: 200_000 },
  { match: /^(?:openai\/)?o[134]-mini/i, input: 1.1, output: 4.4, cachedInput: 0.275, contextWindow: 200_000 },
  { match: /^(?:openai\/)?o[134]\b/i, input: 2.0, output: 8.0, cachedInput: 0.5, contextWindow: 200_000 },
  { match: /^(?:openai\/)?gpt-oss-120b/i, input: 0.15, output: 0.6, cachedInput: 0.04, contextWindow: 131_072 },
  { match: /^(?:openai\/)?gpt-oss-20b/i, input: 0.075, output: 0.3, cachedInput: 0.02, contextWindow: 131_072 },

  // Google Gemini
  { match: /^(?:google\/)?gemini-4/i, input: 1.25, output: 10.0, cachedInput: 0.31, contextWindow: 1_048_576 },
  { match: /^(?:google\/)?gemini-(?:3(?:\.\d+)?|2\.5)-pro/i, input: 1.25, output: 10.0, cachedInput: 0.31, contextWindow: 1_048_576 },
  { match: /^(?:google\/)?gemini-(?:3(?:\.\d+)?|2\.[05])-flash/i, input: 0.15, output: 0.6, cachedInput: 0.0375, contextWindow: 1_048_576 },
  { match: /^(?:google\/)?gemini/i, input: 0.5, output: 2.0, cachedInput: 0.125, contextWindow: 1_048_576 },

  // xAI Grok
  { match: /^(?:x-?ai\/)?grok-4/i, input: 3.0, output: 15.0, cachedInput: 0.75, contextWindow: 256_000 },
  { match: /^(?:x-?ai\/)?grok-3-mini/i, input: 0.3, output: 0.5, cachedInput: 0.075, contextWindow: 131_072 },
  { match: /^(?:x-?ai\/)?grok/i, input: 3.0, output: 15.0, cachedInput: 0.75, contextWindow: 131_072 },

  // DeepSeek
  { match: /(?:^|\/)deepseek-v4-pro/i, input: 0.55, output: 2.19, cachedInput: 0.14, contextWindow: 1_000_000 },
  { match: /(?:^|\/)deepseek-(?:reasoner|r1)/i, input: 0.55, output: 2.19, cachedInput: 0.14, contextWindow: 128_000 },
  { match: /(?:^|\/)deepseek-(?:v4(?:\.1|p1)?-)?flash/i, input: 0.14, output: 0.55, cachedInput: 0.035, contextWindow: 1_000_000 },
  { match: /(?:^|\/)deepseek/i, input: 0.27, output: 1.1, cachedInput: 0.07, contextWindow: 128_000 },

  // Alibaba Qwen
  { match: /(?:^|\/)qwen(?:4|3\.7)?-max/i, input: 1.6, output: 6.4, cachedInput: 0.4, contextWindow: 262_144 },
  { match: /(?:^|\/)qwen3-coder-flash|qwen-(?:turbo|flash)/i, input: 0.05, output: 0.2, cachedInput: 0.01, contextWindow: 1_000_000 },
  { match: /(?:^|\/)qwen3(?:-coder|\.6)?/i, input: 0.4, output: 1.2, cachedInput: 0.1, contextWindow: 1_000_000 },
  { match: /(?:^|\/)qwen/i, input: 0.4, output: 1.2, cachedInput: 0.1, contextWindow: 262_144 },

  // Moonshot Kimi
  { match: /(?:^|\/)(?:kimi|moonshot)/i, input: 0.6, output: 2.5, cachedInput: 0.15, contextWindow: 262_144 },

  // Zhipu GLM
  { match: /(?:^|\/)glm-[45](?:\.\d+)?-flash/i, input: 0.1, output: 0.4, cachedInput: 0.025, contextWindow: 200_000 },
  { match: /(?:^|\/)glm/i, input: 0.6, output: 2.2, cachedInput: 0.15, contextWindow: 200_000 },

  // MiniMax
  { match: /(?:^|\/)minimax-m\d(?:\.\d+)?-flash/i, input: 0.15, output: 0.6, cachedInput: 0.03, contextWindow: 200_000 },
  { match: /(?:^|\/)minimax/i, input: 0.3, output: 1.2, cachedInput: 0.06, contextWindow: 200_000 },

  // Mistral
  { match: /(?:^|\/)mistral-large/i, input: 2.0, output: 6.0, cachedInput: 0.5, contextWindow: 128_000 },
  { match: /(?:^|\/)mistral-medium/i, input: 0.4, output: 2.0, cachedInput: 0.1, contextWindow: 128_000 },
  { match: /(?:^|\/)(?:mistral-small|codestral|devstral)/i, input: 0.2, output: 0.6, cachedInput: 0.05, contextWindow: 256_000 },
  { match: /(?:^|\/)mistral/i, input: 0.4, output: 1.5, cachedInput: 0.1, contextWindow: 128_000 },

  // Meta Llama, ByteDance Doubao/Seed, StepFun, Cohere
  { match: /(?:^|\/)llama-4-scout/i, input: 0.15, output: 0.6, cachedInput: 0.04, contextWindow: 10_000_000 },
  { match: /(?:^|\/)llama-4-maverick|llama4-maverick/i, input: 0.2, output: 0.8, cachedInput: 0.05, contextWindow: 1_000_000 },
  { match: /(?:^|\/)llama/i, input: 0.2, output: 0.6, cachedInput: 0.05, contextWindow: 128_000 },
  { match: /(?:^|\/)(?:doubao|seed-2|dola-seed)/i, input: 0.3, output: 1.2, cachedInput: 0.08, contextWindow: 256_000 },
  { match: /(?:^|\/)step-/i, input: 0.3, output: 1.2, cachedInput: 0.08, contextWindow: 128_000 },
  { match: /(?:^|\/)command-a/i, input: 2.5, output: 10.0, cachedInput: 0.6, contextWindow: 256_000 },
]);

const PROVIDER_DEFAULT_MODELS = Object.freeze({
  claude: 'claude-sonnet',
  codex: 'gpt-5-codex',
  antigravity: 'gemini-3.8-flash',
  qwen: 'qwen3-coder-plus',
  kimi: 'kimi-k3.1-pro',
  codebuddy: 'deepseek-v4-pro',
  qoder: 'qwen3-coder-plus',
  omp: 'gpt-5',
  acp: 'gpt-5',
});

const LOCAL_PRESET_IDS = new Set(['ollama', 'lmstudio', 'llamacpp']);
const LOCAL_URL_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:\/|$)/i;

function isLocalModelOpts({ preset = '', baseUrl = '', isLocal = false } = {}) {
  if (isLocal) return true;
  const p = String(preset || '').toLowerCase();
  if (p && LOCAL_PRESET_IDS.has(p)) return true;
  // An explicit non-local cloud preset (e.g. 'deepseek', 'openai') routed via a local proxy stays priced.
  if (p && p !== 'custom') return false;
  if (baseUrl && LOCAL_URL_RE.test(String(baseUrl).trim())) return true;
  return false;
}

/**
 * Look up per-1M-token USD pricing and context window for `model`.
 * Local runtimes (Ollama / LM Studio / llama.cpp / localhost) always price at $0 while keeping
 * accurate context-window estimates (default 128k).
 */
export function getModelPricing(model, opts = {}) {
  const raw = String(model || '').trim();
  const has1mSuffix = /\[1m\]$/i.test(raw) || opts.context === '1m';
  const clean = raw.replace(/\[1m\]$/i, '').trim();
  const lookup = clean || PROVIDER_DEFAULT_MODELS[String(opts.provider || '').toLowerCase()] || '';
  const local = isLocalModelOpts(opts);

  let found = null;
  if (lookup) {
    found = MODEL_PRICING.find((entry) => entry.match.test(lookup)) || null;
    if (!found && lookup.includes('/')) {
      const tail = lookup.split('/').pop();
      found = MODEL_PRICING.find((entry) => entry.match.test(tail)) || null;
    }
  }

  const baseCtx = found?.contextWindow || (local ? 32_768 : 128_000);
  const contextWindow = has1mSuffix ? Math.max(baseCtx, 1_000_000) : baseCtx;
  if (local) {
    return { input: 0, output: 0, cachedInput: 0, contextWindow, isLocal: true, matched: Boolean(found) };
  }
  if (found) {
    return {
      input: found.input,
      output: found.output,
      cachedInput: found.cachedInput,
      contextWindow,
      isLocal: false,
      matched: true,
    };
  }
  return { input: 1.0, output: 4.0, cachedInput: 0.25, contextWindow, isLocal: false, matched: false };
}

/** Return the estimated context window size (in tokens) for `model`. */
export function getContextWindow(model, opts = {}) {
  return getModelPricing(model, opts).contextWindow;
}

/**
 * Estimate turn cost in USD from normalized or provider-native usage objects
 * (OpenAI, Anthropic/Claude, Codex app-server, ACP, OpenRouter, etc.).
 */
export function estimateTurnCost(model, usage, opts = {}) {
  if (!usage || typeof usage !== 'object') return 0;
  const reported = Number(usage.total_cost_usd ?? usage.cost_usd ?? usage.costUsd ?? 0);
  if (Number.isFinite(reported) && reported > 0) return Number(reported.toFixed(6));

  const pricing = getModelPricing(model, opts);
  if (pricing.isLocal) return 0;

  let uncachedIn = 0;
  let cachedIn = 0;
  let cacheWriteIn = 0;

  // Anthropic/Claude separates cache_read_input_tokens & cache_creation_input_tokens from input_tokens.
  if (usage.cache_read_input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined) {
    uncachedIn = Math.max(0, Number(usage.input_tokens ?? usage.inputTokens ?? 0) || 0);
    cachedIn = Math.max(0, Number(usage.cache_read_input_tokens ?? 0) || 0);
    cacheWriteIn = Math.max(0, Number(usage.cache_creation_input_tokens ?? 0) || 0);
  } else {
    // OpenAI / Codex / Gemini-compat: prompt_tokens / inputTokens includes cached tokens.
    const totalIn = Math.max(
      0,
      Number(usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens ?? usage.promptTokens ?? 0) || 0,
    );
    cachedIn = Math.max(
      0,
      Number(
        usage.prompt_tokens_details?.cached_tokens ??
          usage.cachedInputTokens ??
          usage.cached_tokens ??
          usage.cachedTokens ??
          0,
      ) || 0,
    );
    uncachedIn = Math.max(0, totalIn - cachedIn);
  }

  let outTokens = Math.max(
    0,
    Number(usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens ?? usage.completionTokens ?? 0) || 0,
  );
  const reasoningTokens = Math.max(0, Number(usage.reasoningOutputTokens ?? usage.reasoning_tokens ?? 0) || 0);
  const totalTokens = Number(usage.total_tokens ?? usage.totalTokens ?? 0) || 0;
  // Add separate reasoning tokens only if not already counted inside outputTokens/totalTokens.
  if (reasoningTokens > 0) {
    const sumIn = uncachedIn + cachedIn + cacheWriteIn;
    if (!totalTokens || sumIn + outTokens < totalTokens) {
      outTokens += reasoningTokens;
    }
  }

  if (uncachedIn === 0 && cachedIn === 0 && cacheWriteIn === 0 && outTokens === 0) return 0;

  const usd =
    (uncachedIn * pricing.input +
      cachedIn * pricing.cachedInput +
      cacheWriteIn * (pricing.input * 1.25) +
      outTokens * pricing.output) /
    1_000_000;
  return Number.isFinite(usd) && usd > 0 ? Number(usd.toFixed(6)) : 0;
}
