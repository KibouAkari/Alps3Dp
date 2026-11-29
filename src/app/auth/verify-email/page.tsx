import { VerifyEmailForm } from "@/components/verify-email-form";

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <main className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="text-2xl font-bold text-slate-900">E-Mail bestätigen</h1>
      <p className="mt-2 text-sm text-slate-600">Bestätige die Adresse erst, wenn du diese Aktion selbst gestartet hast.</p>
      <VerifyEmailForm token={token || ""} />
    </main>
  );
}
