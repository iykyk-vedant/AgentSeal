'use client';

import { useCallback, useEffect, useState } from 'react';
import { isValidElement } from 'react';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, RefreshCw, WalletCards } from 'lucide-react';

type Row = Record<string, unknown>;
type History = { quotes: Row[]; swaps: Row[]; providerPayments: Row[]; capital: Row[]; earnedAllocations: Row[]; bridges: Row[] };
type Payload = { history: History; error?: { message?: string } };

const empty: History = { quotes: [], swaps: [], providerPayments: [], capital: [], earnedAllocations: [], bridges: [] };
const money = (value: unknown) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value ?? 0) / 100);
const short = (value: unknown) => typeof value === 'string' && value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-7)}` : String(value ?? '—');
const when = (value: unknown) => typeof value === 'string' ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const cell = (value: unknown): React.ReactNode => value === null || value === undefined ? '—' : isValidElement(value) ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
const deliveryVerified = (row: Row) => Boolean(row.delivery && typeof row.delivery === 'object' && 'delivered' in row.delivery && row.delivery.delivered === true);

function HistoryTable({ title, description, columns, rows, emptyMessage }: { title: string; description: string; columns: Array<{ label: string; value: (row: Row) => unknown }>; rows: Row[]; emptyMessage: string }) {
  return <section className="treasury-panel" aria-label={title}>
    <header className="treasury-panel-heading"><div><h2>{title}</h2><p>{description}</p></div><span className="treasury-count">{rows.length}</span></header>
    {rows.length === 0 ? <p className="treasury-empty">{emptyMessage}</p> : <div className="treasury-table-scroll"><table className="treasury-table"><thead><tr>{columns.map((column) => <th key={column.label} scope="col">{column.label}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={String(row.payment_id ?? row.quote_id ?? row.capital_id ?? row.bridge_id ?? index)}>{columns.map((column) => <td key={column.label}>{cell(column.value(row))}</td>)}</tr>)}</tbody></table></div>}
  </section>;
}

export function TreasuryHistory() {
  const [history, setHistory] = useState<History>(empty);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const response = await fetch('/api/treasury/history', { cache: 'no-store' });
      const payload = await response.json() as Payload;
      if (!response.ok) throw new Error(payload.error?.message ?? 'Treasury history is unavailable.');
      setHistory(payload.history);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Treasury history is unavailable.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const workingCapital = history.capital.filter((row) => row.source === 'prefunded-capital').reduce((sum, row) => sum + Number(row.amount_cents ?? 0), 0);
  const earnedRevenue = history.earnedAllocations.reduce((sum, row) => sum + Number(row.amount_cents ?? 0), 0);
  const providerExpenses = history.providerPayments.reduce((sum, row) => sum + Number(row.amount_cents ?? 0), 0);
  const delivered = history.providerPayments.filter(deliveryVerified).length;

  return <div className="treasury-page">
    <div className="page-heading treasury-heading"><div><p className="treasury-eyebrow">Organization · Treasury</p><h1>Conversion history</h1><p className="page-description">Review saved quotes, confirmed swaps, provider receipts, operating funds, and bridge reconciliation.</p></div><button className="button button-secondary treasury-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={16} aria-hidden="true" className={loading ? 'treasury-spin' : ''}/>{loading ? 'Refreshing' : 'Refresh'}</button></div>
    <div className="treasury-metrics" aria-label="Treasury summary">
      <article><span><WalletCards size={17}/>Working capital</span><strong>{money(workingCapital)}</strong><small>Prefunded operating capital recorded</small></article>
      <article><span><ArrowDownLeft size={17}/>Earned revenue</span><strong>{money(earnedRevenue)}</strong><small>Earned allocations recorded</small></article>
      <article><span><ArrowUpRight size={17}/>Provider expenses</span><strong>{money(providerExpenses)}</strong><small>{delivered} of {history.providerPayments.length} delivery receipts verified</small></article>
      <article><span><ArrowLeftRight size={17}/>Conversions</span><strong>{history.swaps.length}</strong><small>{history.bridges.length} bridge records</small></article>
    </div>
    {error ? <div className="treasury-alert" role="alert"><span>{error}</span><button className="button button-secondary" onClick={() => void load()}>Retry</button></div> : null}
    {loading && history.quotes.length + history.swaps.length + history.providerPayments.length + history.capital.length + history.bridges.length === 0 ? <div className="treasury-loading" aria-busy="true"><span/>Loading treasury history…</div> : null}
    {!loading && !error && history.quotes.length + history.swaps.length + history.providerPayments.length + history.capital.length + history.bridges.length === 0 ? <div className="treasury-empty-state"><WalletCards size={22}/><h2>No treasury activity yet</h2><p>Quotes, swaps, payouts, and bridge records will appear here after they are recorded.</p></div> : null}
    <HistoryTable title="Quotes" description="Trading quotes saved for review." rows={history.quotes} emptyMessage="No quotes recorded." columns={[
      { label: 'Quote', value: (r) => <code>{short(r.quote_id)}</code> }, { label: 'Network', value: (r) => r.chain_id }, { label: 'Pair', value: (r) => <code>{short(r.token_in)} → {short(r.token_out)}</code> }, { label: 'Input', value: (r) => <code>{String(r.amount_in ?? '—')}</code> }, { label: 'Saved', value: (r) => when(r.created_at) },
    ]}/>
    <HistoryTable title="Swaps" description="Confirmed token conversions and transaction receipts." rows={history.swaps} emptyMessage="No confirmed swaps recorded." columns={[
      { label: 'Payment', value: (r) => <code>{short(r.payment_id)}</code> }, { label: 'Network', value: (r) => r.network }, { label: 'Route', value: (r) => r.routing }, { label: 'Funding', value: (r) => r.source }, { label: 'Amount', value: (r) => money(r.amount_cents) }, { label: 'Receipt', value: (r) => <code title={String(r.swap_tx_hash)}>{short(r.swap_tx_hash)}</code> }, { label: 'Time', value: (r) => when(r.created_at) },
    ]}/>
    <HistoryTable title="Provider payouts" description="Provider payment and delivery verifier receipts." rows={history.providerPayments} emptyMessage="No provider payouts recorded." columns={[
      { label: 'Invoice', value: (r) => <code>{short(r.invoice_id)}</code> }, { label: 'Provider', value: (r) => r.provider_id }, { label: 'Funding', value: (r) => r.source }, { label: 'Amount', value: (r) => money(r.amount_cents) }, { label: 'Delivery', value: (r) => <span className={`treasury-status ${deliveryVerified(r) ? 'treasury-status-ok' : 'treasury-status-warn'}`}>{deliveryVerified(r) ? 'Verified' : 'Unverified'}</span> }, { label: 'Receipt', value: (r) => <code title={String(r.tx_hash)}>{short(r.tx_hash)}</code> }, { label: 'Time', value: (r) => when(r.created_at) },
    ]}/>
    <HistoryTable title="Capital and earned allocations" description="Working capital remains distinct from earned revenue." rows={[...history.capital, ...history.earnedAllocations]} emptyMessage="No capital entries recorded." columns={[
      { label: 'Reference', value: (r) => <code>{short(r.capital_id ?? r.allocation_id)}</code> }, { label: 'Classification', value: (r) => r.source === 'earned' || r.allocation_id ? 'Earned revenue' : 'Working capital' }, { label: 'Network', value: (r) => r.network }, { label: 'Asset', value: (r) => r.asset }, { label: 'Amount', value: (r) => money(r.amount_cents) }, { label: 'Time', value: (r) => when(r.created_at) },
    ]}/>
    <HistoryTable title="Bridge records" description="Pending, confirmed, or failed transfers and credited amounts." rows={history.bridges} emptyMessage="No bridge records recorded." columns={[
      { label: 'Bridge', value: (r) => <code>{short(r.bridge_id)}</code> }, { label: 'Route', value: (r) => `${r.source_network} → ${r.destination_network}` }, { label: 'Asset', value: (r) => r.asset }, { label: 'Expected', value: (r) => money(r.expected_amount_cents) }, { label: 'Credited', value: (r) => money(r.destination_credited_cents) }, { label: 'State', value: (r) => <span className="treasury-status">{String(r.status ?? '—')}</span> }, { label: 'Updated', value: (r) => when(r.updated_at) },
    ]}/>
  </div>;
}
