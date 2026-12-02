"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { parseJsonSafely } from "@/lib/fetch-json";

export function AdminOrderStatusControl({
  orderId,
  status,
  isTest,
}: {
  orderId: string;
  status: string;
  isTest: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextStatus = status === "PAID" ? "SHIPPED" : status === "SHIPPED" ? "DELIVERED" : null;

  if (isTest) return <span className="text-xs text-slate-400">Keine Aktion für Testbestellungen</span>;
  if (!nextStatus) return <span className="text-xs text-slate-400">Keine Aktion</span>;

  const label = nextStatus === "SHIPPED" ? "Als versendet markieren" : "Als angekommen markieren";

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const response = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ status: nextStatus }),
            });
            const data = await parseJsonSafely(response);
            if (!response.ok) {
              setError((data.error as string | undefined) || "Status konnte nicht geändert werden.");
              return;
            }
            router.refresh();
          } catch {
            setError("Status konnte nicht gespeichert werden. Bitte erneut versuchen.");
          } finally {
            setBusy(false);
          }
        }}
        className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-neutral-700 disabled:opacity-50"
      >
        {busy ? "Speichert…" : label}
      </button>
      {error && <span className="max-w-48 text-xs text-rose-700">{error}</span>}
    </div>
  );
}
