"use client";

import { useEffect, useRef } from "react";
import { track } from "@vercel/analytics";

export function ProductViewTracker() {
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    track("product_view");
  }, []);

  return null;
}
