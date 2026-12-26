import type {LimitBucket, LimitWindow} from './types.ts';
import {text as t} from './language.ts';

interface RawWindow { utilization?: number; resets_at?: string; display_name?: string }
interface RawLimits {
  rate_limits_available?: boolean;
  rate_limits?: Record<string, RawWindow | undefined> & {model_scoped?: RawWindow[]};
}

function limitWindow(v: RawWindow | undefined, minutes: number): LimitWindow | null {
  if (!v || typeof v.utilization !== 'number' || !Number.isFinite(v.utilization)) return null;
  const resets = typeof v.resets_at === 'string' ? Date.parse(v.resets_at) : NaN;
  return {usedPercent: Math.max(0, Math.min(100, v.utilization)), windowDurationMins: minutes, resetsAt: Number.isFinite(resets) ? resets / 1000 : null};
}

export function claudeLimits(raw: RawLimits) {
  const buckets: Record<string, LimitBucket> = {};
  if (raw.rate_limits_available && raw.rate_limits) {
    const r = raw.rate_limits;
    buckets.claude = {limitName: 'Claude', primary: limitWindow(r.five_hour, 300), secondary: limitWindow(r.seven_day, 10080)};
    for (const [key, name] of [['seven_day_opus', 'Opus'], ['seven_day_sonnet', 'Sonnet'], ['seven_day_oauth_apps', t('Connected apps', '연결 앱')]] as const) {
      const w = limitWindow(r[key], 10080);
      if (w) buckets[key] = {limitName: name, primary: w};
    }
    for (const [i, v] of (r.model_scoped || []).entries()) {
      const w = limitWindow(v, 10080);
      if (w) buckets[`model-${i}`] = {limitName: v.display_name || t('Model', '모델'), primary: w};
    }
  }
  return {provider: 'claude', available: !!raw.rate_limits_available, rateLimitsByLimitId: buckets, checkedAt: new Date().toISOString(), source: 'claude-code-usage'};
}
