'use client';

import Link from 'next/link';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';

interface EconomicsDeposit {
  id: string;
  network: string;
  asset: string;
  transactionId: string;
  recipient: string;
  amountCents: number;
  verifiedAt: string;
  hashScanUrl: string;
}

interface WorkingCapitalEntry {
  id: string;
  referenceId: string;
  network: string;
  asset: string;
  amountCents: number;
  sourceLabel: string;
  notes?: string | null;
  createdAt: string;
}

interface OperatingExpense {
  id: string;
  paymentId: string;
  network: string;
  asset: string;
  observerAccountId: string;
  recipientAccountId: string;
  providerId: string;
  purpose: string;
  fundingSource: 'earned' | 'working-capital';
  amountAtomic: string;
  amountCents: number;
  feeCents: number;
  transactionId: string;
  hashScanUrl: string;
  status: string;
  deliveryStatus: string;
  deliveryId?: string | null;
  createdAt: string;
}

interface EconomicCommitment {
  id: string;
  commitmentType: string;
  referenceId: string;
  commitmentDigest: string;
  network: string;
  topicId: string;
  topicSequence: number;
  consensusTimestamp: string;
  transactionId: string;
  hashScanUrl: string;
  verificationState: string;
  createdAt: string;
}

interface EconomicsSnapshot {
  dataSource: 'live' | 'fixture';
  network: 'testnet' | 'mainnet';
  observerAccountId: string | null;
  treasuryAccountId: string | null;
  signerConfigured: boolean;
  hcsConfigured: boolean;
  hcsTopicId: string | null;
  policySummary: {
    allowedRecipients: string[];
    allowedAssets: string[];
    perTxCapCents: number;
    dailyBudgetCapCents: number;
    dailySpentCents: number;
  } | null;
  summary: {
    depositedCents: number;
    earnedRevenueCents: number;
    customerLiabilityCents: number;
    activeReservedCents: number;
    availableCustomerCreditsCents: number;
    workingCapitalFundedCents: number;
    workingCapitalSpentCents: number;
    remainingWorkingCapitalCents: number;
    earnedFundedExpensesCents: number;
    directProviderExpensesCents: number;
    totalFeesCents: number;
    contributionCents: number;
    remainingEarnedAllocationCents: number;
    dailySpentCents: number;
    dailyBudgetCapCents: number;
    perTxCapCents: number;
  };
  reconciliation: {
    invariants: {
      reconciled: boolean;
      noLiabilityCommingling: boolean;
      nonNegativeBalances: boolean;
    };
  };
  deposits: EconomicsDeposit[];
  workingCapitalEntries: WorkingCapitalEntry[];
  expenses: OperatingExpense[];
  commitments: EconomicCommitment[];
}

function money(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

function formatTimestamp(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function isOperatorRole(roles: string[]): boolean {
  return roles.some((role) => role === 'owner' || role === 'admin' || role === 'operator');
}

function accountHashScanUrl(network: 'testnet' | 'mainnet', accountId: string): string {
  return `https://hashscan.io/${network}/account/${encodeURIComponent(accountId)}`;
}

export function AdminEconomics() {
  const [economics, setEconomics] = useState<EconomicsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [deniedMessage, setDeniedMessage] = useState('');
  const [error, setError] = useState('');

  const [paymentId, setPaymentId] = useState('');
  const [recipient, setRecipient] = useState('');
  const [asset, setAsset] = useState('HBAR');
  const [amountAtomic, setAmountAtomic] = useState('');
  const [amountCents, setAmountCents] = useState('');
  const [fundingSource, setFundingSource] = useState<'earned' | 'working-capital'>('earned');
  const [providerId, setProviderId] = useState('');
  const [purpose, setPurpose] = useState('audit-inference');
  const [submitting, setSubmitting] = useState(false);
  const [actionStatus, setActionStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setDenied(false);
    setDeniedMessage('');
    try {
      const meResponse = await fetch('/api/session/me', { cache: 'no-store' });
      if (meResponse.ok) {
        const me = (await meResponse.json()) as { roles?: string[] };
        if (Array.isArray(me.roles) && !isOperatorRole(me.roles)) {
          setDenied(true);
          setDeniedMessage('Only an organization owner or operator can access operating economics.');
          setEconomics(null);
          return;
        }
      }

      const response = await fetch('/api/admin/economics', { cache: 'no-store' });
      const payload = (await response.json()) as {
        economics?: EconomicsSnapshot;
        error?: { code?: string; message?: string };
      };
      if (response.status === 403 || response.status === 401) {
        setDenied(true);
        setDeniedMessage(payload.error?.message ?? 'Only an organization owner or operator can access operating economics.');
        setEconomics(null);
        return;
      }
      if (!response.ok || !payload.economics) {
        throw new Error(payload.error?.message ?? 'Operating economics data could not be loaded.');
      }
      setEconomics(payload.economics);
      if (payload.economics.policySummary?.allowedRecipients.length && !recipient) {
        setRecipient(payload.economics.policySummary.allowedRecipients[0] ?? '');
      }
      if (payload.economics.policySummary?.allowedAssets.length) {
        setAsset(payload.economics.policySummary.allowedAssets[0] ?? 'HBAR');
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Operating economics data could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [recipient]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submitPurchase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!economics) return;
    setActionStatus(null);
    const parsedCents = Number(amountCents);
    if (!Number.isSafeInteger(parsedCents) || parsedCents <= 0) {
      setActionStatus({ kind: 'error', text: 'Enter a valid whole-cent positive amount.' });
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch('/api/admin/economics', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'purchase',
          payload: {
            paymentId: paymentId.trim(),
            network: economics.network,
            recipient: recipient.trim(),
            asset: asset.trim(),
            amountAtomic: amountAtomic.trim(),
            amountCents: parsedCents,
            fundingSource,
            purpose: purpose.trim(),
            providerId: providerId.trim(),
          },
        }),
      });
      const payload = (await response.json()) as {
        economics?: EconomicsSnapshot;
        error?: { message?: string };
      };
      if (!response.ok || !payload.economics) {
        throw new Error(payload.error?.message ?? 'Native resource purchase was rejected.');
      }
      setEconomics(payload.economics);
      setPaymentId('');
      setAmountAtomic('');
      setAmountCents('');
      setActionStatus({
        kind: 'success',
        text: 'Constrained native transfer settled and recorded in the operating ledger.',
      });
    } catch (caught) {
      setActionStatus({
        kind: 'error',
        text: caught instanceof Error ? caught.message : 'Native resource purchase was rejected.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  if (denied) {
    return (
      <section aria-labelledby="economics-denied-title">
        <div className="panel p-6" role="alert">
          <div className="flex items-start gap-3">
            <Lock size={20} className="mt-0.5 shrink-0 text-[#A62C32]" aria-hidden="true" />
            <div>
              <p className="eyebrow">RESTRICTED OPERATOR VIEW</p>
              <h1 id="economics-denied-title">Access denied</h1>
              <p className="page-description mt-2">
                {deniedMessage || 'Only an organization owner or operator can access operating economics.'}
              </p>
              <div className="mt-4">
                <Link className="button button-secondary" href="/overview">
                  Return to Overview
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  const networkLabel = economics?.network === 'mainnet' ? 'Hedera Mainnet' : 'Hedera Testnet';

  return (
    <section aria-labelledby="economics-page-title">
      <div className="page-heading flex-wrap">
        <div>
          <p className="eyebrow">OPERATOR TREASURY</p>
          <h1 id="economics-page-title">Operating Economics</h1>
          <p className="page-description">
            Earned revenue, protected customer liabilities, provider expenses, fees, working capital, and HashScan proofs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {economics && (
            <span className="status status-neutral">
              {networkLabel}
            </span>
          )}
          <button
            className="button button-secondary"
            type="button"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw size={15} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {economics?.dataSource === 'fixture' && (
        <p className="wallet-fixture-label" role="note">
          Fixture economics data · for verification only
        </p>
      )}

      {error && (
        <div className="wallet-error" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <h2>Could not load operating economics</h2>
            <p>{error}</p>
          </div>
          <button className="button button-secondary" type="button" onClick={() => void load()}>
            <RefreshCw size={15} aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {loading && (
        <section className="wallet-summary-grid" aria-label="Loading operating economics" aria-busy="true">
          <div className="wallet-summary-card skeleton-card" />
          <div className="wallet-summary-card skeleton-card" />
          <div className="wallet-summary-card skeleton-card" />
          <span className="sr-only">Loading operating economics…</span>
        </section>
      )}

      {!loading && !error && economics && (
        <>
          {!economics.reconciliation.invariants.reconciled && (
            <div className="alert" role="alert">
              <div className="flex items-start gap-2">
                <ShieldAlert size={18} aria-hidden="true" />
                <div>
                  <h2>Reconciliation invariant mismatch</h2>
                  <p>
                    Operating spend and liability balances require immediate review. No customer liabilities may be spent.
                  </p>
                </div>
              </div>
            </div>
          )}

          <section className="wallet-summary-grid" aria-label="Operating economics summary">
            <article className="wallet-summary-card wallet-available">
              <h2>Earned revenue</h2>
              <strong>{money(economics.summary.earnedRevenueCents)}</strong>
              <p>Settled task usage charges only</p>
            </article>
            <article className="wallet-summary-card">
              <h2>Customer liabilities</h2>
              <strong>{money(economics.summary.customerLiabilityCents)}</strong>
              <p>Protected customer reserve · never spendable</p>
            </article>
            <article className="wallet-summary-card">
              <h2>Provider expenses</h2>
              <strong>{money(economics.summary.directProviderExpensesCents)}</strong>
              <p>Earned + working-capital resource purchases</p>
            </article>
            <article className="wallet-summary-card">
              <h2>Fees</h2>
              <strong>{money(economics.summary.totalFeesCents)}</strong>
              <p>Hedera network &amp; settlement fees</p>
            </article>
            <article className="wallet-summary-card">
              <h2>Working capital</h2>
              <strong>{money(economics.summary.remainingWorkingCapitalCents)}</strong>
              <p>{money(economics.summary.workingCapitalFundedCents)} prefunded · separate from revenue</p>
            </article>
            <article className="wallet-summary-card">
              <h2>Operating contribution</h2>
              <strong>{money(economics.summary.contributionCents)}</strong>
              <p>Earned revenue minus direct costs &amp; fees</p>
            </article>
          </section>

          <section className="wallet-details-grid">
            <article className="panel wallet-policy-panel">
              <div className="wallet-panel-heading">
                <div>
                  <h2>P&amp;L &amp; liability reconciliation</h2>
                  <p>Integer-cent accounting; deposits remain liabilities until usage settles.</p>
                </div>
                <span
                  className={`wallet-receipt-type ${
                    economics.reconciliation.invariants.reconciled ? 'receipt-deposit' : 'bg-[#FDEEEF] text-[#A62C32]'
                  }`}
                >
                  {economics.reconciliation.invariants.reconciled ? 'Reconciled' : 'Mismatch'}
                </span>
              </div>
              <dl className="wallet-policy-list">
                <div>
                  <dt>Verified customer deposits</dt>
                  <dd>{money(economics.summary.depositedCents)}</dd>
                </div>
                <div>
                  <dt>Earned usage revenue</dt>
                  <dd>{money(economics.summary.earnedRevenueCents)}</dd>
                </div>
                <div>
                  <dt>Customer liabilities (protected reserve)</dt>
                  <dd>{money(economics.summary.customerLiabilityCents)}</dd>
                </div>
                <div>
                  <dt>Active task reservations</dt>
                  <dd>{money(economics.summary.activeReservedCents)}</dd>
                </div>
                <div>
                  <dt>Available customer credits</dt>
                  <dd>{money(economics.summary.availableCustomerCreditsCents)}</dd>
                </div>
                <div>
                  <dt>Earned-funded operating expenses</dt>
                  <dd>{money(economics.summary.earnedFundedExpensesCents)}</dd>
                </div>
                <div>
                  <dt>Remaining earned allocation</dt>
                  <dd>{money(economics.summary.remainingEarnedAllocationCents)}</dd>
                </div>
                <div>
                  <dt>Working capital funded / spent</dt>
                  <dd>
                    {money(economics.summary.workingCapitalFundedCents)} / {money(economics.summary.workingCapitalSpentCents)}
                  </dd>
                </div>
                <div>
                  <dt>Zero liability commingling</dt>
                  <dd>{economics.reconciliation.invariants.noLiabilityCommingling ? 'Verified' : 'Violated'}</dd>
                </div>
              </dl>
              <p className="wallet-estimate-note">
                Contribution excludes unmeasured fixed overhead and is never reported as net profit. Customer deposits are held separately and excluded from operating budgets.
              </p>
            </article>

            <article className="panel wallet-policy-panel">
              <div className="wallet-panel-heading">
                <div>
                  <h2>Constrained native signer &amp; guard</h2>
                  <p>Allowlisted recipients, per-tx/daily caps, and zero private-key exposure.</p>
                </div>
                <span className="status status-neutral">
                  {economics.signerConfigured ? 'Signer ready' : 'Signer unconfigured'}
                </span>
              </div>
              <dl className="wallet-policy-list">
                <div>
                  <dt>Observer operating account</dt>
                  <dd>
                    {economics.observerAccountId ? (
                      <a
                        className="inline-flex items-center gap-1"
                        href={accountHashScanUrl(economics.network, economics.observerAccountId)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <code>{economics.observerAccountId}</code>
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    ) : (
                      'Unconfigured'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Customer treasury account</dt>
                  <dd>
                    <code>{economics.treasuryAccountId ?? 'Unconfigured'}</code>
                  </dd>
                </div>
                <div>
                  <dt>HCS financial commitments</dt>
                  <dd>{economics.hcsConfigured && economics.hcsTopicId ? `Topic ${economics.hcsTopicId}` : 'Unconfigured'}</dd>
                </div>
                <div>
                  <dt>Approved recipients</dt>
                  <dd className="break-all">
                    {economics.policySummary?.allowedRecipients.join(', ') || 'None configured'}
                  </dd>
                </div>
                <div>
                  <dt>Approved assets</dt>
                  <dd>{economics.policySummary?.allowedAssets.join(', ') || 'None configured'}</dd>
                </div>
                <div>
                  <dt>Per-transaction cap</dt>
                  <dd>{money(economics.summary.perTxCapCents)}</dd>
                </div>
                <div>
                  <dt>Daily spend / cap</dt>
                  <dd>
                    {money(economics.summary.dailySpentCents)} / {money(economics.summary.dailyBudgetCapCents)}
                  </dd>
                </div>
              </dl>

              <form className="wallet-deposit-form mt-4" onSubmit={(event) => void submitPurchase(event)}>
                <p className="eyebrow">Guarded native resource purchase</p>
                <label htmlFor="econ-payment-id">Payment ID</label>
                <input
                  id="econ-payment-id"
                  value={paymentId}
                  onChange={(event) => setPaymentId(event.target.value)}
                  placeholder="purchase-2026-12-05-01"
                  required
                  maxLength={128}
                />
                <label htmlFor="econ-recipient">Allowlisted recipient</label>
                <input
                  id="econ-recipient"
                  value={recipient}
                  onChange={(event) => setRecipient(event.target.value)}
                  placeholder="0.0.6001"
                  required
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="econ-asset">Asset</label>
                    <input
                      id="econ-asset"
                      value={asset}
                      onChange={(event) => setAsset(event.target.value)}
                      placeholder="HBAR"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="econ-funding-source">Funding source</label>
                    <select
                      id="econ-funding-source"
                      className="min-h-[44px] w-full rounded-[5px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--ink)]"
                      value={fundingSource}
                      onChange={(event) =>
                        setFundingSource(event.target.value === 'working-capital' ? 'working-capital' : 'earned')
                      }
                    >
                      <option value="earned">Earned revenue</option>
                      <option value="working-capital">Working capital</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="econ-amount-atomic">Atomic amount (tinybars / units)</label>
                    <input
                      id="econ-amount-atomic"
                      value={amountAtomic}
                      onChange={(event) => setAmountAtomic(event.target.value)}
                      placeholder="15000000"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="econ-amount-cents">USD cents equivalent</label>
                    <input
                      id="econ-amount-cents"
                      value={amountCents}
                      onChange={(event) => setAmountCents(event.target.value)}
                      placeholder="15"
                      required
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="econ-provider-id">Provider ID</label>
                    <input
                      id="econ-provider-id"
                      value={providerId}
                      onChange={(event) => setProviderId(event.target.value)}
                      placeholder="hedera-compute-1"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="econ-purpose">Purpose</label>
                    <input
                      id="econ-purpose"
                      value={purpose}
                      onChange={(event) => setPurpose(event.target.value)}
                      placeholder="audit-inference"
                      required
                    />
                  </div>
                </div>
                <button
                  className="button button-primary"
                  type="submit"
                  disabled={!economics.signerConfigured || submitting}
                >
                  <Send size={15} aria-hidden="true" />
                  {submitting ? 'Submitting…' : 'Execute guarded purchase'}
                </button>
                {!economics.signerConfigured && (
                  <p className="wallet-deposit-note m-0 text-left">
                    Constrained native signer is unconfigured; live broadcast is disabled.
                  </p>
                )}
                {actionStatus && (
                  <p
                    role={actionStatus.kind === 'success' ? 'status' : 'alert'}
                    className={actionStatus.kind === 'success' ? 'wallet-deposit-success' : 'wallet-deposit-error'}
                  >
                    {actionStatus.text}
                  </p>
                )}
              </form>
            </article>
          </section>

          <section className="panel wallet-receipts-panel">
            <div className="wallet-panel-heading">
              <div>
                <h2>Native resource purchases &amp; delivery receipts</h2>
                <p>On-chain Hedera transfers from the isolated observer account with HashScan verification.</p>
              </div>
              <span className="wallet-history-count">{economics.expenses.length} entries</span>
            </div>
            {economics.expenses.length === 0 ? (
              <div className="wallet-receipts-empty">No native operating purchases recorded yet.</div>
            ) : (
              <div className="wallet-table-scroll" role="region" aria-label="Operating expenses" tabIndex={0}>
                <table className="wallet-table">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Provider &amp; purpose</th>
                      <th scope="col">Source</th>
                      <th scope="col">Amount</th>
                      <th scope="col">Fee</th>
                      <th scope="col">Delivery</th>
                      <th scope="col">HashScan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {economics.expenses.map((expense) => (
                      <tr key={expense.id}>
                        <td>{formatTimestamp(expense.createdAt)}</td>
                        <td>
                          <code>{expense.providerId}</code> · {expense.purpose}
                        </td>
                        <td>{expense.fundingSource}</td>
                        <td className="wallet-charge-amount">
                          {money(expense.amountCents)} ({expense.asset})
                        </td>
                        <td className="wallet-charge-amount">{money(expense.feeCents)}</td>
                        <td>
                          <span
                            className={`wallet-receipt-type ${
                              expense.deliveryStatus === 'DELIVERED' ? 'receipt-deposit' : 'receipt-usage'
                            }`}
                          >
                            {expense.deliveryStatus}
                          </span>
                        </td>
                        <td>
                          <a
                            className="inline-flex items-center gap-1"
                            href={expense.hashScanUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <span>View tx</span>
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel wallet-receipts-panel">
            <div className="wallet-panel-heading">
              <div>
                <h2>HCS financial commitments &amp; customer deposits</h2>
                <p>Redacted HCS economic proofs and verified external customer receipts.</p>
              </div>
              <span className="wallet-history-count">
                {economics.commitments.length} commitments · {economics.deposits.length} deposits
              </span>
            </div>
            {economics.commitments.length === 0 && economics.deposits.length === 0 ? (
              <div className="wallet-receipts-empty">No HCS financial commitments or verified deposits yet.</div>
            ) : (
              <div className="wallet-table-scroll" role="region" aria-label="Commitments and deposits" tabIndex={0}>
                <table className="wallet-table">
                  <thead>
                    <tr>
                      <th scope="col">Timestamp</th>
                      <th scope="col">Record type</th>
                      <th scope="col">Reference / Topic</th>
                      <th scope="col">Status</th>
                      <th scope="col">HashScan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {economics.commitments.map((commitment) => (
                      <tr key={commitment.id}>
                        <td>{formatTimestamp(commitment.createdAt)}</td>
                        <td>
                          <span className="wallet-receipt-type receipt-deposit">{commitment.commitmentType}</span>
                        </td>
                        <td>
                          <code>
                            {commitment.topicId} #{commitment.topicSequence}
                          </code>
                        </td>
                        <td>
                          <span className="inline-flex items-center gap-1 text-[var(--success)]">
                            <CheckCircle2 size={13} aria-hidden="true" />
                            {commitment.verificationState}
                          </span>
                        </td>
                        <td>
                          <a
                            className="inline-flex items-center gap-1"
                            href={commitment.hashScanUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <span>View HCS tx</span>
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        </td>
                      </tr>
                    ))}
                    {economics.deposits.map((deposit) => (
                      <tr key={deposit.id}>
                        <td>{formatTimestamp(deposit.verifiedAt)}</td>
                        <td>
                          <span className="wallet-receipt-type receipt-usage">CUSTOMER_DEPOSIT</span>
                        </td>
                        <td>
                          <code>
                            {deposit.asset} · {deposit.transactionId}
                          </code>
                        </td>
                        <td className="wallet-credit-amount">+{money(deposit.amountCents)}</td>
                        <td>
                          <a
                            className="inline-flex items-center gap-1"
                            href={deposit.hashScanUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <span>View deposit</span>
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
