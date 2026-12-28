// Local early warning thresholds. SES uses a representative volume, not a fixed day.
export const MARE_MARIA_PROJECT_ID = '0a4f5666-edf1-4112-84e2-c55ef824dd19';
export function evaluateBouncePolicy(hardBounces: number, accepted: number) {
  const sample = Math.max(20, accepted);
  return {rate: hardBounces / sample, pause: hardBounces >= 2 && hardBounces / sample >= 0.02};
}
