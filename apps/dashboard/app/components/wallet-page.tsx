'use client';

import { type FormEvent, useEffect,useState } from 'react';
import { AlertTriangle, RefreshCw, Wallet } from 'lucide-react';
import { AuthenticatedShell } from './authenticated-shell';

interface Receipt {id:string;type:'deposit'|'usage';amountCents:number;createdAt:string;network?:string;asset?:string;transactionId?:string;taskId?:string;outcome?:string}
interface WalletSummary {
  currency:'USD';dataSource:'live'|'fixture';depositedCents:number;consumedCents:number;lifetimeConsumedCents:number;
  reservedCents:number;customerLiabilityCents:number;earnedRevenueCents:number;availableCents:number;
  lowBalanceThresholdCents:number;dailyLimitCents:number;
  estimate:{maxActiveMinutes:number;monitorReservedCents:number;auditReservedCents:number;shutdownReservedCents:number;reservedCents:number;activeRateCentsPerHour:number;auditAndShutdownCents:number};
  receipts:Receipt[];
}

function money(cents:number):string{return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);}
function timestamp(value:string):string{return new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});}

function WalletContent(){
  const [wallet,setWallet]=useState<WalletSummary|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [depositOpen,setDepositOpen]=useState(false);
  const [transactionId,setTransactionId]=useState('');
  const [depositMessage,setDepositMessage]=useState<{kind:'success'|'error';text:string}|null>(null);
  const [depositSubmitting,setDepositSubmitting]=useState(false);
  async function load(){
    setLoading(true);setError('');
    try{
      const response=await fetch('/api/wallet',{cache:'no-store'});
      const payload=await response.json() as {wallet?:WalletSummary;error?:{message?:string}};
      if(!response.ok || !payload.wallet) throw new Error(payload.error?.message??'Wallet data could not be loaded.');
      setWallet(payload.wallet);
    }catch(caught){setError(caught instanceof Error?caught.message:'Wallet data could not be loaded.');}
    finally{setLoading(false);}
  }
  useEffect(()=>{void load();},[]);
  async function verifyDeposit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    setDepositMessage(null);
    setDepositSubmitting(true);
    try{
      const response=await fetch('/api/deposits/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({network:'testnet',transactionId:transactionId.trim()})});
      const payload=await response.json() as {wallet?:WalletSummary;error?:{message?:string}};
      if(!response.ok||!payload.wallet) throw new Error(payload.error?.message??'Receipt verification failed. No credits were added.');
      setWallet(payload.wallet);
      setTransactionId('');
      setDepositMessage({kind:'success',text:'Receipt verified and credited. The balance now reflects the confirmed Testnet payment.'});
    }catch(caught){setDepositMessage({kind:'error',text:caught instanceof Error?caught.message:'Receipt verification failed. No credits were added.'});}
    finally{setDepositSubmitting(false);}
  }
  const low=wallet!==null && wallet.availableCents<=wallet.lowBalanceThresholdCents;
  return <>
    <div className="page-heading"><div><p className="eyebrow">Organization</p><h1>Wallet &amp; Usage</h1><p className="page-description">Customer credits, task reserves, and verified receipts for this organization.</p></div><button className="button button-primary" type="button" aria-expanded={depositOpen} onClick={()=>{setDepositOpen((open)=>!open);setDepositMessage(null);}}><Wallet size={16} aria-hidden="true"/>Add funds</button></div>
    <p id="deposit-unavailable" className="wallet-deposit-note">Testnet receipt verification only. This form checks an existing transaction and never sends a payment. Before paying, confirm the configured token and organization destination with your administrator.</p>
    {wallet?.dataSource==='fixture'&&<p className="wallet-fixture-label" role="note">Fixture wallet data · for visual verification only</p>}
    {error&&<div className="wallet-error" role="alert"><AlertTriangle size={18} aria-hidden="true"/><div><h2>Could not load wallet data</h2><p>{error}</p></div><button className="button button-secondary" onClick={()=>void load()}><RefreshCw size={15} aria-hidden="true"/>Retry</button></div>}
    {loading&&<section className="wallet-summary-grid" aria-label="Loading wallet summary" aria-busy="true"><div className="wallet-summary-card skeleton-card"/><div className="wallet-summary-card skeleton-card"/><div className="wallet-summary-card skeleton-card"/><span className="sr-only">Loading wallet and usage…</span></section>}
    {!loading&&!error&&wallet&&<>
      {low&&<div className="alert alert-warning" role="alert"><AlertTriangle size={18} aria-hidden="true"/><div><h2>Low balance</h2><p>{money(wallet.availableCents)} is available; your configured low-balance threshold is {money(wallet.lowBalanceThresholdCents)}. Task admission requires enough credits for runtime, audit, and shutdown.</p></div></div>}
      <section className="wallet-summary-grid" aria-label="Wallet balance summary">
        <article className="wallet-summary-card wallet-available"><h2>Available credits</h2><strong>{money(wallet.availableCents)}</strong><p>Customer funds available to reserve</p></article>
        <article className="wallet-summary-card"><h2>Reserved</h2><strong>{money(wallet.reservedCents)}</strong><p>Held for active task runtime and closeout</p></article>
        <article className="wallet-summary-card"><h2>Consumed (last 30 days)</h2><strong>{money(wallet.consumedCents)}</strong><p>Settled usage charges in the last 30 days</p></article>
      </section>
      <section className="wallet-details-grid">
        <article className="panel wallet-policy-panel"><div className="wallet-panel-heading"><div><h2>Task limits and estimate</h2><p>Server-side estimates use USD cents and include closeout reserve.</p></div></div><dl className="wallet-policy-list"><div><dt>Active monitoring rate</dt><dd>{money(wallet.estimate.activeRateCentsPerHour)} per hour</dd></div><div><dt>Default maximum runtime</dt><dd>{wallet.estimate.maxActiveMinutes} minutes</dd></div><div><dt>Audit and shutdown reserve</dt><dd>{money(wallet.estimate.auditAndShutdownCents)}</dd></div><div><dt>Default task reserve</dt><dd>{money(wallet.estimate.reservedCents)}</dd></div><div><dt>Organization daily limit</dt><dd>{money(wallet.dailyLimitCents)}</dd></div><div><dt>Customer funds liability</dt><dd>{money(wallet.customerLiabilityCents)}</dd></div><div><dt>Earned usage revenue</dt><dd>{money(wallet.earnedRevenueCents)}</dd></div></dl><p className="wallet-estimate-note">A 75-minute task is estimated at {money(wallet.estimate.monitorReservedCents)} for monitoring plus {money(wallet.estimate.auditAndShutdownCents)} for audit and shutdown, or {money(wallet.estimate.reservedCents)} reserved. Unused credits are released at settlement.</p></article>
        <article className="panel wallet-deposit-panel"><div className="wallet-panel-heading"><div><h2>Deposits</h2><p>Credits are added only from verified provider receipts.</p></div></div><div className="wallet-deposit-empty"><Wallet size={22} aria-hidden="true"/><strong>{wallet.depositedCents===0?'No verified deposits':'Verified deposits'}</strong><p>{wallet.depositedCents===0?'Pending or unverified payments never increase your balance.':'Each confirmed receipt is credited once and appears below.'}</p></div>{depositOpen&&<form id="wallet-deposit-form" className="wallet-deposit-form" onSubmit={(event)=>void verifyDeposit(event)}><p className="eyebrow">Hedera Testnet</p><label htmlFor="deposit-network">Network</label><input id="deposit-network" value="Testnet" readOnly/><label htmlFor="deposit-transaction-id">Mirror Node transaction ID</label><input id="deposit-transaction-id" autoComplete="off" required maxLength={200} value={transactionId} onChange={(event)=>setTransactionId(event.target.value)} placeholder="0.0.123@seconds.nanos"/><p className="wallet-deposit-note">Only a successful receipt with the configured HTS token, exact organization recipient, and whole-cent amount is credited.</p><button className="button button-primary" type="submit" disabled={depositSubmitting||transactionId.trim().length===0}>{depositSubmitting?'Verifying…':'Verify Testnet receipt'}</button>{depositMessage&&<p role={depositMessage.kind==='success'?'status':'alert'} className={depositMessage.kind==='success'?'wallet-deposit-success':'wallet-deposit-error'}>{depositMessage.text}</p>}</form>}</article>
      </section>
      <section className="panel wallet-receipts-panel"><div className="wallet-panel-heading"><div><h2>Recent receipts</h2><p>Customer wallet history · liability and earned charges are reported separately.</p></div><span className="wallet-history-count">{wallet.receipts.length} entries</span></div>{wallet.receipts.length===0?<div className="wallet-receipts-empty">No verified deposits or settled usage charges yet.</div>:<div className="wallet-table-scroll" role="region" aria-label="Wallet receipts" tabIndex={0}><table className="wallet-table"><thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Details</th><th scope="col">Amount</th></tr></thead><tbody>{wallet.receipts.map((receipt)=><tr key={receipt.id}><td>{timestamp(receipt.createdAt)}</td><td><span className={`wallet-receipt-type ${receipt.type==='deposit'?'receipt-deposit':'receipt-usage'}`}>{receipt.type==='deposit'?'Verified deposit':'Usage charge'}</span></td><td>{receipt.type==='deposit'?<span className="wallet-receipt-id">{receipt.network} · {receipt.asset} · {receipt.transactionId}</span>:<span className="wallet-receipt-id">Task {receipt.taskId?.slice(0,12)??'—'} · {receipt.outcome?.toLowerCase()??'settled'}</span>}</td><td className={receipt.type==='deposit'?'wallet-credit-amount':'wallet-charge-amount'}>{receipt.type==='deposit'?'+':'−'}{money(receipt.amountCents)}</td></tr>)}</tbody></table></div>}</section>
      <p className="wallet-liability-note">Unused customer credits remain a customer liability. A reservation changes available funds, not earned revenue. Usage becomes earned only when the trusted task runner settles a completed or stopped task.</p>
    </>}
  </>;
}

export function WalletPage(){return <AuthenticatedShell><WalletContent/></AuthenticatedShell>;}
