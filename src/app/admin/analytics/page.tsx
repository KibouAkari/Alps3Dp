import Link from "next/link";

import { formatChf } from "@/lib/data";
import { db } from "@/lib/db";

import { AdminGuard } from "@/components/admin-guard";
import { ArrowLeftIcon } from "@/components/icons";
import { getSessionUser } from "@/lib/session";
import { getVercelAnalytics } from "@/lib/vercel-analytics";
import { liveStripeOrderFilter } from "@/lib/stripe-payment-mode";

// Revenue and product-performance summary computed on the fly from paid
// orders; always rendered fresh (force-dynamic) since it's an admin-only report.
export const dynamic = "force-dynamic";

export default async function AdminAnalyticsPage() {
  const user = await getSessionUser();
  if (!user || user.role !== "ADMIN") return <AdminGuard>{null}</AdminGuard>;

  const [paidOrdersRaw, webAnalytics] = await Promise.all([db.order.findMany({
    where: { ...liveStripeOrderFilter, paidAt: { not: null } },
    select: {
      totalCents: true,
      items: {
        select: {
          productId: true,
          quantity: true,
          product: { select: { title: true } },
        },
      },
    },
  }), getVercelAnalytics(30)]);
  const paidOrders = paidOrdersRaw as Array<{
    totalCents: number;
    items: Array<{ productId: string; quantity: number; product: { title: string } }>;
  }>;

  const totalRevenue = paidOrders.reduce((sum: number, order) => sum + order.totalCents, 0);
  const soldUnits = paidOrders.reduce((sum: number, order) => sum + order.items.reduce((s: number, i) => s + i.quantity, 0), 0);

  const productSalesMap = new Map<string, { title: string; sold: number }>();
  for (const order of paidOrders) {
    for (const item of order.items) {
      const current = productSalesMap.get(item.productId) || { title: item.product.title, sold: 0 };
      current.sold += item.quantity;
      productSalesMap.set(item.productId, current);
    }
  }

  const topBySales = Array.from(productSalesMap.values())
    .sort((a, b) => b.sold - a.sold)
    .slice(0, 4);
  const productViews = webAnalytics.configured
    ? webAnalytics.events.find((event) => event.label === "product_view")?.count ?? 0
    : null;
  const topProductPages = webAnalytics.configured
    ? webAnalytics.topPages.filter((entry) => entry.label.startsWith("/products/")).slice(0, 4)
    : [];

  const maxSales = Math.max(...topBySales.map((product) => product.sold), 1);
  const maxPageViews = Math.max(...topProductPages.map((page) => page.pageviews), 1);

  return (
    <AdminGuard>
      <div className="space-y-6 fade-in-up">
        <div className="space-y-1">
          <Link
            href="/admin"
            className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900 transition"
          >
            <ArrowLeftIcon className="h-4 w-4" />
            Zurück zum Dashboard
          </Link>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">Monitoring & Analytics</h1>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-sm text-slate-500">Gesamtumsatz</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{formatChf(totalRevenue)}</p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-sm text-slate-500">Verkaufte Einheiten</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{soldUnits}</p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-sm text-slate-500">Produktseitenaufrufe</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{productViews === null ? "–" : productViews.toLocaleString("de-CH")}</p>
          </div>
        </div>
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Website Analytics</h2>
              <p className="mt-1 text-sm text-slate-500">Vercel Web Analytics · letzte 30 Tage</p>
            </div>
            <a href="https://vercel.com/simiwebs-projects/alps3dp/analytics" target="_blank" rel="noreferrer" className="text-sm text-slate-700 underline">In Vercel öffnen</a>
          </div>
          {!webAnalytics.configured ? (
            <p className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">{webAnalytics.message} Die Zugangsdaten müssen als serverseitige Vercel-Umgebungsvariablen gesetzt sein.</p>
          ) : (
            <>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl bg-slate-50 p-4"><p className="text-xs uppercase tracking-wide text-slate-500">Seitenaufrufe</p><p className="mt-1 text-2xl font-bold text-slate-900">{webAnalytics.pageviews.toLocaleString("de-CH")}</p></div>
                <div className="rounded-xl bg-slate-50 p-4"><p className="text-xs uppercase tracking-wide text-slate-500">Besucher</p><p className="mt-1 text-2xl font-bold text-slate-900">{webAnalytics.visitors.toLocaleString("de-CH")}</p></div>
              </div>
              <div className="mt-5 grid gap-5 lg:grid-cols-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-800">Aufrufe pro Tag</h3>
                  <div className="mt-3 flex h-32 items-end gap-1" aria-hidden="true">
                    {webAnalytics.daily.map((day) => { const max = Math.max(...webAnalytics.daily.map((entry) => entry.pageviews), 1); return <div key={day.day} title={`${day.day}: ${day.pageviews}`} className="min-w-0 flex-1 rounded-t bg-sky-600" style={{ height: `${Math.max(3, (day.pageviews / max) * 100)}%` }} />; })}
                  </div>
                  <details className="mt-2 text-sm">
                    <summary className="cursor-pointer">Tageswerte anzeigen</summary>
                    <table className="mt-2 w-full text-left">
                      <caption className="sr-only">Seitenaufrufe pro Tag</caption>
                      <thead><tr><th scope="col">Datum</th><th scope="col">Seitenaufrufe</th></tr></thead>
                      <tbody>{webAnalytics.daily.map((day) => <tr key={day.day}><th scope="row" className="font-normal">{day.day}</th><td>{day.pageviews}</td></tr>)}</tbody>
                    </table>
                  </details>
                </div>
                <div><h3 className="text-sm font-semibold text-slate-800">Meistbesuchte Seiten</h3><ul className="mt-2 space-y-2">{webAnalytics.topPages.map((entry) => <li key={entry.label} className="flex justify-between gap-3 text-sm"><span className="truncate text-slate-600">{entry.label}</span><span className="shrink-0 font-medium text-slate-900">{entry.pageviews}</span></li>)}{webAnalytics.topPages.length === 0 && <li className="text-sm text-slate-500">Noch keine Daten.</li>}</ul></div>
                <div><h3 className="text-sm font-semibold text-slate-800">Herkunft</h3><ul className="mt-2 space-y-2">{webAnalytics.referrers.map((entry) => <li key={entry.label} className="flex justify-between gap-3 text-sm"><span className="truncate text-slate-600">{entry.label}</span><span className="shrink-0 font-medium text-slate-900">{entry.visitors}</span></li>)}</ul></div>
                <div><h3 className="text-sm font-semibold text-slate-800">Shop-Aktionen</h3><ul className="mt-2 space-y-2">{webAnalytics.events.map((entry) => <li key={entry.label} className="flex justify-between gap-3 text-sm"><span className="truncate text-slate-600">{entry.label}</span><span className="shrink-0 font-medium text-slate-900">{entry.count}</span></li>)}</ul></div>
              </div>
            </>
          )}
        </section>
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">Top Produkte nach Verkäufen</h2>
            <div className="mt-4 space-y-4">
              {topBySales.length === 0 && <p className="text-sm text-slate-500">Noch keine Daten vorhanden.</p>}
              {topBySales.map((product) => (
                <div key={product.title} className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="font-medium text-slate-900">{product.title}</p>
                    <p className="text-sm text-slate-500">{product.sold}</p>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-neutral-800 transition-all duration-700"
                      style={{ width: `${(product.sold / maxSales) * 100}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">Meistbesuchte Produktseiten</h2>
            <div className="mt-4 space-y-4">
              {topProductPages.length === 0 && <p className="text-sm text-slate-500">{webAnalytics.configured ? "Noch keine Daten vorhanden." : "Vercel Analytics muss dafür eingerichtet sein."}</p>}
              {topProductPages.map((page) => (
                <div key={page.label} className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="font-medium text-slate-900">{page.label}</p>
                    <p className="text-sm text-slate-500">{page.pageviews}</p>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all duration-700"
                      style={{ width: `${(page.pageviews / maxPageViews) * 100}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </AdminGuard>
  );
}
