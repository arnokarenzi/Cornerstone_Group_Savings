import { useMemo } from "react";

const STATE_META = {
  ACTION: { label: "Action needed", className: "bg-rose-50 text-rose-800 border-rose-200", dot: "bg-rose-500" },
  UPCOMING: { label: "Coming up", className: "bg-blue-50 text-blue-800 border-blue-200", dot: "bg-blue-500" },
  WAITING: { label: "Waiting", className: "bg-amber-50 text-amber-800 border-amber-200", dot: "bg-amber-500" },
  UPDATE: { label: "Update", className: "bg-slate-100 text-slate-700 border-slate-200", dot: "bg-slate-400" },
};

const PRIORITY_LABEL = {
  CRITICAL: "Urgent",
  HIGH: "High priority",
  NORMAL: "Normal",
  LOW: "Low priority",
};
const EMPTY_ITEMS = Object.freeze([]);
const EMPTY_SUMMARY = Object.freeze({
  actionRequired: 0,
  waiting: 0,
  upcoming: 0,
  updates: 0,
  total: 0,
});

function dateLabel(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: String(value).includes("T") ? "short" : undefined });
}

function isNew(item) {
  if (!item.createdAt) return false;
  const date = new Date(item.createdAt).getTime();
  return Number.isFinite(date) && Date.now() - date <= 48 * 60 * 60 * 1000;
}

function ActionItem({ item, onNavigate, compact = false }) {
  const state = STATE_META[item.state] || STATE_META.UPDATE;
  const priority = String(item.priority || "NORMAL").toUpperCase();
  return (
    <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold ${state.className}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${state.dot}`} />{state.label}
        </span>
        {priority === "CRITICAL" || priority === "HIGH" ? (
          <span className="text-[11px] font-bold uppercase tracking-wide text-rose-700">{PRIORITY_LABEL[priority]}</span>
        ) : null}
        {isNew(item) ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">NEW</span> : null}
        <span className="ml-auto text-[10px] font-semibold uppercase tracking-wide text-slate-400">{String(item.category || "GENERAL").replaceAll("_", " ")}</span>
      </div>
      <h3 className="mt-2 text-sm font-bold text-slate-900">{item.title}</h3>
      <p className="mt-1 whitespace-pre-wrap text-sm leading-5 text-slate-600">{item.message}</p>
      {(item.dueAt || item.createdAt) && (
        <p className="mt-2 text-xs text-slate-400">
          {item.dueAt ? `Deadline: ${dateLabel(item.dueAt)}` : `Added: ${dateLabel(item.createdAt)}`}
        </p>
      )}
      {item.ctaLabel && onNavigate ? (
        <button
          type="button"
          onClick={() => onNavigate(item)}
          className="mt-3 inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 transition hover:bg-emerald-100"
        >
          {item.ctaLabel}<span aria-hidden="true">→</span>
        </button>
      ) : null}
      {compact && item.reference ? <span className="sr-only">Reference {item.reference}</span> : null}
    </article>
  );
}

export default function ActionCenter({ data, loading = false, error = "", onRefresh, onNavigate, compact = false }) {
  const items = Array.isArray(data?.items) ? data.items : EMPTY_ITEMS;
  const summary = data?.summary || EMPTY_SUMMARY;
  const visibleItems = useMemo(() => compact ? items.filter((item) => item.state === "ACTION" || item.state === "UPCOMING").slice(0, 4) : items, [items, compact]);
  const sections = compact ? [{ key: "priority", label: "Your next steps", rows: visibleItems }] : [
    { key: "ACTION", label: "Do these first", rows: items.filter((item) => item.state === "ACTION") },
    { key: "UPCOMING", label: "Coming up", rows: items.filter((item) => item.state === "UPCOMING") },
    { key: "WAITING", label: "Waiting for someone else", rows: items.filter((item) => item.state === "WAITING") },
    { key: "UPDATE", label: "Recent updates", rows: items.filter((item) => item.state === "UPDATE") },
  ];

  return (
    <section className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">CORNESTONE action centre</p>
            <h2 className="mt-1 text-xl font-bold text-slate-900">What needs your attention?</h2>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">Items are prioritised from your current membership, governance and financial workflows. Completed items disappear as the underlying request is resolved.</p>
          </div>
          <button type="button" onClick={onRefresh} disabled={loading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        {error ? <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p> : null}
        <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-xl bg-rose-50 p-3"><p className="text-xs font-medium text-rose-800">Action needed</p><p className="mt-1 text-2xl font-bold text-rose-900">{summary.actionRequired || 0}</p></div>
          <div className="rounded-xl bg-blue-50 p-3"><p className="text-xs font-medium text-blue-800">Coming up</p><p className="mt-1 text-2xl font-bold text-blue-900">{summary.upcoming || 0}</p></div>
          <div className="rounded-xl bg-amber-50 p-3"><p className="text-xs font-medium text-amber-800">Waiting</p><p className="mt-1 text-2xl font-bold text-amber-900">{summary.waiting || 0}</p></div>
          <div className="rounded-xl bg-slate-100 p-3"><p className="text-xs font-medium text-slate-700">Updates</p><p className="mt-1 text-2xl font-bold text-slate-900">{summary.updates || 0}</p></div>
        </div>
        {data?.generatedAt ? <p className="mt-3 text-right text-[11px] text-slate-400">Last checked {dateLabel(data.generatedAt)} · Refreshes automatically about every minute while the app is open.</p> : null}
      </div>

      {sections.map((section) => section.rows.length ? (
        <section key={section.key} className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800">{section.label}</h3>
            <span className="text-xs text-slate-400">{section.rows.length}</span>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {section.rows.map((item) => <ActionItem key={item.id} item={item} onNavigate={onNavigate} compact={compact} />)}
          </div>
        </section>
      ) : null)}

      {!loading && compact && visibleItems.length === 0 && items.length > 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <strong>No immediate action is required.</strong> You have {summary.waiting || 0} item(s) waiting for someone else and {summary.updates || 0} recent update(s). Open the Action Centre to review them.
        </div>
      ) : null}
      {!loading && items.length === 0 ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-center">
          <div className="text-3xl" aria-hidden="true">✓</div>
          <h3 className="mt-2 font-bold text-emerald-950">You're all caught up</h3>
          <p className="mt-1 text-sm text-emerald-800">There are no outstanding actions or recent updates for your account right now. New items will appear here as they arrive.</p>
        </div>
      ) : null}

      {compact && items.length > visibleItems.length ? (
        <button type="button" onClick={() => onNavigate?.({ targetTab: "action-center" })} className="rounded-lg px-1 py-2 text-sm font-bold text-emerald-800 hover:underline">
          View all {items.length} items in Action Centre →
        </button>
      ) : null}
    </section>
  );
}
