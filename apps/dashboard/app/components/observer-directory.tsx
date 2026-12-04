'use client';

import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Search } from 'lucide-react';

type Observer = {
  verified: boolean;
  normalizedName: string;
  address: string | null;
  endpoint: string | null;
  payment: { chain: string; asset: string } | null;
  records: { key: string; value: string | null; standard: string }[];
  reasons: string[];
  resolvedAt: string;
};

export function ObserverDirectory() {
  const [name, setName] = useState('');
  const [observer, setObserver] = useState<Observer | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  function describeReason(reason: string): string {
    const labels: Record<string, string> = {
      address_mismatch: 'The resolved address does not match the configured observer address.',
      missing_agent_context: 'Required ENSIP-26 record agent-context is missing.',
      missing_agent_endpoint_web: 'Required ENSIP-26 record agent-endpoint[web] is missing or not an HTTPS endpoint.',
      missing_payment_preference: 'Required ENSIP-31 record payment-preference is missing.',
      invalid_payment_preference_record: 'ENSIP-31 payment-preference is not a valid complete ERC-7930 record list.',
      invalid_payment_preference: 'The published payment preference is unsupported.',
      missing_account_association_proof: 'ENSIP-28 account listing or consent proof is missing.',
      ensip25_registry_inputs_missing: 'ENSIP-25 could not be evaluated because registry and agent ID inputs are not configured.',
    };
    return labels[reason] ?? reason.replaceAll('_', ' ');
  }

  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = name.trim();
    if (!query || query.length > 255) { setError('Enter an ENS name with 3 to 255 characters.'); return; }
    setBusy(true); setError(''); setObserver(null);
    try {
      const response = await fetch(`/api/observers/${encodeURIComponent(query)}`, { cache: 'no-store' });
      const payload = await response.json() as { observer?: Observer; error?: { message?: string } };
      if (!response.ok || !payload.observer) throw new Error(payload.error?.message ?? 'Observer lookup failed.');
      setObserver(payload.observer);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Observer lookup failed.');
    } finally { setBusy(false); }
  }

  return <section className="page-wrap observer-page" aria-labelledby="observer-title">
    <div className="page-heading"><div><p className="eyebrow">IDENTITY &amp; DISCOVERY</p><h1 id="observer-title">Observer directory</h1><p className="page-description">Resolve an ENS identity and review its published service and payment records.</p></div></div>
    <section className="panel observer-search-panel" aria-label="Look up an observer">
      <form onSubmit={lookup} className="observer-search-form">
        <label htmlFor="observer-name">ENS name</label>
        <div className="observer-search-row"><input id="observer-name" name="name" autoComplete="off" spellCheck={false} placeholder="observer.eth" value={name} onChange={(event) => setName(event.target.value)} aria-describedby="observer-name-help" />
          <button className="button button-primary" type="submit" disabled={busy}><Search size={16} aria-hidden="true"/>{busy ? 'Looking up…' : 'Look up observer'}</button>
        </div>
        <p id="observer-name-help" className="form-help">Names are resolved live through the configured ENS resolver. Unverified records cannot be used to authorize a task or payment.</p>
      </form>
    </section>
    {error && <p className="observer-message observer-error" role="alert"><AlertCircle size={17} aria-hidden="true"/>{error}</p>}
    {observer && <section className="panel observer-result" aria-live="polite" aria-labelledby="observer-result-title">
      <div className="observer-result-heading"><div className={`observer-verification ${observer.verified ? 'is-verified' : 'is-unverified'}`}>{observer.verified ? <CheckCircle2 size={18} aria-hidden="true"/> : <AlertCircle size={18} aria-hidden="true"/>}<h2 id="observer-result-title">{observer.verified ? 'Verified identity' : 'Identity not verified'}</h2></div><span className="observer-chain-label">{observer.verified ? 'ENS records checked' : 'Review required'}</span></div>
      {!observer.verified && <ul className="observer-message observer-error" aria-label="Verification requirements">{observer.reasons.length ? observer.reasons.map((reason) => <li key={reason}>{describeReason(reason)}</li>) : <li>The configured ENS records did not satisfy verification.</li>}</ul>}
      <dl className="observer-records"><div><dt>ENS name</dt><dd>{observer.normalizedName}</dd></div><div><dt>Resolved address</dt><dd><code>{observer.address ?? 'Not published'}</code></dd></div><div><dt>Service endpoint</dt><dd>{observer.endpoint ? <a href={observer.endpoint} target="_blank" rel="noreferrer">{observer.endpoint}<ExternalLink size={13} aria-label="opens in a new tab"/></a> : 'Not published'}</dd></div><div><dt>Payment preference</dt><dd>{observer.payment ? `${observer.payment.chain} · ${observer.payment.asset}` : 'Not published'}</dd></div><div><dt>Resolved at</dt><dd><time dateTime={observer.resolvedAt}>{new Date(observer.resolvedAt).toLocaleString()}</time></dd></div></dl>
      <div className="observer-record-table-scroll" role="region" aria-label="Exact ENS record keys and values" tabIndex={0}><table className="observer-record-table"><thead><tr><th scope="col">Standard</th><th scope="col">Exact record key</th><th scope="col">Resolved value</th></tr></thead><tbody>{observer.records.map((record) => <tr key={record.standard + record.key}><td>{record.standard}</td><td><code>{record.key}</code></td><td><code>{record.value ?? 'MISSING (null)'}</code></td></tr>)}</tbody></table></div>
      <p className="observer-disclaimer">Draft ENSIP records and AgentSeal-specific legacy records are shown separately. A record match does not authorize a task, hire, payment, or spend.</p>
    </section>}
  </section>;
}
