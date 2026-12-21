/**
 * سجل المزودين. كل مزود يُعرَّف هنا مرة واحدة.
 *
 * ملاحظات صدق مهمة:
 * - عناوين الـ API ومعرفات النماذج الاحتياطية مكتوبة من المعرفة العامة ولم تُختبر حيًا بمفاتيح حقيقية.
 *   زر «اختبار» في الواجهة هو الذي يثبت أن المزود يعمل فعلًا.
 * - حقل `tier` وصف تقريبي للخطة المجانية وقت الكتابة، وقد يتغير. القرار الحاسم هو ما تحدده أنت لكل مفتاح (billing).
 * - عنوان القاعدة (baseUrl) قابل للتعديل من متغير البيئة <ID>_BASE_URL دون تعديل الكود.
 */

export type Protocol = "openai" | "anthropic";
export type Tier = "free" | "freemium" | "paid";
export type TaskKind = "general" | "code" | "long" | "fast" | "vision" | "reasoning";

export interface ProviderDef {
  id: string;
  name: string;
  protocol: Protocol;
  baseUrl: string;
  /** المسار بعد baseUrl (الافتراضي /chat/completions) */
  chatPath?: string;
  /** null = لا يوجد endpoint للنماذج؛ نستخدم القائمة الاحتياطية */
  modelsPath?: string | null;
  tier: Tier;
  /** ملاحظة قصيرة عن الباقة المجانية */
  freeNote: string;
  keyUrl: string;
  /** نموذج احتياطي إذا تعذر جلب القائمة */
  fallbackModel: string;
  /** أنماط تفضيل لاختيار نموذج اقتصادي/سريع من القائمة الحية */
  prefer: RegExp[];
  /** نماذج لا تُختار تلقائيًا (embeddings، tts، moderation…) */
  exclude?: RegExp;
  strengths: TaskKind[];
  vision?: boolean;
  /** دعم توليد الصور عبر /images/generations */
  images?: { model: string; kind?: "openai" | "hf" };
  /** لا يُدرج ضمن الجدولة التلقائية إلا إذا ضُبط baseUrl */
  needsBaseUrl?: boolean;
  /** صفحة المزود التي تعرض حدّك الحقيقي */
  limitsUrl?: string;
  /** متى تتجدد الحصة (من التوثيق الرسمي) */
  resetNote?: string;
  /** حد طلبات يومي موثّق رسميًا كقيمة افتراضية قابلة للتعديل */
  defaultDailyRequests?: number;
}

const NON_CHAT = /embed|whisper|tts|speech|audio|moderation|rerank|guard|image|dall|vision-preview|transcri|realtime|search-preview|clip/i;

export const PROVIDERS: ProviderDef[] = [
  {
    id: "openai", name: "OpenAI (ChatGPT)", protocol: "openai", baseUrl: "https://api.openai.com/v1", tier: "paid",
    freeNote: "لا توجد باقة API مجانية. ChatGPT المجاني متاح داخل تطبيقهم فقط ولا يمكن ربطه من الخارج.",
    keyUrl: "https://platform.openai.com/api-keys", fallbackModel: "gpt-4o-mini",
    prefer: [/gpt-5.*mini/, /gpt-4\.1-mini/, /gpt-4o-mini/, /mini/], exclude: NON_CHAT,
    strengths: ["general", "code", "vision", "reasoning"], vision: true, images: { model: "gpt-image-1" },
  },
  {
    id: "anthropic", name: "Anthropic (Claude)", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1", tier: "paid",
    freeNote: "لا توجد باقة API مجانية. Claude المجاني متاح داخل تطبيقهم فقط.",
    keyUrl: "https://console.anthropic.com/settings/keys", fallbackModel: "claude-haiku-4-5",
    prefer: [/haiku/, /sonnet/], strengths: ["general", "code", "long", "vision", "reasoning"], vision: true,
  },
  {
    id: "gemini", name: "Google Gemini", protocol: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", tier: "free",
    freeNote: "باقة مجانية عبر Google AI Studio بحدود يومية ودقيقية. انتبه: تفعيل الفوترة على المشروع يحوّلها إلى مدفوعة.",
    keyUrl: "https://aistudio.google.com/apikey", fallbackModel: "gemini-2.0-flash",
    prefer: [/flash(?!.*(lite|image|live|tts|thinking))/, /flash/], exclude: NON_CHAT,
    strengths: ["general", "long", "vision", "fast"], vision: true,
    limitsUrl: "https://aistudio.google.com/rate-limit", resetNote: "تتجدد حصة الطلبات اليومية عند منتصف الليل بتوقيت المحيط الهادئ (حسب توثيق Google)، والحدود لكل مشروع لا لكل مفتاح.",
    images: { model: "imagen-3.0-generate-002" },
  },
  {
    id: "groq", name: "Groq", protocol: "openai", baseUrl: "https://api.groq.com/openai/v1", tier: "free",
    freeNote: "باقة مجانية سخية بسرعة عالية جدًا وحدود طلبات يومية.",
    keyUrl: "https://console.groq.com/keys", fallbackModel: "llama-3.3-70b-versatile",
    prefer: [/llama-3\.3-70b/, /70b/, /llama/], exclude: NON_CHAT, strengths: ["fast", "general", "code"],
    limitsUrl: "https://console.groq.com/settings/limits", resetNote: "الحدود لكل نموذج، وتظهر أرقامك الفعلية في صفحة الحدود بحسابك.",
  },
  {
    id: "mistral", name: "Mistral AI", protocol: "openai", baseUrl: "https://api.mistral.ai/v1", tier: "free",
    freeNote: "باقة Experiment مجانية بحدود منخفضة (تتطلب تحقق رقم الهاتف).",
    keyUrl: "https://console.mistral.ai/api-keys", fallbackModel: "mistral-small-latest",
    prefer: [/mistral-small-latest/, /small/, /mistral-medium/], exclude: NON_CHAT, strengths: ["general", "code", "vision"], vision: true,
    limitsUrl: "https://docs.mistral.ai/deployment/ai-studio/tier", resetNote: "توثيقهم: طلب واحد في الثانية، و500 ألف توكن في الدقيقة، ومليار توكن شهريًا للباقة المجانية.",
  },
  {
    id: "openrouter", name: "OpenRouter", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1", tier: "freemium",
    freeNote: "نماذج بنهاية :free مجانية بحدود. يفرض النظام اختيار :free فقط ما لم تسمح بالمدفوع.",
    keyUrl: "https://openrouter.ai/keys", fallbackModel: "openrouter/auto",
    prefer: [/:free$/], exclude: NON_CHAT, strengths: ["general", "code", "vision", "reasoning"], vision: true,
    limitsUrl: "https://openrouter.ai/docs/api/reference/limits", resetNote: "نماذج :free: 20 طلبًا في الدقيقة، و50 طلبًا يوميًا قبل شراء رصيد (1000 بعد شراء 10 رصيد). يتجدد اليومي مع بداية اليوم UTC.", defaultDailyRequests: 50,
  },
  {
    id: "cerebras", name: "Cerebras", protocol: "openai", baseUrl: "https://api.cerebras.ai/v1", tier: "free",
    freeNote: "باقة مجانية بسرعة استدلال عالية وحدود يومية.",
    keyUrl: "https://cloud.cerebras.ai", fallbackModel: "llama-3.3-70b",
    prefer: [/llama.*70b/, /llama/, /gpt-oss/], exclude: NON_CHAT, strengths: ["fast", "general"],
    limitsUrl: "https://inference-docs.cerebras.ai/support/rate-limits", resetNote: "تتجدد الحصة تدريجيًا (token bucket) لا في ساعة ثابتة، والحدود لكل نموذج.",
  },
  {
    id: "sambanova", name: "SambaNova", protocol: "openai", baseUrl: "https://api.sambanova.ai/v1", tier: "free",
    freeNote: "باقة مجانية بحدود طلبات للنماذج المفتوحة الكبيرة.",
    keyUrl: "https://cloud.sambanova.ai/apis", fallbackModel: "Meta-Llama-3.3-70B-Instruct",
    prefer: [/llama.*70b/i, /llama/i, /deepseek/i], exclude: NON_CHAT, strengths: ["general", "reasoning"],
  },
  {
    id: "nvidia", name: "NVIDIA NIM", protocol: "openai", baseUrl: "https://integrate.api.nvidia.com/v1", tier: "free",
    freeNote: "رصيد تجريبي مجاني عند التسجيل في build.nvidia.com.",
    keyUrl: "https://build.nvidia.com/settings/api-keys", fallbackModel: "meta/llama-3.3-70b-instruct",
    prefer: [/llama-3\.3-70b/, /llama.*instruct/, /nemotron/], exclude: NON_CHAT, strengths: ["general", "code"],
  },
  {
    id: "huggingface", name: "Hugging Face", protocol: "openai", baseUrl: "https://router.huggingface.co/v1", tier: "freemium",
    freeNote: "رصيد شهري مجاني محدود عبر Inference Providers.",
    keyUrl: "https://huggingface.co/settings/tokens", fallbackModel: "meta-llama/Llama-3.3-70B-Instruct",
    prefer: [/llama.*instruct/i, /qwen.*instruct/i], exclude: NON_CHAT, strengths: ["general"],
    images: { model: "black-forest-labs/FLUX.1-schnell", kind: "hf" },
  },
  {
    id: "github", name: "GitHub Models", protocol: "openai", baseUrl: "https://models.github.ai/inference", modelsPath: null, tier: "free",
    freeNote: "وصول مجاني للتجربة بحدود صارمة باستخدام GitHub token.",
    keyUrl: "https://github.com/settings/tokens", fallbackModel: "openai/gpt-4o-mini",
    prefer: [], strengths: ["general", "code"],
  },
  {
    id: "cohere", name: "Cohere", protocol: "openai", baseUrl: "https://api.cohere.ai/compatibility/v1", tier: "freemium",
    freeNote: "مفتاح Trial مجاني بحدود طلبات ولغير الاستخدام التجاري.",
    keyUrl: "https://dashboard.cohere.com/api-keys", fallbackModel: "command-r-plus",
    prefer: [/command-r/, /command/], exclude: NON_CHAT, strengths: ["general", "long"],
  },
  {
    id: "zhipu", name: "Zhipu GLM (Z.ai)", protocol: "openai", baseUrl: "https://open.bigmodel.cn/api/paas/v4", tier: "freemium",
    freeNote: "بعض نماذج Flash مجانية.", keyUrl: "https://open.bigmodel.cn/usercenter/apikeys", fallbackModel: "glm-4-flash",
    modelsPath: null, prefer: [], strengths: ["general", "fast"],
  },
  {
    id: "siliconflow", name: "SiliconFlow", protocol: "openai", baseUrl: "https://api.siliconflow.com/v1", tier: "freemium",
    freeNote: "بعض النماذج الصغيرة مجانية.", keyUrl: "https://cloud.siliconflow.com/account/ak", fallbackModel: "Qwen/Qwen2.5-7B-Instruct",
    prefer: [/qwen.*7b/i, /instruct/i], exclude: NON_CHAT, strengths: ["general"],
    images: { model: "Kwai-Kolors/Kolors" },
  },
  {
    id: "qwen", name: "Alibaba Qwen (DashScope)", protocol: "openai", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", tier: "freemium",
    freeNote: "حصة مجانية للمستخدمين الجدد لفترة محدودة.", keyUrl: "https://bailian.console.alibabacloud.com", fallbackModel: "qwen-plus",
    prefer: [/qwen-plus/, /qwen-turbo/, /qwen/], exclude: NON_CHAT, strengths: ["general", "long", "code"],
  },
  {
    id: "deepseek", name: "DeepSeek", protocol: "openai", baseUrl: "https://api.deepseek.com", tier: "paid",
    freeNote: "مدفوع منخفض التكلفة جدًا؛ لا توجد باقة مجانية دائمة.", keyUrl: "https://platform.deepseek.com/api_keys", fallbackModel: "deepseek-chat",
    prefer: [/deepseek-chat/, /chat/], strengths: ["code", "reasoning", "general"],
  },
  {
    id: "xai", name: "xAI (Grok)", protocol: "openai", baseUrl: "https://api.x.ai/v1", tier: "paid",
    freeNote: "مدفوع؛ قد تتوفر أرصدة ترويجية.", keyUrl: "https://console.x.ai", fallbackModel: "grok-3-mini",
    prefer: [/mini/, /grok/], exclude: NON_CHAT, strengths: ["general", "reasoning", "vision"], vision: true,
    images: { model: "grok-2-image" },
  },
  {
    id: "perplexity", name: "Perplexity", protocol: "openai", baseUrl: "https://api.perplexity.ai", modelsPath: null, tier: "paid",
    freeNote: "مدفوع؛ نماذج Sonar مع بحث ويب مدمج ومصادر.", keyUrl: "https://www.perplexity.ai/settings/api", fallbackModel: "sonar",
    prefer: [], strengths: ["general"],
  },
  {
    id: "together", name: "Together AI", protocol: "openai", baseUrl: "https://api.together.xyz/v1", tier: "paid",
    freeNote: "مدفوع بأرصدة ترحيبية؛ توفر نماذج مفتوحة وتوليد صور.", keyUrl: "https://api.together.ai/settings/api-keys",
    fallbackModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo", prefer: [/llama.*70b.*turbo/i, /instruct/i], exclude: NON_CHAT,
    strengths: ["general", "code"], images: { model: "black-forest-labs/FLUX.1-schnell" },
  },
  {
    id: "fireworks", name: "Fireworks AI", protocol: "openai", baseUrl: "https://api.fireworks.ai/inference/v1", tier: "paid",
    freeNote: "مدفوع بأرصدة ترحيبية.", keyUrl: "https://fireworks.ai/account/api-keys", fallbackModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    prefer: [/llama.*70b/i, /instruct/i], exclude: NON_CHAT, strengths: ["general", "code"],
  },
  {
    id: "deepinfra", name: "DeepInfra", protocol: "openai", baseUrl: "https://api.deepinfra.com/v1/openai", tier: "paid",
    freeNote: "مدفوع بالاستخدام وبأسعار منخفضة.", keyUrl: "https://deepinfra.com/dash/api_keys", fallbackModel: "meta-llama/Llama-3.3-70B-Instruct",
    prefer: [/llama.*70b/i, /instruct/i], exclude: NON_CHAT, strengths: ["general", "code"],
    images: { model: "black-forest-labs/FLUX-1-schnell" },
  },
  {
    id: "hyperbolic", name: "Hyperbolic", protocol: "openai", baseUrl: "https://api.hyperbolic.xyz/v1", tier: "paid",
    freeNote: "مدفوع بأرصدة ترحيبية.", keyUrl: "https://app.hyperbolic.xyz/settings", fallbackModel: "meta-llama/Llama-3.3-70B-Instruct",
    prefer: [/llama.*70b/i, /instruct/i], exclude: NON_CHAT, strengths: ["general", "reasoning"],
  },
  {
    id: "nebius", name: "Nebius AI Studio", protocol: "openai", baseUrl: "https://api.studio.nebius.com/v1", tier: "paid",
    freeNote: "مدفوع بأرصدة ترحيبية.", keyUrl: "https://studio.nebius.com/settings/api-keys", fallbackModel: "meta-llama/Llama-3.3-70B-Instruct",
    prefer: [/llama.*70b/i, /instruct/i], exclude: NON_CHAT, strengths: ["general"],
    images: { model: "black-forest-labs/flux-schnell" },
  },
  {
    id: "moonshot", name: "Moonshot (Kimi)", protocol: "openai", baseUrl: "https://api.moonshot.ai/v1", tier: "paid",
    freeNote: "مدفوع؛ قوي في السياق الطويل.", keyUrl: "https://platform.moonshot.ai/console/api-keys", fallbackModel: "kimi-k2-0905-preview",
    prefer: [/kimi/, /moonshot/], exclude: NON_CHAT, strengths: ["long", "code", "general"],
  },
  {
    id: "ai21", name: "AI21 Labs (Jamba)", protocol: "openai", baseUrl: "https://api.ai21.com/studio/v1", modelsPath: null, tier: "freemium",
    freeNote: "رصيد تجريبي عند التسجيل.", keyUrl: "https://studio.ai21.com/account/api-key", fallbackModel: "jamba-mini",
    prefer: [], strengths: ["long", "general"],
  },
  {
    id: "novita", name: "Novita AI", protocol: "openai", baseUrl: "https://api.novita.ai/v3/openai", tier: "paid",
    freeNote: "مدفوع بأرصدة ترحيبية.", keyUrl: "https://novita.ai/settings/key-management", fallbackModel: "meta-llama/llama-3.3-70b-instruct",
    prefer: [/llama.*70b/i, /instruct/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "codestral", name: "Mistral Codestral", protocol: "openai", baseUrl: "https://codestral.mistral.ai/v1", tier: "free",
    freeNote: "نقطة وصول مخصصة للكود من Mistral؛ مفتاحها منفصل ولها باقة مجانية بحدود (تحقق من صفحتهم).", keyUrl: "https://console.mistral.ai/codestral", fallbackModel: "codestral-latest",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["code"],
  },
  {
    id: "chutes", name: "Chutes", protocol: "openai", baseUrl: "https://llm.chutes.ai/v1", tier: "freemium",
    freeNote: "منصة نماذج مفتوحة بأسعار منخفضة؛ تحقق من الباقة الحالية.", keyUrl: "https://chutes.ai", fallbackModel: "deepseek-ai/DeepSeek-V3",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general", "code"],
  },
  {
    id: "llm7", name: "LLM7", protocol: "openai", baseUrl: "https://api.llm7.io/v1", tier: "free",
    freeNote: "خدمة مجانية بحدود لنماذج متعددة؛ تحقق من صفحتهم.", keyUrl: "https://token.llm7.io", fallbackModel: "gpt-4o-mini",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "poe", name: "Poe API", protocol: "openai", baseUrl: "https://api.poe.com/v1", tier: "freemium",
    freeNote: "واجهة Poe لنماذج كثيرة؛ تعتمد على نقاط حسابك.", keyUrl: "https://poe.com/api_key", fallbackModel: "GPT-4o-Mini",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "vercel", name: "Vercel AI Gateway", protocol: "openai", baseUrl: "https://ai-gateway.vercel.sh/v1", tier: "freemium",
    freeNote: "بوابة موحدة لنماذج كثيرة؛ قد تتوفر أرصدة مجانية شهرية (تحقق).", keyUrl: "https://vercel.com/ai-gateway", fallbackModel: "openai/gpt-4o-mini",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general", "code"],
  },
  {
    id: "kluster", name: "kluster.ai", protocol: "openai", baseUrl: "https://api.kluster.ai/v1", tier: "paid",
    freeNote: "مدفوع بالاستخدام (نماذج مفتوحة).", keyUrl: "https://platform.kluster.ai", fallbackModel: "klusterai/Meta-Llama-3.3-70B-Instruct-Turbo",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "lambda", name: "Lambda Inference", protocol: "openai", baseUrl: "https://api.lambda.ai/v1", tier: "paid",
    freeNote: "مدفوع بالاستخدام (نماذج مفتوحة).", keyUrl: "https://cloud.lambda.ai/api-keys", fallbackModel: "llama3.3-70b-instruct-fp8",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general", "code"],
  },
  {
    id: "scaleway", name: "Scaleway Generative APIs", protocol: "openai", baseUrl: "https://api.scaleway.ai/v1", tier: "freemium",
    freeNote: "رصيد مجاني عند التسجيل (تحقق من الحالي).", keyUrl: "https://console.scaleway.com/iam/api-keys", fallbackModel: "llama-3.3-70b-instruct",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "ovh", name: "OVHcloud AI Endpoints", protocol: "openai", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", tier: "freemium",
    freeNote: "يتوفر وصول تجريبي بحدود؛ تحقق من صفحتهم.", keyUrl: "https://endpoints.ai.cloud.ovh.net", fallbackModel: "Meta-Llama-3_3-70B-Instruct",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "upstage", name: "Upstage (Solar)", protocol: "openai", baseUrl: "https://api.upstage.ai/v1", tier: "freemium",
    freeNote: "نماذج Solar؛ قد يتوفر رصيد تجريبي.", keyUrl: "https://console.upstage.ai/api-keys", fallbackModel: "solar-pro",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "minimax", name: "MiniMax", protocol: "openai", baseUrl: "https://api.minimax.io/v1", tier: "paid",
    freeNote: "مدفوع بالاستخدام.", keyUrl: "https://www.minimax.io/platform", fallbackModel: "MiniMax-Text-01",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general", "long"],
  },
  {
    id: "stepfun", name: "StepFun", protocol: "openai", baseUrl: "https://api.stepfun.com/v1", tier: "paid",
    freeNote: "مدفوع بالاستخدام.", keyUrl: "https://platform.stepfun.com", fallbackModel: "step-2-mini",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "baichuan", name: "Baichuan", protocol: "openai", baseUrl: "https://api.baichuan-ai.com/v1", tier: "paid",
    freeNote: "مدفوع بالاستخدام.", keyUrl: "https://platform.baichuan-ai.com", fallbackModel: "Baichuan4-Turbo",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "yi", name: "01.AI (Yi)", protocol: "openai", baseUrl: "https://api.lingyiwanwu.com/v1", tier: "paid",
    freeNote: "مدفوع بالاستخدام.", keyUrl: "https://platform.lingyiwanwu.com", fallbackModel: "yi-lightning",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "volcengine", name: "Volcengine Ark (Doubao)", protocol: "openai", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", tier: "paid",
    freeNote: "مدفوع؛ يتطلب أحيانًا معرّف نقطة نهاية كاسم للنموذج.", keyUrl: "https://console.volcengine.com/ark", fallbackModel: "doubao-1-5-pro-32k",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "hunyuan", name: "Tencent Hunyuan", protocol: "openai", baseUrl: "https://api.hunyuan.cloud.tencent.com/v1", tier: "freemium",
    freeNote: "قد تتوفر حصة مجانية لبعض النماذج؛ تحقق.", keyUrl: "https://console.cloud.tencent.com/hunyuan/api-key", fallbackModel: "hunyuan-turbo",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "qianfan", name: "Baidu Qianfan (ERNIE)", protocol: "openai", baseUrl: "https://qianfan.baidubce.com/v2", tier: "freemium",
    freeNote: "بعض نماذج ERNIE مجانية؛ تحقق.", keyUrl: "https://console.bce.baidu.com/qianfan/ais/console/apiKey", fallbackModel: "ernie-speed-128k",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "reka", name: "Reka", protocol: "openai", baseUrl: "https://api.reka.ai/v1", tier: "freemium",
    freeNote: "رصيد تجريبي؛ تحقق.", keyUrl: "https://platform.reka.ai", fallbackModel: "reka-flash",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general", "vision"], vision: true,
  },
  {
    id: "inception", name: "Inception Labs (Mercury)", protocol: "openai", baseUrl: "https://api.inceptionlabs.ai/v1", tier: "freemium",
    freeNote: "نماذج انتشار نصي سريعة جدًا؛ قد يتوفر رصيد تجريبي.", keyUrl: "https://platform.inceptionlabs.ai", fallbackModel: "mercury-coder-small",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["fast", "code"],
  },
  {
    id: "friendli", name: "FriendliAI", protocol: "openai", baseUrl: "https://api.friendli.ai/serverless/v1", tier: "freemium",
    freeNote: "رصيد تجريبي؛ تحقق.", keyUrl: "https://friendli.ai/suite", fallbackModel: "meta-llama-3.3-70b-instruct",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "venice", name: "Venice AI", protocol: "openai", baseUrl: "https://api.venice.ai/api/v1", tier: "freemium",
    freeNote: "واجهة تركز على الخصوصية؛ تحقق من الباقة.", keyUrl: "https://venice.ai/settings/api", fallbackModel: "llama-3.3-70b",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "featherless", name: "Featherless", protocol: "openai", baseUrl: "https://api.featherless.ai/v1", tier: "paid",
    freeNote: "اشتراك شهري لنماذج مفتوحة كثيرة.", keyUrl: "https://featherless.ai/account/api-keys", fallbackModel: "meta-llama/Meta-Llama-3.1-8B-Instruct",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "parasail", name: "Parasail", protocol: "openai", baseUrl: "https://api.parasail.io/v1", tier: "paid",
    freeNote: "مدفوع بالاستخدام.", keyUrl: "https://www.saas.parasail.io/keys", fallbackModel: "parasail-llama-33-70b-fp8",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general"],
  },
  {
    id: "writer", name: "Writer (Palmyra)", protocol: "openai", baseUrl: "https://api.writer.com/v1", tier: "paid",
    freeNote: "مدفوع؛ نماذج Palmyra للأعمال.", keyUrl: "https://app.writer.com", fallbackModel: "palmyra-x5",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general", "long"],
  },
  {
    id: "zai", name: "Z.ai (دولي)", protocol: "openai", baseUrl: "https://api.z.ai/api/paas/v4", tier: "freemium",
    freeNote: "نقطة Z.ai الدولية لنماذج GLM؛ بعض النماذج مجانية.", keyUrl: "https://z.ai/manage-apikey/apikey-list", fallbackModel: "glm-4.5-flash",
    prefer: [/instruct|chat/i], exclude: NON_CHAT, strengths: ["general", "fast"],
  },
  {
    id: "custom", name: "مخصص (OpenAI-compatible)", protocol: "openai", baseUrl: "", tier: "paid", needsBaseUrl: true,
    freeNote: "أي خادم متوافق مع OpenAI: LM Studio أو Ollama أو vLLM عبر نفق عام. اضبط العنوان ثم المفتاح.",
    keyUrl: "https://platform.openai.com/docs/api-reference", fallbackModel: "",
    prefer: [], exclude: NON_CHAT, strengths: ["general"],
  },
];

const BY_ID = new Map(PROVIDERS.map((provider) => [provider.id, provider]));

export function getProviderDef(id: string): ProviderDef | undefined {
  return BY_ID.get(id);
}

/** يقرأ <ID>_API_KEY و <ID>_BASE_URL من البيئة. */
export function envKeyFor(id: string): string {
  return (process.env[`${id.toUpperCase()}_API_KEY`] ?? "").trim();
}

export function envBaseUrlFor(id: string): string {
  return (process.env[`${id.toUpperCase()}_BASE_URL`] ?? "").trim();
}

export function baseUrlFor(def: ProviderDef, saved?: string | null): string {
  const url = (saved || envBaseUrlFor(def.id) || def.baseUrl).trim().replace(/\/+$/, "");
  return url;
}
