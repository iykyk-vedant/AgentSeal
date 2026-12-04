export const DEFAULT_BILLING_POLICY = Object.freeze({
  currency: 'USD',
  unit: 'cents',
  activeRateCentsPerHour: 20,
  standardAuditCents: 8,
  shutdownCents: 2,
  defaultActiveMinutes: 75,
  maxActiveMinutes: 240,
  dailyLimitCents: 2_000,
  lowBalanceThresholdCents: 100,
});

export interface ReservationEstimate {
  maxActiveMinutes: number;
  monitorReservedCents: number;
  auditReservedCents: number;
  shutdownReservedCents: number;
  reservedCents: number;
}

export function estimateReservation(maxActiveMinutes = DEFAULT_BILLING_POLICY.defaultActiveMinutes): ReservationEstimate {
  if (!Number.isSafeInteger(maxActiveMinutes) || maxActiveMinutes < 1 || maxActiveMinutes > DEFAULT_BILLING_POLICY.maxActiveMinutes) {
    throw new RangeError(`Maximum active time must be an integer from 1 to ${DEFAULT_BILLING_POLICY.maxActiveMinutes} minutes.`);
  }
  const monitorReservedCents = Math.ceil(DEFAULT_BILLING_POLICY.activeRateCentsPerHour * maxActiveMinutes / 60);
  const auditReservedCents = DEFAULT_BILLING_POLICY.standardAuditCents;
  const shutdownReservedCents = DEFAULT_BILLING_POLICY.shutdownCents;
  return {
    maxActiveMinutes,
    monitorReservedCents,
    auditReservedCents,
    shutdownReservedCents,
    reservedCents: monitorReservedCents + auditReservedCents + shutdownReservedCents,
  };
}

export function calculateCharge(input: { actualActiveMinutes: number; auditPerformed: boolean; executionStarted: boolean }): {
  monitoringCents: number;
  auditCents: number;
  shutdownCents: number;
  closeoutCents: number;
  chargeCents: number;
} {
  const { actualActiveMinutes, auditPerformed, executionStarted } = input;
  if (!Number.isSafeInteger(actualActiveMinutes) || actualActiveMinutes < 0 || actualActiveMinutes > DEFAULT_BILLING_POLICY.maxActiveMinutes) {
    throw new RangeError('Measured active time is outside the supported billing range.');
  }
  if (!executionStarted && (actualActiveMinutes !== 0 || auditPerformed)) throw new RangeError('Unstarted work cannot have runtime or audit charges.');
  const monitoringCents = executionStarted ? Math.ceil(DEFAULT_BILLING_POLICY.activeRateCentsPerHour * actualActiveMinutes / 60) : 0;
  const auditCents = auditPerformed ? DEFAULT_BILLING_POLICY.standardAuditCents : 0;
  const shutdownCents = executionStarted ? DEFAULT_BILLING_POLICY.shutdownCents : 0;
  const closeoutCents = auditCents + shutdownCents;
  return { monitoringCents,auditCents,shutdownCents,closeoutCents,chargeCents:monitoringCents+closeoutCents };
}
