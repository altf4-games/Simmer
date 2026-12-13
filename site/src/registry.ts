import data from '../../registry/providers.yml';

/** The same registry file the CLI ships, read at build time. Nothing on the page is retyped. */
interface Model {
  id: string;
  limits?: { rpm?: number; rpd?: number; tpm?: number; tpd?: number };
}
interface Provider {
  id: string;
  name: string;
  kind: 'free_api' | 'paid_api' | 'agent_subscription';
  routable?: boolean;
  scope: string;
  verified: { date: string; confidence: string };
  data_terms?: { trains_on_inputs?: string };
  reset?: Record<string, string>;
  notes?: string;
  models?: Model[];
}

export interface Row {
  name: string;
  models: number;
  daily: string;
  resetIst: string;
  trains: string;
  verified: string;
  routed: boolean;
}

const fmt = (n: number) => n.toLocaleString('en-IN');

/** Local time in Asia/Kolkata at which midnight in `tz` falls today. */
function midnightInIst(tz: string): string {
  const now = new Date();
  const parts = (zone: string) => {
    const f = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    });
    const [h, m] = f.format(now).split(':').map(Number);
    return h! * 60 + m!;
  };
  const diff = (parts('Asia/Kolkata') - parts(tz) + 24 * 60) % (24 * 60);
  return `${String(Math.floor(diff / 60)).padStart(2, '0')}:${String(diff % 60).padStart(2, '0')} IST`;
}

function reset(p: Provider): string {
  const rule = p.reset?.rpd ?? p.reset?.tpd ?? p.reset?.neurons_per_day ?? '';
  if (rule.startsWith('fixed_daily:')) return midnightInIst(rule.slice('fixed_daily:'.length));
  if (rule.startsWith('rolling')) return 'rolling window, not a fixed time';
  if (rule === 'one_time') return 'never: trial credit';
  if (rule.startsWith('monthly')) return 'monthly';
  return 'not published';
}

function daily(p: Provider): string {
  const models = p.models ?? [];
  const m = models.find((x) => x.limits?.rpd || x.limits?.tpd)?.limits;
  if (!m) return 'learned from the first 429';
  const bits: string[] = [];
  if (m.rpd) bits.push(`${fmt(m.rpd)} requests`);
  if (m.tpd) bits.push(`${fmt(m.tpd)} tokens`);
  return `${bits.join(', ')} a day${models.length > 1 ? ', per model' : ''}`;
}

const trainsText: Record<string, string> = {
  yes: 'may train on it',
  no: 'no',
  no_without_permission: 'not without permission',
  depends_on_settings: 'depends on settings',
};

export const REGISTRY = data as Provider[];

export const FREE_ROWS: Row[] = REGISTRY.filter((p) => p.kind === 'free_api').map((p) => ({
  name: p.name,
  models: p.models?.length ?? 0,
  daily: daily(p),
  resetIst: reset(p),
  trains: trainsText[p.data_terms?.trains_on_inputs ?? ''] ?? 'unknown',
  verified: `${p.verified.date}, ${p.verified.confidence}`,
  routed: p.routable !== false,
}));
