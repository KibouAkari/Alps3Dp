import "server-only";

type AnalyticsRow = Record<string, string | number | null>;
type AnalyticsResponse = { data?: AnalyticsRow[] | { pageviews?: number; visitors?: number } };

export type VercelAnalyticsSummary =
  | { configured: false; message: string }
  | {
      configured: true;
      since: string;
      until: string;
      pageviews: number;
      visitors: number;
      daily: Array<{ day: string; pageviews: number; visitors: number }>;
      topPages: Array<{ label: string; pageviews: number; visitors: number }>;
      referrers: Array<{ label: string; pageviews: number; visitors: number }>;
      events: Array<{ label: string; count: number; visitors: number }>;
    };

function rowsOf(response: AnalyticsResponse): AnalyticsRow[] {
  return Array.isArray(response.data) ? response.data : [];
}

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export async function getVercelAnalytics(days = 30): Promise<VercelAnalyticsSummary> {
  const token = process.env.VERCEL_ANALYTICS_TOKEN?.trim();
  const projectId = process.env.VERCEL_ANALYTICS_PROJECT_ID?.trim();
  const teamId = process.env.VERCEL_ANALYTICS_TEAM_ID?.trim();

  if (!token || !projectId || !teamId) {
    return {
      configured: false,
      message: "Für die eingebetteten Kennzahlen fehlen VERCEL_ANALYTICS_TOKEN, VERCEL_ANALYTICS_PROJECT_ID oder VERCEL_ANALYTICS_TEAM_ID.",
    };
  }

  const untilDate = new Date();
  const sinceDate = new Date(untilDate);
  sinceDate.setUTCDate(sinceDate.getUTCDate() - Math.max(1, days - 1));
  const since = sinceDate.toISOString().slice(0, 10);
  const until = untilDate.toISOString().slice(0, 10);
  const baseParams = new URLSearchParams({ projectId, teamId });
  baseParams.set("since", since);
  baseParams.set("until", until);

  const query = async (dataset: "visits" | "events", groupBy?: string, limit = 10) => {
    const url = new URL(`https://api.vercel.com/v1/query/web-analytics/${dataset}/${groupBy ? "aggregate" : "count"}`);
    for (const [key, value] of baseParams) url.searchParams.set(key, value);
    if (groupBy) url.searchParams.set("by", groupBy);
    if (groupBy) url.searchParams.set("limit", String(limit));

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      next: { revalidate: 300 },
    });
    if (!response.ok) throw new Error("Vercel Analytics query failed");
    return (await response.json()) as AnalyticsResponse;
  };

  try {
    const [totalsResponse, dailyResponse, pagesResponse, referrersResponse, eventsResponse] = await Promise.all([
      query("visits"),
      query("visits", "day", 31),
      query("visits", "requestPath", 5),
      query("visits", "referrerHostname", 5),
      query("events", "eventName", 8),
    ]);

    const totals = totalsResponse.data && !Array.isArray(totalsResponse.data) ? totalsResponse.data : {};
    return {
      configured: true,
      since,
      until,
      pageviews: countOf(totals.pageviews),
      visitors: countOf(totals.visitors),
      daily: rowsOf(dailyResponse).map((row) => ({
        day: String(row.timestamp || "").slice(0, 10),
        pageviews: countOf(row.pageviews),
        visitors: countOf(row.visitors),
      })),
      topPages: rowsOf(pagesResponse).map((row) => ({
        label: String(row.requestPath || "(unknown)"),
        pageviews: countOf(row.pageviews),
        visitors: countOf(row.visitors),
      })),
      referrers: rowsOf(referrersResponse).map((row) => ({
        label: String(row.referrerHostname || "Direkt / unbekannt"),
        pageviews: countOf(row.pageviews),
        visitors: countOf(row.visitors),
      })),
      events: rowsOf(eventsResponse).map((row) => ({
        label: String(row.eventName || "Unbenannt"),
        count: countOf(row.count),
        visitors: countOf(row.visitors),
      })),
    };
  } catch {
    return {
      configured: false,
      message: "Vercel Analytics konnte nicht abgefragt werden. Prüfe Token, Projekt-ID und API-Berechtigung.",
    };
  }
}
