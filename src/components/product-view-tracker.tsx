"use client";

import { useEffect, useRef } from "react";
import { track } from "@vercel/analytics";

export function ProductViewTracker({ productId }: { productId: string }) {
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    track("product_view");
    void fetch(`/api/products/${encodeURIComponent(productId)}/view`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      keepalive: true,
    }).catch(() => undefined);
  }, [productId]);

  return null;
}
