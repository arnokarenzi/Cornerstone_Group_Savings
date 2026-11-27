import { useMemo, useState } from "react";

const PRIORITY_STYLES = {
  CRITICAL: "border-rose-200 bg-rose-50 text-rose-800",
  HIGH: "border-amber-200 bg-amber-50 text-amber-800",
  NORMAL: "border-slate-200 bg-slate-50 text-slate-700",
  LOW: "border-slate-200 bg-white text-slate-500",
};

const EMPTY_NOTIFICATIONS = Object.freeze([]);

const CATEGORY_ICON = {
  MEMBERSHIP: "👤",
  ELECTION: "🗳️",
  CONSTITUTION: "📜",
  LOAN: "💳",
  PAYMENT: "💰",
  WITHDRAWAL: "🏦",
  RESTRUCTURING: "🔄",
  FINANCE: "📊",
  GENERAL: "🔔",
};

function formatDate(value) {
  if (!value) return "";
  const normalized = typeof value === "string" && !value.endsWith("Z") && !/[+-]\d\d:\d\d$/.test(value)
    ? value.replace(" ", "T") + "Z"
    : value;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function Notifications({
  data,
  loading = false,
  error = "",
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onArchive,
  onOpen,
  onLoadOlder,
}) {
  const [filter, setFilter] = useState("ALL");
  const [permission, setPermission] = useState(() => (
    typeof window !== "undefined" && "Notification" in window
      ? window.Notification.permission
      : "unsupported"
  ));
  const notifications = Array.isArray(data?.notifications) ? data.notifications : EMPTY_NOTIFICATIONS;
  const unreadCount = Number(data?.unreadCount || 0);
  const visible = useMemo(
    () => filter === "UNREAD" ? notifications.filter((item) => !item.isRead) : notifications,
    [filter, notifications],
  );

  const enableDesktopNotifications = async () => {
    if (!("Notification" in window)) {
      setPermission("unsupported");
      return;
    }
    const nextPermission = await window.Notification.requestPermission();
    setPermission(nextPermission);
  };

  return (
    <section className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">CORNESTONE notification inbox</p>
            <h2 className="mt-1 text-xl font-bold text-slate-900">Your updates and alerts</h2>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              Important changes and requests for your account are saved here. Opening a notification takes you to the relevant CORNESTONE section.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onRefresh} disabled={loading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button type="button" onClick={onMarkAllRead} disabled={loading || unreadCount === 0} className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50">
              Mark all read
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2" role="group" aria-label="Notification filter">
            {[['ALL', 'All notifications'], ['UNREAD', `Unread (${unreadCount})`]].map(([value, label]) => (
              <button key={value} type="button" onClick={() => setFilter(value)} className={`rounded-full px-3 py-1.5 text-xs font-bold ${filter === value ? "bg-emerald-800 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            {permission === "granted" ? (
              <span className="text-emerald-700">Desktop alerts enabled</span>
            ) : permission === "unsupported" ? (
              <span>Desktop alerts are not supported in this browser</span>
            ) : permission === "denied" ? (
              <span>Desktop alerts are blocked in browser settings</span>
            ) : (
              <button type="button" onClick={enableDesktopNotifications} className="font-semibold text-emerald-800 hover:underline">
                Enable desktop alerts
              </button>
            )}
          </div>
        </div>
        {error ? <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p> : null}
      </div>

      {visible.length > 0 ? (
        <div className="space-y-3">
          {visible.map((item) => {
            const priority = String(item.priority || "NORMAL").toUpperCase();
            return (
              <article key={item.id} className={`rounded-2xl border bg-white p-4 shadow-sm ${item.isRead ? "border-slate-200" : "border-emerald-200 ring-1 ring-emerald-50"}`}>
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-lg" aria-hidden="true">
                    {CATEGORY_ICON[String(item.category || "GENERAL").toUpperCase()] || "🔔"}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${PRIORITY_STYLES[priority] || PRIORITY_STYLES.NORMAL}`}>
                        {priority === "CRITICAL" ? "Urgent" : priority === "HIGH" ? "Important" : priority === "LOW" ? "Low priority" : "Update"}
                      </span>
                      {!item.isRead ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">UNREAD</span> : null}
                      <span className="ml-auto text-[11px] text-slate-400">{formatDate(item.createdAt)}</span>
                    </div>
                    <h3 className="mt-2 text-sm font-bold text-slate-900">{item.title}</h3>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-5 text-slate-600">{item.message}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {item.targetTab ? (
                        <button type="button" onClick={() => onOpen?.(item)} className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-900">
                          Open in CORNESTONE →
                        </button>
                      ) : null}
                      {!item.isRead ? (
                        <button type="button" onClick={() => onMarkRead?.(item.id)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                          Mark as read
                        </button>
                      ) : null}
                      <button type="button" onClick={() => onArchive?.(item.id)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-50">
                        Archive
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="text-3xl" aria-hidden="true">{filter === "UNREAD" ? "✓" : "🔔"}</div>
          <h3 className="mt-2 font-bold text-slate-900">{filter === "UNREAD" ? "You have no unread notifications" : "No notifications yet"}</h3>
          <p className="mt-1 text-sm text-slate-500">New membership, governance and financial updates will be saved here when they occur.</p>
        </div>
      )}

      {data?.hasMore && filter === "ALL" ? (
        <div className="text-center">
          <button type="button" onClick={onLoadOlder} disabled={loading} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Load older notifications
          </button>
        </div>
      ) : null}
      <p className="text-center text-xs text-slate-400">The inbox refreshes approximately every 30 seconds while CORNESTONE is open. Desktop alerts require browser permission. Browser push while the app is closed is a separate feature.</p>
    </section>
  );
}
