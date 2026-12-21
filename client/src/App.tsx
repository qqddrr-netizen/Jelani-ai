import { useCallback, useEffect, useState } from "react";
import { ApiError, api, type Attempt, type Conversation, type Memory, type Message, type ProviderView, type Settings } from "./api";
import { ChatPanel, type NoticeInfo, type Selection } from "./components/ChatPanel";
import { ExcelPanel } from "./components/ExcelPanel";
import { LoginView } from "./components/LoginView";
import { MemoryPanel } from "./components/MemoryPanel";
import { ProvidersPanel } from "./components/ProvidersPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import "./styles.css";

type View = "chat" | "excel" | "providers" | "memory" | "settings";
type Theme = "dark" | "light";
const readTheme = (): Theme => { try { return localStorage.getItem("jilani-theme") === "light" ? "light" : "dark"; } catch { return "dark"; } };

export default function App() {
  const [auth, setAuth] = useState<{ authenticated: boolean; configured: boolean } | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [view, setView] = useState<View>("chat");
  const [menu, setMenu] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [canSaveKeys, setCanSaveKeys] = useState(false);
  const [settings, setSettings] = useState<Settings>({ allowPaid: false, paidDailyLimit: 100 });
  const [memories, setMemories] = useState<Memory[]>([]);
  const [selection, setSelection] = useState<Selection>({ providerId: "", model: "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeInfo | null>(null);

  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem("jilani-theme", theme); } catch { /* ignore */ } }, [theme]);

  const handle = useCallback((e: unknown, fallback: string) => {
    if (e instanceof ApiError && e.status === 401) { setAuth((a) => (a ? { ...a, authenticated: false } : a)); return; }
    setError(e instanceof Error ? e.message : fallback);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [c, p, m] = await Promise.all([api.conversations(), api.providers(), api.memories()]);
      setConversations(c.conversations); setProviders(p.providers); setCanSaveKeys(p.canSaveKeys); setSettings(p.settings); setMemories(m.memories);
      if (c.conversations[0]) { setActiveId(c.conversations[0].id); setMessages((await api.conversation(c.conversations[0].id)).messages); }
    } catch (e) { handle(e, "تعذر تحميل البيانات."); }
  }, [handle]);

  useEffect(() => { api.status().then(setAuth).catch(() => setAuth({ authenticated: false, configured: false })); }, []);
  useEffect(() => { if (auth?.authenticated) void loadAll(); }, [auth?.authenticated, loadAll]);

  async function login(password: string) {
    setLoginError(null);
    try { await api.login(password); setAuth({ authenticated: true, configured: true }); }
    catch (e) { setLoginError(e instanceof Error ? e.message : "تعذر الدخول."); }
  }

  async function open(id: number) {
    setView("chat"); setMenu(false); setActiveId(id); setNotice(null); setError(null);
    try { setMessages((await api.conversation(id)).messages); } catch (e) { handle(e, "تعذر تحميل المحادثة."); }
  }

  async function ensureConversation(): Promise<number | null> {
    if (activeId) return activeId;
    try { const r = await api.createConversation(); setConversations((c) => [r.conversation, ...c]); setActiveId(r.conversation.id); return r.conversation.id; }
    catch (e) { handle(e, "تعذر إنشاء محادثة."); return null; }
  }

  async function newChat() {
    try { const r = await api.createConversation(); setConversations((c) => [r.conversation, ...c]); setActiveId(r.conversation.id); setMessages([]); setView("chat"); setMenu(false); setNotice(null); }
    catch (e) { handle(e, "تعذر إنشاء محادثة."); }
  }

  async function send(input: { content: string; context: string; names: string[]; images: Array<{ name: string; mimeType: string; dataUrl: string }> }): Promise<boolean> {
    const id = await ensureConversation();
    if (!id) return false;
    setLoading(true); setError(null); setNotice(null);
    const visible = input.names.length ? `${input.content}\n\n[مرفقات: ${input.names.join("، ")}]` : input.content;
    const temp: Message = { id: -Date.now(), conversationId: id, role: "user", content: visible, provider: null, model: null, status: "success", errorCode: null, createdAt: new Date().toISOString() };
    setMessages((m) => [...m, temp]);
    try {
      const r = await api.send(id, { content: input.content, context: input.context, images: input.images, providerId: selection.providerId || undefined, model: selection.model || undefined });
      setMessages((m) => [...m.filter((x) => x.id !== temp.id), r.userMessage, r.assistantMessage]);
      setNotice({ attempts: r.attempts, providerName: providers.find((p) => p.id === r.provider)?.name ?? r.provider, tokens: r.tokens, quota: r.quota });
      setConversations((await api.conversations()).conversations);
      void api.providers().then((p) => setProviders(p.providers)).catch(() => undefined);
      return true;
    } catch (e) {
      setMessages((m) => m.filter((x) => x.id !== temp.id));
      if (e instanceof ApiError && e.attempts?.length) setNotice({ attempts: e.attempts, providerName: "—" });
      handle(e, "تعذر تنفيذ الطلب.");
      return false;
    } finally { setLoading(false); }
  }

  async function image(prompt: string): Promise<boolean> {
    const id = await ensureConversation();
    if (!id) return false;
    setLoading(true); setError(null);
    try { setMessages((await (async () => { await api.image(id, prompt); return api.conversation(id); })()).messages); return true; }
    catch (e) { handle(e, "تعذر توليد الصورة."); return false; }
    finally { setLoading(false); }
  }

  async function setProject(project: string) {
    if (!activeId) return;
    try { const r = await api.updateConversation(activeId, { project }); setConversations((c) => c.map((x) => (x.id === r.conversation.id ? r.conversation : x))); } catch (e) { handle(e, "تعذر تحديث المشروع."); }
  }

  async function remove(id: number) {
    if (!window.confirm("حذف هذه المحادثة نهائيًا؟")) return;
    try {
      await api.deleteConversation(id);
      const rest = conversations.filter((c) => c.id !== id);
      setConversations(rest);
      if (activeId === id) { setActiveId(rest[0]?.id ?? null); setMessages(rest[0] ? (await api.conversation(rest[0].id)).messages : []); }
    } catch (e) { handle(e, "تعذر الحذف."); }
  }

  if (!auth) return <div className="loading">جارٍ التحميل…</div>;
  if (!auth.authenticated) return <LoginView configured={auth.configured} onLogin={login} error={loginError} />;

  const active = conversations.find((c) => c.id === activeId) ?? null;
  const nav: Array<[View, string]> = [["chat", "💬 المحادثة"], ["excel", "📊 إكسل"], ["providers", "🔌 المزودون"], ["memory", "🧠 الذاكرة"], ["settings", "⚙ الإعدادات"]];

  return (
    <main className="shell">
      <button className="burger" onClick={() => setMenu(true)} aria-label="القائمة">☰</button>
      <div className={`overlay ${menu ? "show" : ""}`} onClick={() => setMenu(false)} />
      <aside className={`side ${menu ? "open" : ""}`}>
        <div className="brand"><div className="brand-mark">J</div><div><strong>JILANI HUB</strong><span>كل الأدوات · ذاكرة واحدة</span></div></div>
        <button className="primary" onClick={() => void newChat()}>＋ محادثة جديدة</button>
        <nav>{nav.map(([v, l]) => <button key={v} className={view === v ? "active" : ""} onClick={() => { setView(v); setMenu(false); }}>{l}</button>)}</nav>
        <div className="label">المحادثات</div>
        <div className="convs">
          {conversations.length === 0 && <p className="muted small">لا توجد محادثات.</p>}
          {conversations.map((c) => (
            <div key={c.id} className={`conv ${c.id === activeId ? "active" : ""}`}>
              <button onClick={() => void open(c.id)} title={c.title}>{c.project && <em>{c.project}</em>} {c.title}</button>
              <button className="x" aria-label="حذف" onClick={() => void remove(c.id)}>×</button>
            </div>
          ))}
        </div>
      </aside>
      <div className="main">
        {error && <div className="alert error toast" role="alert">{error}<button onClick={() => setError(null)} aria-label="إغلاق">×</button></div>}
        {view === "chat" && <ChatPanel title={active?.title ?? "محادثة"} project={active?.project ?? ""} messages={messages} providers={providers} selection={selection} onSelection={setSelection} loading={loading} notice={notice} onProject={(p) => void setProject(p)} onSend={send} onImage={image} />}
        {view === "excel" && <ExcelPanel />}
        {view === "providers" && <ProvidersPanel providers={providers} canSaveKeys={canSaveKeys} settings={settings} onProvider={(p) => setProviders((list) => list.map((x) => (x.id === p.id ? p : x)))} onSettings={setSettings} />}
        {view === "memory" && <MemoryPanel memories={memories} onChange={setMemories} />}
        {view === "settings" && <SettingsPanel theme={theme} onTheme={setTheme} onLogout={async () => { await api.logout().catch(() => undefined); setAuth({ authenticated: false, configured: true }); }} />}
      </div>
    </main>
  );
}
