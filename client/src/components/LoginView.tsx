import { useState, type FormEvent } from "react";

export function LoginView({ configured, onLogin, error }: { configured: boolean; onLogin: (password: string) => Promise<void>; error: string | null }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    try { await onLogin(password); } finally { setBusy(false); }
  }
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="brand-mark">J</div>
        <h1>JILANI HUB</h1>
        <p className="muted">مركز قيادة واحد لأدوات الذكاء الاصطناعي، بذاكرة واحدة. مساحة خاصة بالمالك.</p>
        {!configured && <div className="alert warning">لم تُضبط كلمة مرور المالك على الخادم. اضبط OWNER_PASSWORD_HASH ثم أعد التشغيل.</div>}
        {error && <div className="alert error">{error}</div>}
        <form onSubmit={submit}>
          <label htmlFor="pw">كلمة المرور</label>
          <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={!configured || busy} />
          <button className="primary" type="submit" disabled={!configured || busy || !password}>{busy ? "جارٍ التحقق…" : "دخول"}</button>
        </form>
      </section>
    </main>
  );
}
