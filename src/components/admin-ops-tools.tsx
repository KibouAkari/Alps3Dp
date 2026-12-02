"use client";

import { useState } from "react";

import { parseJsonSafely } from "@/lib/fetch-json";

type Overview = {
  configured: boolean;
  dashboardUrl: string;
  message?: string;
  mode?: "live" | "test";
  paymentSummary?: { pendingOrders: number; unlinkedPendingOrders: number; testOrders: number; paidOrders: number; latestPaidAt: string | null };
};

export function AdminOpsTools() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reconcileCursor, setReconcileCursor] = useState<string | null>(null);

  const loadOverview = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/stripe/overview", { credentials: "include", cache: "no-store" });
      const data = await parseJsonSafely(response);
      if (!response.ok) throw new Error((data.error as string | undefined) || "Stripe-Übersicht konnte nicht geladen werden.");
      setOverview(data as Overview);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Stripe-Übersicht konnte nicht geladen werden.");
    } finally {
      setLoading(false);
    }
  };

  const reconcile = async () => {
    setLoading(true);
    setMessage(null);
    setError(null);
    try {
      const response = await fetch("/api/admin/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "reconcile-stripe-orders",
          ...(reconcileCursor ? { cursor: reconcileCursor } : {}),
        }),
      });
      const data = await parseJsonSafely(response);
      if (!response.ok) throw new Error((data.error as string | undefined) || "Zahlungsstatus konnte nicht abgeglichen werden.");
      const result = data.reconciled as {
        checked?: number;
        paid?: number;
        expired?: number;
        classifiedAsTest?: number;
        unchanged?: number;
        errors?: number;
        morePending?: boolean;
        nextCursor?: string | null;
      };
      setReconcileCursor(result.morePending ? result.nextCursor ?? null : null);
      setMessage(
        `${result.paid ?? 0} bezahlt · ${result.expired ?? 0} abgelaufen · ${result.classifiedAsTest ?? 0} als Test erkannt · ${result.errors ?? 0} ungeprüft · ${result.checked ?? 0} geprüft${result.morePending ? " · nächste 100 verfügbar" : ""}`,
      );
      await loadOverview();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Zahlungsstatus konnte nicht abgeglichen werden.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="panel-surface rounded-2xl p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Zahlungsübersicht</h2>
          <p className="mt-1 text-sm text-slate-500">Nur Status prüfen oder offene Zahlungen mit Stripe abgleichen.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={loadOverview} disabled={loading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Übersicht laden
          </button>
          <button type="button" onClick={reconcile} disabled={loading} className="rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white hover:bg-neutral-700 disabled:opacity-50">
            {loading ? "Bitte warten…" : reconcileCursor ? "Nächste 100 prüfen" : "Zahlungen abgleichen"}
          </button>
        </div>
      </div>
      {message && <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{message}</p>}
      {error && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
      {overview && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
          <p className="font-medium text-slate-900">Stripe {overview.configured ? `aktiv (${overview.mode || "Modus unbekannt"})` : "nicht konfiguriert"}</p>
          {overview.message && <p className="mt-1 text-slate-600">{overview.message}</p>}
          <p className="mt-2 text-slate-600">{overview.paymentSummary?.paidOrders ?? 0} bezahlt · {overview.paymentSummary?.pendingOrders ?? 0} Live-Zahlungen offen · {overview.paymentSummary?.testOrders ?? 0} Testbestellungen · {overview.paymentSummary?.unlinkedPendingOrders ?? 0} ohne Stripe-Sitzung</p>
          <a className="mt-2 inline-block text-slate-700 underline" href={overview.dashboardUrl} target="_blank" rel="noreferrer">Stripe Dashboard öffnen</a>
        </div>
      )}
    </section>
  );
}
