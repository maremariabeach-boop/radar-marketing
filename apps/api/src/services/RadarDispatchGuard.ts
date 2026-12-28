export const RADAR_CANCELLED = 'RADAR_CAMPAIGN_CANCELLED';
export const RADAR_EXPIRED = 'RADAR_CAMPAIGN_EXPIRED';

export function radarHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return undefined;
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return typeof entry?.[1] === 'string' ? entry[1] : undefined;
}

export function validRadarExpiry(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  const date = value.slice(0, 10);
  const day = new Date(date + 'T00:00:00Z');
  return Number.isFinite(time) && Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date
    ? time : null;
}

export function radarExpiryReason(headers: unknown, now = Date.now()): string | null {
  const campaign = radarHeader(headers, 'X-Radar-Campaign-Id');
  const expiry = radarHeader(headers, 'X-Radar-Expires-At');
  if (!campaign || expiry === undefined) return null;
  const time = validRadarExpiry(expiry);
  if (time === null) return 'RADAR_INVALID_EXPIRY';
  return now >= time ? RADAR_EXPIRED : null;
}

export function matchesRadarCampaign(headers: unknown, campaignId: string): boolean {
  return Boolean(campaignId && radarHeader(headers, 'X-Radar-Campaign-Id') === campaignId);
}

export function canCancelRadarMessage(row: {
  status: string; sentAt: Date | null; messageId: string | null; headers: unknown;
}, campaignId: string): boolean {
  return matchesRadarCampaign(row.headers, campaignId) && row.status === 'PENDING'
    && row.sentAt === null && row.messageId === null;
}
