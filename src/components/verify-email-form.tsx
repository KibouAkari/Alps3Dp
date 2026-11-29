"use client";

import { useState } from "react";

export function VerifyEmailForm({ token }: { token: string }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-5">
      <button
        type="button"
        disabled={!token || busy}
        onClick={async () => {
          setBusy(true);
          const response = await fetch("/api/auth/verify-email", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
          }).catch(() => null);
          const result = response ? await response.json().catch(() => ({})) : {};
          setMessage(response?.ok ? "Deine E-Mail-Adresse wurde bestätigt." : result.error || "Bestätigung fehlgeschlagen.");
          setBusy(false);
        }}
        className="rounded-lg bg-neutral-900 px-4 py-2 font-semibold text-white disabled:opacity-50"
      >
        {busy ? "Wird bestätigt …" : "E-Mail-Adresse bestätigen"}
      </button>
      {message && <p className="mt-3 text-sm text-slate-700" role="status">{message}</p>}
    </div>
  );
}
