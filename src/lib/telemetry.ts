import { desc } from 'drizzle-orm';
import { dbSql, isSqlConfigured } from '../db/index.ts';
import { aiTelemetryLogs } from '../db/schema.ts';

export interface AiTelemetryEvent {
  id?: number;
  feature: 'catalog_parser' | 'whatsapp_admin' | 'executive_inquiry';
  model: string;
  latencyMs: number;
  fallbackUsed: boolean;
  ok: boolean;
  errorSummary?: string;
  createdAt: string;
}

const recentTelemetry: AiTelemetryEvent[] = [];

export function recordAiTelemetry(event: Omit<AiTelemetryEvent, 'createdAt'>): void {
  const entry: AiTelemetryEvent = {
    ...event,
    errorSummary: event.errorSummary ? event.errorSummary.slice(0, 280) : undefined,
    createdAt: new Date().toISOString(),
  };
  recentTelemetry.unshift(entry);
  if (recentTelemetry.length > 200) recentTelemetry.length = 200;

  if (isSqlConfigured()) {
    dbSql
      .insert(aiTelemetryLogs)
      .values({
        feature: entry.feature,
        model: entry.model,
        latencyMs: Math.round(entry.latencyMs),
        fallbackUsed: entry.fallbackUsed,
        ok: entry.ok,
        errorSummary: entry.errorSummary ?? null,
      })
      .catch((err) => {
        console.error('AI telemetry persist failed:', err);
      });
  }
}

export async function listAiTelemetry(limit = 50): Promise<AiTelemetryEvent[]> {
  if (isSqlConfigured()) {
    try {
      const rows = await dbSql
        .select()
        .from(aiTelemetryLogs)
        .orderBy(desc(aiTelemetryLogs.createdAt))
        .limit(limit);
      if (rows.length > 0) {
        return rows.map((r) => ({
          id: r.id,
          feature: r.feature as AiTelemetryEvent['feature'],
          model: r.model,
          latencyMs: r.latencyMs,
          fallbackUsed: r.fallbackUsed,
          ok: r.ok,
          errorSummary: r.errorSummary ?? undefined,
          createdAt: r.createdAt.toISOString(),
        }));
      }
    } catch (err) {
      console.error('AI telemetry read failed:', err);
    }
  }
  return recentTelemetry.slice(0, limit);
}
