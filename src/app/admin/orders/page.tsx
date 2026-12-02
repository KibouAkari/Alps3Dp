import Link from "next/link";

import { AdminGuard } from "@/components/admin-guard";
import { AdminOrderStatusControl } from "@/components/admin-order-status-control";
import { formatChf } from "@/lib/data";
import { db } from "@/lib/db";
import { formatOrderNumber } from "@/lib/order-number";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const labels: Record<string, string> = {
  PENDING: "Zahlung offen",
  PAID: "Bestellt",
  SHIPPED: "Versendet",
  DELIVERED: "Abgeschlossen",
  FAILED: "Zahlung fehlgeschlagen",
  CANCELLED: "Abgebrochen",
};

const colors: Record<string, string> = {
  PENDING: "bg-amber-50 text-amber-800",
  PAID: "bg-blue-50 text-blue-800",
  SHIPPED: "bg-violet-50 text-violet-800",
  DELIVERED: "bg-emerald-50 text-emerald-800",
  FAILED: "border border-red-400 bg-red-100 font-semibold text-red-950",
  CANCELLED: "bg-slate-100 text-slate-600",
};

export default async function AdminOrdersPage() {
  const user = await getSessionUser();
  if (!user || user.role !== "ADMIN") return <AdminGuard>{null}</AdminGuard>;

  const orders = await db.order.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      orderNumber: true,
      customerName: true,
      customerEmail: true,
      totalCents: true,
      status: true,
      paymentProvider: true,
      paymentReference: true,
      createdAt: true,
      items: { select: { quantity: true, product: { select: { title: true } } } },
    },
  });

  return (
    <AdminGuard>
      <div className="space-y-6 fade-in-up">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link href="/admin" className="text-sm text-slate-500 hover:text-slate-900">← Zurück zum Dashboard</Link>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900">Bestellungen</h1>
            <p className="mt-1 text-sm text-slate-500">Zahlungsstatus und Lieferung der letzten 100 Bestellungen.</p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">{orders.length} Einträge</span>
        </div>

        <section className="panel-surface overflow-hidden rounded-2xl shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="border-b border-slate-100 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-5 py-3 font-medium">Bestellung</th>
                  <th className="px-4 py-3 font-medium">Kunde</th>
                  <th className="px-4 py-3 font-medium">Artikel</th>
                  <th className="px-4 py-3 font-medium">Betrag</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Aktualisieren</th>
                </tr>
              </thead>
              <tbody>
                {orders.length === 0 && <tr><td colSpan={6} className="px-5 py-10 text-center text-slate-500">Noch keine Bestellungen vorhanden.</td></tr>}
                {orders.map((order) => {
                  const isTestOrder = order.paymentProvider.includes("test") || Boolean(order.paymentReference?.startsWith("cs_test_"));
                  return (
                  <tr key={order.id} className="border-b border-slate-50 align-top last:border-0">
                    <td className="px-5 py-4">
                      <p className="font-mono text-xs font-semibold text-slate-800">{formatOrderNumber(order.orderNumber)}</p>
                      <p className="mt-1 text-xs text-slate-400">{new Intl.DateTimeFormat("de-CH", { dateStyle: "medium" }).format(order.createdAt)}</p>
                      {isTestOrder && <span className="mt-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">TEST</span>}
                    </td>
                    <td className="px-4 py-4">
                      <p className="font-medium text-slate-800">{order.customerName}</p>
                      <p className="mt-1 text-xs text-slate-500">{order.customerEmail}</p>
                    </td>
                    <td className="px-4 py-4 text-slate-600">
                      {order.items.map((item, index) => <p key={`${order.id}-${index}`}>{item.quantity} × {item.product.title}</p>)}
                    </td>
                    <td className="px-4 py-4 font-medium text-slate-800">{formatChf(order.totalCents)}</td>
                    <td className="px-4 py-4">
                      <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${colors[order.status] || "bg-slate-100 text-slate-600"}`}>
                        {isTestOrder && order.status === "PAID" ? "Testzahlung" : labels[order.status] || order.status}
                      </span>
                    </td>
                    <td className="px-4 py-4"><AdminOrderStatusControl orderId={order.id} status={order.status} isTest={isTestOrder} /></td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </AdminGuard>
  );
}
