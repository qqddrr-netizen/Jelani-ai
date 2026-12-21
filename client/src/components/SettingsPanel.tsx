import { useEffect, useState } from "react";
import { api, type UsageRow } from "../api";

export function SettingsPanel({ theme, onTheme, onLogout }: { theme: "dark" | "light"; onTheme: (t: "dark" | "light") => void; onLogout: () => void }) {
  const [usage, setUsage] = useState<UsageRow[]>([]);
  const [paidToday, setPaidToday] = useState(0);
  useEffect(() => { api.usage().then((r) => { setUsage(r.usage); setPaidToday(r.paidToday); }).catch(() => undefined); }, []);
  return (
    <section className="panel">
      <h2>الإعدادات</h2>
      <label className="field">المظهر
        <select value={theme} onChange={(e) => onTheme(e.target.value as "dark" | "light")}><option value="dark">ليلي</option><option value="light">نهاري</option></select>
      </label>
      <h3>الاستخدام حسب المزود</h3>
      {usage.length === 0 ? <p className="muted">لا استخدام مسجل بعد.</p> : (
        <table><thead><tr><th>المزود</th><th>نجاح</th><th>أخطاء</th><th>مدفوع</th><th>متوسط الزمن</th></tr></thead>
          <tbody>{usage.map((u) => <tr key={u.provider}><td>{u.provider}</td><td>{u.success}</td><td>{u.errors}</td><td>{u.paid}</td><td>{u.avgLatencyMs ?? "—"} ms</td></tr>)}</tbody></table>
      )}
      <p className="muted">طلبات مدفوعة اليوم: {paidToday}</p>
      <h3>أوامر الذاكرة داخل المحادثة</h3>
      <ul className="muted"><li><code>/تذكر …</code> حقيقة عنك</li><li><code>/تفضيل …</code> تفضيل في الأسلوب</li><li><code>/تعليمات …</code> قاعدة ثابتة للنماذج</li></ul>
      <button className="danger" onClick={onLogout}>تسجيل الخروج</button>
    </section>
  );
}
