"use client";

import Link from "next/link";
import { useEffect } from "react";

import { consumeGuestCartOrder, type GuestCartItem } from "@/lib/guest-cart";

type PaymentResultProps = {
  variant: "success" | "failed" | "pending";
  orderId?: string;
  guestCartId?: string;
  orderedItems?: GuestCartItem[];
};

export function PaymentResult({ variant, orderId, guestCartId, orderedItems = [] }: PaymentResultProps) {
  const isSuccess = variant === "success";

  useEffect(() => {
    if (isSuccess && orderId && guestCartId) {
      consumeGuestCartOrder(orderId, guestCartId, orderedItems);
      return;
    }
    if (variant !== "failed") return;

    const cancelOrderId = new URLSearchParams(window.location.search).get("order");
    if (!cancelOrderId) return;

    void fetch("/api/checkout/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId: cancelOrderId }),
    }).catch(() => undefined);
  }, [guestCartId, isSuccess, orderId, orderedItems, variant]);

  return (
    <main className="mx-auto flex min-h-[calc(100vh-12rem)] max-w-3xl items-center justify-center py-10">
      <section className={`payment-result ${isSuccess ? "payment-result-success" : "payment-result-failed"}`}>
        <div className="payment-result-mark" aria-hidden="true">
          {isSuccess ? <span className="payment-check">✓</span> : <span className="payment-cross">×</span>}
        </div>
        <p className="mt-7 text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">
          Alps3Dp Bestellung
        </p>
        <h1 className="payment-result-title mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
          {isSuccess ? "Zahlung erfolgreich" : variant === "pending" ? "Zahlung wird bestätigt" : "Zahlung nicht abgeschlossen"}
        </h1>
        <p className="mx-auto mt-4 max-w-lg text-base leading-7 text-slate-600">
          {isSuccess
            ? "Danke für deine Bestellung. Wir haben die Zahlung erhalten und senden dir die Bestätigung per E-Mail."
            : variant === "pending"
              ? "Deine Zahlung ist noch in Bearbeitung. Bitte aktualisiere die Seite in Kürze oder prüfe deine E-Mail."
            : "Die Zahlung wurde abgebrochen oder konnte nicht abgeschlossen werden. Deine Bestellung ist noch nicht bezahlt."}
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          {isSuccess ? (
            <Link href="/" className="press rounded-lg bg-neutral-900 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-neutral-700">
              Weiter einkaufen
            </Link>
          ) : (
            <Link href="/checkout" className="press rounded-lg bg-neutral-900 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-neutral-700">
              Erneut versuchen
            </Link>
          )}
          <Link href={isSuccess ? "/account" : "/cart"} className="rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            {isSuccess ? "Zum Konto" : "Warenkorb prüfen"}
          </Link>
        </div>
        <p className="mt-8 text-xs text-slate-400">Bei Fragen hilft dir unser Support gerne weiter.</p>
      </section>
    </main>
  );
}
