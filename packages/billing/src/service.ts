import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { calculateCharge, DEFAULT_BILLING_POLICY, estimateReservation } from './pricing.js';

export class BillingError extends Error {
  constructor(public readonly statusCode:number,public readonly code:string,message:string){super(message);this.name='BillingError';}
}

export interface VerifiedDeposit {
  network: string;
  asset: string;
  transactionId: string;
  recipient: string;
  payerAccount: string;
  amountCents: number;
  verifiedAt: string | Date;
}

function numberValue(value: unknown): number { return Number(value ?? 0); }
function isSafePositiveInteger(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) > 0; }
function eventId(): string { return randomUUID(); }

export async function recordVerifiedDeposit(tenantId: string, receipt: VerifiedDeposit, pool: Pool): Promise<{ deposit: Record<string, unknown>; duplicate: boolean }> {
  if (!receipt || typeof receipt.network !== 'string' || typeof receipt.asset !== 'string'
      || typeof receipt.transactionId !== 'string' || typeof receipt.recipient !== 'string'
      || typeof receipt.payerAccount !== 'string' || !/^(?:\d+\.){2}\d+$/.test(receipt.payerAccount)
      || !isSafePositiveInteger(receipt.amountCents) || receipt.amountCents > 100_000_000
      || (typeof receipt.verifiedAt !== 'string' && !(receipt.verifiedAt instanceof Date))) {
    throw new BillingError(502,'invalid_deposit_receipt','The payment verifier returned an invalid receipt.');
  }
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM agentseal.tenants WHERE id=$1 FOR UPDATE',[tenantId]);
    const existing=await client.query('SELECT id,tenant_id,network,asset,transaction_id,recipient,payer_account_id,amount_cents,verified_at FROM agentseal.credit_deposits WHERE network=$1 AND transaction_id=$2',[receipt.network,receipt.transactionId]);
    if(existing.rows.length){
      const row=existing.rows[0] as Record<string,unknown>;
      if(row.tenant_id!==tenantId || row.asset!==receipt.asset || row.recipient!==receipt.recipient || row.payer_account_id!==receipt.payerAccount || numberValue(row.amount_cents)!==receipt.amountCents){
        throw new BillingError(409,'receipt_already_credited','This verified payment receipt has already been credited or does not match its original verification.');
      }
      await client.query('COMMIT');
      return {deposit:{id:row.id,network:row.network,asset:row.asset,transactionId:row.transaction_id,recipient:row.recipient,payerAccount:row.payer_account_id,amountCents:numberValue(row.amount_cents),verifiedAt:row.verified_at},duplicate:true};
    }
    const id=eventId();
    const inserted=await client.query(
      `INSERT INTO agentseal.credit_deposits(id,tenant_id,network,asset,transaction_id,recipient,payer_account_id,amount_cents,verified_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,network,asset,transaction_id,recipient,payer_account_id,amount_cents,verified_at`,
      [id,tenantId,receipt.network,receipt.asset,receipt.transactionId,receipt.recipient,receipt.payerAccount,receipt.amountCents,receipt.verifiedAt],
    );
    await client.query(
      `INSERT INTO agentseal.credit_ledger_entries(id,tenant_id,entry_type,amount_cents,deposit_id)
       VALUES($1,$2,'DEPOSIT',$3,$4)`,[eventId(),tenantId,receipt.amountCents,id],
    );
    await client.query(
      `INSERT INTO agentseal.audit_events(id,tenant_id,entity_type,entity_id,event_type,payload)
       VALUES($1,$2,'deposit',$3,'billing.deposit_verified',$4::jsonb)`,
      [eventId(),tenantId,id,JSON.stringify({network:receipt.network,asset:receipt.asset,payerAccount:receipt.payerAccount,amountCents:receipt.amountCents})],
    );
    await client.query(
      `INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload)
       VALUES($1,$2,'wallet',$3,'billing.deposit_verified',$4::jsonb)`,
      [eventId(),tenantId,id,JSON.stringify({depositId:id,payerAccount:receipt.payerAccount,amountCents:receipt.amountCents})],
    );
    await client.query('COMMIT');
    const row=inserted.rows[0] as Record<string,unknown>;
    return {deposit:{id:row.id,network:row.network,asset:row.asset,transactionId:row.transaction_id,recipient:row.recipient,payerAccount:row.payer_account_id,amountCents:numberValue(row.amount_cents),verifiedAt:row.verified_at},duplicate:false};
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export async function reserveTaskCredits(client: PoolClient, input: { tenantId:string; taskId:string }): Promise<{ reservationId:string; estimate:ReturnType<typeof estimateReservation>; availableCents:number; reservedCents:number }> {
  const tenant=await client.query('SELECT id FROM agentseal.tenants WHERE id=$1 FOR UPDATE',[input.tenantId]);
  if(!tenant.rows.length) throw new BillingError(404,'not_found','The requested resource was not found.');
  const estimate=estimateReservation();
  const entries=await client.query(`SELECT COALESCE(sum(amount_cents) FILTER(WHERE entry_type='DEPOSIT'),0) AS deposited,
                         COALESCE(sum(amount_cents) FILTER(WHERE entry_type='USAGE_CHARGE'),0) AS consumed
                    FROM agentseal.credit_ledger_entries WHERE tenant_id=$1`,[input.tenantId]);
  const active=await client.query("SELECT COALESCE(sum(reserved_cents),0) AS reserved FROM agentseal.credit_reservations WHERE tenant_id=$1 AND status='ACTIVE'",[input.tenantId]);
  const daily=await client.query(`SELECT
      COALESCE((SELECT sum(amount_cents) FROM agentseal.credit_ledger_entries WHERE tenant_id=$1 AND entry_type='USAGE_CHARGE' AND created_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),0)
      + COALESCE((SELECT sum(reserved_cents) FROM agentseal.credit_reservations WHERE tenant_id=$1 AND status='ACTIVE' AND created_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),0) AS daily_spend`,[input.tenantId]);
  const deposited=numberValue(entries.rows[0]?.deposited);
  const consumed=numberValue(entries.rows[0]?.consumed);
  const reserved=numberValue(active.rows[0]?.reserved);
  const liability=deposited-consumed;
  if(liability-reserved<estimate.reservedCents) throw new BillingError(402,'insufficient_credits','Available credits do not cover the task and its required audit and shutdown reserve.');
  if(numberValue(daily.rows[0]?.daily_spend)+estimate.reservedCents>DEFAULT_BILLING_POLICY.dailyLimitCents) throw new BillingError(429,'daily_limit_exceeded','The organization daily task spending limit has been reached.');
  const reservationId=eventId();
  await client.query(
    `INSERT INTO agentseal.credit_reservations(id,tenant_id,task_id,max_active_minutes,monitor_reserved_cents,audit_reserved_cents,shutdown_reserved_cents,reserved_cents)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [reservationId,input.tenantId,input.taskId,estimate.maxActiveMinutes,estimate.monitorReservedCents,estimate.auditReservedCents,estimate.shutdownReservedCents,estimate.reservedCents],
  );
  return {reservationId,estimate,availableCents:liability-reserved-estimate.reservedCents,reservedCents:reserved+estimate.reservedCents};
}

export async function settleTaskReservation(input: { tenantId:string; taskId:string; actualActiveMinutes:number; auditPerformed:boolean; executionStarted:boolean; outcome:'COMPLETED'|'FAILED'|'CANCELLED' }, pool:Pool): Promise<Record<string,unknown>> {
  if(!Number.isSafeInteger(input.actualActiveMinutes) || input.actualActiveMinutes<0 || typeof input.auditPerformed!=='boolean' || typeof input.executionStarted!=='boolean'
      || !['COMPLETED','FAILED','CANCELLED'].includes(input.outcome)) throw new BillingError(400,'invalid_settlement','The settlement details are invalid.');
  if(input.outcome==='COMPLETED' && !input.auditPerformed) throw new BillingError(409,'audit_reserve_required','Completed work cannot settle without its reserved standard audit.');
  const charge=calculateCharge(input);
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM agentseal.tenants WHERE id=$1 FOR UPDATE',[input.tenantId]);
    const result=await client.query('SELECT * FROM agentseal.credit_reservations WHERE tenant_id=$1 AND task_id=$2 FOR UPDATE',[input.tenantId,input.taskId]);
    if(!result.rows.length) throw new BillingError(404,'reservation_not_found','The task has no credit reservation.');
    const row=result.rows[0] as Record<string,unknown>;
    if(row.status!=='ACTIVE'){
      const same=numberValue(row.actual_active_minutes)===input.actualActiveMinutes && row.audit_performed===input.auditPerformed && row.execution_started===input.executionStarted && row.outcome===input.outcome;
      if(!same) throw new BillingError(409,'settlement_conflict','The reservation was already settled using different metering data.');
      await client.query('COMMIT');
      return {reservationId:row.id,taskId:row.task_id,outcome:row.outcome,monitoringCents:charge.monitoringCents,closeoutCents:charge.closeoutCents,chargeCents:numberValue(row.charged_cents),releasedCents:numberValue(row.released_cents),idempotent:true};
    }
    if(input.actualActiveMinutes>numberValue(row.max_active_minutes)) throw new BillingError(409,'runtime_limit_exceeded','Measured runtime exceeds the task’s funded maximum.');
    if(charge.chargeCents>numberValue(row.reserved_cents)) throw new BillingError(409,'reservation_exceeded','The charge exceeds the funded reservation.');
    const releasedCents=numberValue(row.reserved_cents)-charge.chargeCents;
    await client.query(
      `UPDATE agentseal.credit_reservations SET status=$2,outcome=$3,actual_active_minutes=$4,audit_performed=$5,execution_started=$6,charged_cents=$7,released_cents=$8,closed_at=now()
        WHERE id=$1`,
      [row.id,charge.chargeCents?'SETTLED':'RELEASED',input.outcome,input.actualActiveMinutes,input.auditPerformed,input.executionStarted,charge.chargeCents,releasedCents],
    );
    if(charge.chargeCents>0) await client.query(
      `INSERT INTO agentseal.credit_ledger_entries(id,tenant_id,entry_type,amount_cents,reservation_id)
       VALUES($1,$2,'USAGE_CHARGE',$3,$4)`,[eventId(),input.tenantId,charge.chargeCents,row.id],
    );
    const payload=JSON.stringify({taskId:input.taskId,reservationId:row.id,outcome:input.outcome,chargedCents:charge.chargeCents,releasedCents});
    await client.query(`INSERT INTO agentseal.audit_events(id,tenant_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,'reservation',$3,'billing.usage_settled',$4::jsonb)`,[eventId(),input.tenantId,row.id,payload]);
    await client.query(`INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'task',$3,'billing.usage_settled',$4::jsonb)`,[eventId(),input.tenantId,input.taskId,payload]);
    await client.query('COMMIT');
    return {reservationId:row.id,taskId:row.task_id,outcome:input.outcome,monitoringCents:charge.monitoringCents,auditCents:charge.auditCents,shutdownCents:charge.shutdownCents,closeoutCents:charge.closeoutCents,chargeCents:charge.chargeCents,releasedCents,idempotent:false};
  } catch(error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

export async function getWalletSummary(tenantId:string,pool:Pool): Promise<Record<string,unknown>> {
  const [totals,reservations,usage]=await Promise.all([
    pool.query(`SELECT
      COALESCE(sum(amount_cents) FILTER(WHERE entry_type='DEPOSIT'),0) AS deposited,
      COALESCE(sum(amount_cents) FILTER(WHERE entry_type='USAGE_CHARGE'),0) AS consumed,
      COALESCE(sum(amount_cents) FILTER(WHERE entry_type='USAGE_CHARGE' AND created_at>=now()-interval '30 days'),0) AS consumed_30d
      FROM agentseal.credit_ledger_entries WHERE tenant_id=$1`,[tenantId]),
    pool.query("SELECT COALESCE(sum(reserved_cents),0) AS reserved FROM agentseal.credit_reservations WHERE tenant_id=$1 AND status='ACTIVE'",[tenantId]),
    pool.query(`SELECT e.id,e.entry_type,e.amount_cents,e.created_at,d.network,d.asset,d.transaction_id,d.payer_account_id,r.task_id,r.outcome
      FROM agentseal.credit_ledger_entries e
      LEFT JOIN agentseal.credit_deposits d ON d.id=e.deposit_id
      LEFT JOIN agentseal.credit_reservations r ON r.id=e.reservation_id
      WHERE e.tenant_id=$1 ORDER BY e.created_at DESC,e.id DESC LIMIT 100`,[tenantId]),
  ]);
  const deposited=numberValue(totals.rows[0]?.deposited), consumed=numberValue(totals.rows[0]?.consumed), reserved=numberValue(reservations.rows[0]?.reserved);
  const liability=deposited-consumed;
  return {
    currency:DEFAULT_BILLING_POLICY.currency,
    unit:DEFAULT_BILLING_POLICY.unit,
    dataSource:'live',
    depositedCents:deposited,
    consumedCents:numberValue(totals.rows[0]?.consumed_30d),
    lifetimeConsumedCents:consumed,
    reservedCents:reserved,
    customerLiabilityCents:liability,
    earnedRevenueCents:consumed,
    availableCents:liability-reserved,
    lowBalanceThresholdCents:DEFAULT_BILLING_POLICY.lowBalanceThresholdCents,
    dailyLimitCents:DEFAULT_BILLING_POLICY.dailyLimitCents,
    estimate:{...estimateReservation(),activeRateCentsPerHour:DEFAULT_BILLING_POLICY.activeRateCentsPerHour,auditAndShutdownCents:DEFAULT_BILLING_POLICY.standardAuditCents+DEFAULT_BILLING_POLICY.shutdownCents},
    receipts:usage.rows.map((row:Record<string,unknown>)=>({id:row.id,type:row.entry_type==='DEPOSIT'?'deposit':'usage',amountCents:numberValue(row.amount_cents),createdAt:row.created_at,...(row.network?{network:row.network,asset:row.asset,transactionId:row.transaction_id,payerAccount:row.payer_account_id}:{}),...(row.task_id?{taskId:row.task_id,outcome:row.outcome}:{})})),
  };
}

export const billingDefaults=DEFAULT_BILLING_POLICY;
