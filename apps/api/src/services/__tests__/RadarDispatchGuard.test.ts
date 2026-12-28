import {describe, expect, it} from 'vitest';
import {canCancelRadarMessage, matchesRadarCampaign, radarExpiryReason, RADAR_EXPIRED, validRadarExpiry} from '../RadarDispatchGuard.js';

const headers = {'X-Radar-Campaign-Id': 'campaign-a', 'X-Radar-Expires-At': '2026-12-28T03:00:00Z'};
const pending = {status: 'PENDING', sentAt: null, messageId: null, headers};

describe('Radar dispatch containment', () => {
  it('expires at the exact boundary and after restart or retry', () => {
    const deadline = Date.parse('2026-12-28T03:00:00Z');
    expect(radarExpiryReason(headers, deadline - 1)).toBeNull();
    expect(radarExpiryReason(headers, deadline)).toBe(RADAR_EXPIRED);
    expect(radarExpiryReason(headers, deadline + 86400000)).toBe(RADAR_EXPIRED);
  });
  it('preserves legacy and transactional messages, rejects invalid deadlines', () => {
    expect(radarExpiryReason({})).toBeNull();
    expect(radarExpiryReason({'X-Radar-Campaign-Id': 'old'})).toBeNull();
    expect(radarExpiryReason({...headers, 'X-Radar-Expires-At': 'invalid'})).toBe('RADAR_INVALID_EXPIRY');
    expect(validRadarExpiry('2026-02-30T00:00:00Z')).toBeNull();
    expect(validRadarExpiry('2026-12-28T03:00:00')).toBeNull();
  });
  it('never cancels another campaign or a sent or in-flight email', () => {
    expect(matchesRadarCampaign(headers, 'campaign-b')).toBe(false);
    expect(canCancelRadarMessage(pending, 'campaign-a')).toBe(true);
    expect(canCancelRadarMessage(pending, 'campaign-b')).toBe(false);
    for (const status of ['SENDING', 'SENT', 'DELIVERED', 'FAILED']) {
      expect(canCancelRadarMessage({...pending, status}, 'campaign-a')).toBe(false);
    }
    expect(canCancelRadarMessage({...pending, messageId: 'ses-id'}, 'campaign-a')).toBe(false);
    expect(canCancelRadarMessage({...pending, sentAt: new Date()}, 'campaign-a')).toBe(false);
  });
});
