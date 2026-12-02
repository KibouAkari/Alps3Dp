// Admin landing page: order/revenue snapshot plus shortcuts into the
// products, analytics, and Stripe admin screens. Access is gated by AdminGuard.
import Link from "next/link";
import type { Route } from "next";

import { AdminGuard } from "@/components/admin-guard";
import { AdminOpsTools } from "@/components/admin-ops-tools";
import { formatChf } from "@/lib/data";
import { db } from "@/lib/db";
import { formatOrderNumber } from "@/lib/order-number";
import { getSessionUser } from "@/lib/session";
import { liveStripeOrderFilter } from "@/lib/stripe-payment-mode";

export const dynamic = "force-dynamic";

const statusColors: Record<string, string> = {
  Versendet: "status-pill-visible",
  "In Bearbeitung": "status-pill-hidden",
  Bezahlt: "status-pill-visible",
  PAID: "status-pill-visible",
  PENDING: "status-pill-hidden",
  SHIPPED: "status-pill-visible",
  DELIVERED: "status-pill-visible",
  FAILED: "border border-red-400 bg-red-100 font-semibold text-red-950",
  CANCELLED: "status-pill-hidden",
};

const statusLabels: Record<string, string> = {
  PAID: "Bezahlt",
  PENDING: "Offen",
  FAILED: "Zahlung fehlgeschlagen",
  CANCELLED: "Abgebrochen",
  SHIPPED: "Versendet",
  DELIVERED: "Abgeschlossen",
};

export default async function AdminHomePage() {
  const user = await getSessionUser();
  if (!user || user.role !== "ADMIN") return <AdminGuard>{null}</AdminGuard>;

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [paid30Days, paidOrderCount, pendingOrderCount, unlinkedPendingCount, inProductionCount, shippedOrderCount, deliveredOrdersRaw, productsCount, latestOrdersRaw] = await Promise.all([
    db.order.aggregate({
      where: {
        ...liveStripeOrderFilter,
        paidAt: { gte: thirtyDaysAgo },
      },
      _sum: { totalCents: true },
    }),
    db.order.count({ where: { ...liveStripeOrderFilter, paidAt: { not: null } } }),
    db.order.count({ where: { ...liveStripeOrderFilter, status: "PENDING", paymentReference: { not: null } } }),
    db.order.count({ where: { ...liveStripeOrderFilter, status: "PENDING", paymentReference: null } }),
    db.order.count({ where: { ...liveStripeOrderFilter, status: "PAID" } }),
    db.order.count({ where: { ...liveStripeOrderFilter, status: "SHIPPED" } }),
    // Cast the enum to text so the dashboard still renders if the app deploys
    // before PostgreSQL receives the migration that adds DELIVERED.
    db.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count
      FROM "Order"
      WHERE "status"::text = 'DELIVERED' AND "paymentProvider" = 'stripe'
        AND ("paymentReference" IS NULL OR "paymentReference" NOT LIKE 'cs_test_%')
    `,
    db.product.count({ where: { deletedAt: null } }),
    db.order.findMany({
      where: { ...liveStripeOrderFilter },
      orderBy: { createdAt: "desc" },
      take: 5,
      // Select only the values displayed on this page. In particular, avoid
      // selecting newer optional Order columns when production migrations are
      // still rolling out; Prisma's default scalar selection would include them.
      select: {
        id: true,
        orderNumber: true,
        customerName: true,
        totalCents: true,
        status: true,
        items: {
          take: 1,
          select: {
            product: { select: { title: true } },
          },
        },
      },
    }),
  ]);

  const stats = [
    { label: "Umsatz (30 Tage)", value: formatChf(paid30Days._sum.totalCents || 0), change: "Bezahlte Stripe-Bestellungen" },
    { label: "Zahlung offen", value: String(pendingOrderCount), change: "mit Stripe-Sitzung" },
    { label: "Ohne Zahlungssitzung", value: String(unlinkedPendingCount), change: "Prüfung erforderlich" },
    { label: "In Bearbeitung", value: String(inProductionCount), change: `${paidOrderCount} bezahlt insgesamt` },
    { label: "Versendet", value: String(shippedOrderCount), change: "Noch nicht abgeschlossen" },
    { label: "Abgeschlossen", value: String(deliveredOrdersRaw[0]?.count ?? 0), change: "Als zugestellt markiert" },
    { label: "Produkte", value: String(productsCount), change: "Live" },
  ];

  const latestOrders = latestOrdersRaw as Array<{
    id: string;
    orderNumber: number;
    customerName: string;
    totalCents: number;
    status: string;
    items: Array<{ product: { title: string } }>;
  }>;

  const recentOrders = latestOrders.map((order) => ({
    id: order.id,
    orderNumber: order.orderNumber,
    customer: order.customerName,
    product: order.items[0]?.product.title || "-",
    amount: formatChf(order.totalCents),
    status: order.status,
  }));

  return (
    <AdminGuard>
      <div className="stagger-grid space-y-6 fade-in-up">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">Admin Dashboard</h1>
          <div className="flex gap-2">
            <Link href="/admin/products" className="press rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white hover:bg-neutral-700 transition">
              Produkte verwalten
            </Link>
            <Link href="/admin/orders" className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition">
              Bestellungen
            </Link>
            <Link href={"/admin/stripe" as Route} className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition">
              Zahlungen
            </Link>
            <Link href="/admin/analytics" className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition">
              Monitoring
            </Link>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="stagger-grid grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {stats.map((stat) => (
            <div key={stat.label} className="dashboard-stat-card hover-lift rounded-2xl p-5 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{stat.label}</p>
              <p className="mt-2 text-2xl font-bold text-slate-900">{stat.value}</p>
              <p className="mt-1 text-xs text-emerald-600">{stat.change}</p>
            </div>
          ))}
        </div>

        {/* Recent Orders */}
        <section className="panel-surface rounded-2xl shadow-sm">
          <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">Letzte Bestellungen</h2>
            <span className="text-xs text-slate-400">Live-Daten</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-left text-xs text-slate-400">
                  <th className="px-6 py-3 font-medium">Bestell-Nr.</th>
                  <th className="px-4 py-3 font-medium">Kunde</th>
                  <th className="px-4 py-3 font-medium">Produkt</th>
                  <th className="px-4 py-3 font-medium">Betrag</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {recentOrders.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-6 py-6 text-center text-sm text-slate-500">
                      Noch keine Bestellungen vorhanden.
                    </td>
                  </tr>
                )}
                {recentOrders.map((order) => (
                  <tr key={order.id} className="border-b border-slate-50 last:border-0 hover:bg-slate-50 transition">
                    <td className="px-6 py-3 font-mono text-xs text-slate-500">{formatOrderNumber(order.orderNumber)}</td>
                    <td className="px-4 py-3 text-slate-800">{order.customer}</td>
                    <td className="px-4 py-3 text-slate-600">{order.product}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{order.amount}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusColors[order.status] ?? "status-pill-hidden"}`}>
                        {statusLabels[order.status] ?? order.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Quick Links + System Notes */}
        <div className="grid gap-4 md:grid-cols-2">
          <section className="panel-surface rounded-2xl p-5 shadow-sm">
            <h2 className="text-base font-semibold text-slate-900">Schnellzugriff</h2>
            <ul className="mt-3 space-y-2">
              <li>
                <Link href="/admin/products" className="flex items-center gap-2 rounded-lg p-2 text-sm text-slate-700 hover:bg-slate-50 transition">
                  <span className="text-neutral-900">→</span> Produkte & Kategorien verwalten
                </Link>
              </li>
              <li>
                <Link href="/admin/analytics" className="flex items-center gap-2 rounded-lg p-2 text-sm text-slate-700 hover:bg-slate-50 transition">
                  <span className="text-neutral-900">→</span> Analytics & Monitoring
                </Link>
              </li>
              <li>
                <Link href="/" className="flex items-center gap-2 rounded-lg p-2 text-sm text-slate-700 hover:bg-slate-50 transition">
                  <span className="text-neutral-900">→</span> Shop-Ansicht öffnen
                </Link>
              </li>
            </ul>
          </section>

          <section className="panel-surface rounded-2xl p-5 shadow-sm">
            <h2 className="text-base font-semibold text-slate-900">System</h2>
            <ul className="mt-3 space-y-2 text-sm text-slate-600">
              <li className="flex items-start gap-2"><span className="mt-0.5 text-slate-400">●</span> Bestellstatus basiert auf Zahlungs- und Versandereignissen.</li>
              <li className="flex items-start gap-2"><span className="mt-0.5 text-slate-400">●</span> Analytics und Zahlungsabgleich zeigen nur Daten, wenn die jeweiligen Zugangsdaten aktiv sind.</li>
              <li className="flex items-start gap-2"><span className="mt-0.5 text-slate-400">●</span> Versand und Zustellung werden durch den Admin bestätigt.</li>
            </ul>
          </section>
        </div>

        <AdminOpsTools />
      </div>
    </AdminGuard>
  );
}

