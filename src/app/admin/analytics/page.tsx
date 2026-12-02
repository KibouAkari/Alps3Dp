import Link from "next/link";

import { formatChf } from "@/lib/data";
import { db } from "@/lib/db";

import { AdminGuard } from "@/components/admin-guard";
import { ArrowLeftIcon } from "@/components/icons";
import { getSessionUser } from "@/lib/session";
import { liveStripeOrderFilter } from "@/lib/stripe-payment-mode";

// Revenue and product-performance summary computed on the fly from paid
// orders; always rendered fresh (force-dynamic) since it's an admin-only report.
export const dynamic = "force-dynamic";

export default async function AdminAnalyticsPage() {
  const user = await getSessionUser();
  if (!user || user.role !== "ADMIN") return <AdminGuard>{null}</AdminGuard>;

  const [paidOrdersRaw, totalProductViews, topProductViews] = await Promise.all([db.order.findMany({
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
  }), db.product.aggregate({
    where: { isHidden: false, deletedAt: null },
    _sum: { clicks: true },
  }), db.product.findMany({
    where: { isHidden: false, deletedAt: null },
    select: { id: true, title: true, clicks: true },
    orderBy: { clicks: "desc" },
    take: 4,
  })]);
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
  const productViews = totalProductViews._sum.clicks ?? 0;
  const topProductPages = topProductViews
    .filter((product) => product.clicks > 0)
    .slice(0, 4)
    .map((product) => ({ label: product.title, pageviews: product.clicks }));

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
            <p className="mt-1 text-sm text-slate-500">Website-Metriken aus Vercel · Produktaufrufe aus dem Shop</p>
            </div>
          </div>
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-sm font-medium text-slate-800">Gesamtbesucher, Quellen und Tagesverlauf</p>
            <p className="mt-1 text-sm text-slate-600">Diese Vercel-Metriken öffnest du direkt im Analytics-Dashboard. Dafür braucht das Shop-Backend keinen zusätzlichen Vercel-API-Token.</p>
            <a href="https://vercel.com/simiwebs-projects/alps3dp/analytics" target="_blank" rel="noreferrer" className="mt-3 inline-flex rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700">Vercel Analytics öffnen</a>
          </div>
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
              {topProductPages.length === 0 && <p className="text-sm text-slate-500">Noch keine Produktseitenaufrufe vorhanden.</p>}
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
