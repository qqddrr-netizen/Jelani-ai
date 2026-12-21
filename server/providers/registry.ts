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
  images?: { model: string };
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
