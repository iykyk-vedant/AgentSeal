'use client';

import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Search,
  ShieldCheck,
  Wallet,
} from 'lucide-react';

type DecodedErc7930Entry = {
  version: number;
  chainType: string;
  chainTypeHex: string;
  chainReferenceHex: string;
  chainId: number | null;
  chainName: string | null;
  address: string | null;
  kind: 'native_chain' | 'token_or_account';
  rawHex: string;
};

type EnsPermissionCheckResult = {
  authorized: boolean;
  role: 'owner' | 'wrapper_owner' | 'approved_operator' | 'approved_node_delegate' | 'unauthorized';
  normalizedName: string;
  node: string;
  actor: string;
  owner: string | null;
  resolver: string | null;
  reasons: string[];
  checkedKeys: string[];
};

type Observer = {
  verified: boolean;
  normalizedName: string;
  address: string | null;
  endpoint: string | null;
  payment: { chain: string; asset: string } | null;
  paymentPreferences?: DecodedErc7930Entry[];
  ensip25?: {
    evaluated: boolean;
    verified: boolean;
    key: string | null;
    registryErc7930: string | null;
    registryChainId: number | null;
    registryAddress: string | null;
    agentId: string | null;
    value: string | null;
  };
  ensip26?: {
    verified: boolean;
    context: string | null;
    parsedContext: Record<string, unknown> | null;
    webEndpoint: string | null;
    legacyEndpoint: string | null;
  };
  ensip28?: {
    verified: boolean;
    accountListed: boolean;
    proofType: 'eip191' | 'eip1271' | null;
    expiresAt: string | null;
    signerAddress: string | null;
  };
  ensip31?: {
    verified: boolean;
    entries: DecodedErc7930Entry[];
  };
  records: { key: string; value: string | null; standard: string }[];
  reasons: string[];
  resolvedAt: string;
};

type ObserverHireReceipt = {
  hireId: string;
  normalizedName: string;
  address: string;
  endpoint: string;
  paymentDestination: {
    chainId: number | null;
    chain: string;
    address: string | null;
    asset: string;
  };
  hiredAt: string;
};

export function ObserverDirectory() {
  const [name, setName] = useState('');
  const [registryChainId, setRegistryChainId] = useState('');
  const [registryAddress, setRegistryAddress] = useState('');
  const [agentId, setAgentId] = useState('');
  const [observer, setObserver] = useState<Observer | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [permissionActor, setPermissionActor] = useState('');
  const [permissionResult, setPermissionResult] = useState<EnsPermissionCheckResult | null>(null);
  const [permissionError, setPermissionError] = useState('');
  const [permissionBusy, setPermissionBusy] = useState(false);

  const [selectedPrefIndex, setSelectedPrefIndex] = useState('0');
  const [hireBusy, setHireBusy] = useState(false);
  const [hireError, setHireError] = useState('');
  const [hireReceipt, setHireReceipt] = useState<ObserverHireReceipt | null>(null);

  function describeReason(reason: string): string {
    const labels: Record<string, string> = {
      address_mismatch: 'The resolved address does not match the configured observer address.',
      missing_agent_context: 'Required ENSIP-26 record agent-context is missing.',
      missing_agent_endpoint_web: 'Required ENSIP-26 record agent-endpoint[web] is missing or not an HTTPS endpoint.',
      missing_payment_preference: 'Required ENSIP-31 record payment-preference is missing.',
      invalid_payment_preference_record: 'ENSIP-31 payment-preference is not a valid complete ERC-7930 record list.',
      invalid_payment_preference: 'The published payment preference is unsupported.',
      missing_account_association_proof: 'ENSIP-28 account listing or consent proof is missing.',
      invalid_account_association_proof: 'ENSIP-28 account association signature failed verification.',
      expired_account_association_proof: 'ENSIP-28 account association proof has expired.',
      ensip25_registry_inputs_missing: 'ENSIP-25 could not be evaluated because registry and agent ID inputs are not configured.',
      invalid_ensip25_registry_inputs: 'ENSIP-25 registry chain, contract address, or agent ID input is invalid.',
      missing_agent_registration: 'ENSIP-25 agent-registration text record is missing or empty.',
      unauthorized_actor: 'Actor is not the ENS owner, wrapper owner, or approved delegate.',
      missing_resolver: 'No ENS resolver is configured for this name.',
      delegate_key_not_permitted: 'Delegate is not authorized to update one or more requested record keys.',
    };
    return labels[reason] ?? reason.replaceAll('_', ' ');
  }

  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = name.trim();
    if (!query || query.length > 255) {
      setError('Enter an ENS name with 3 to 255 characters.');
      return;
    }
    setBusy(true);
    setError('');
    setObserver(null);
    setPermissionResult(null);
    setPermissionError('');
    setHireReceipt(null);
    setHireError('');
    setSelectedPrefIndex('0');

    try {
      const params = new URLSearchParams();
      if (registryChainId.trim()) params.set('registryChainId', registryChainId.trim());
      if (registryAddress.trim()) params.set('registryAddress', registryAddress.trim());
      if (agentId.trim()) params.set('agentId', agentId.trim());
      const qs = params.toString();
      const response = await fetch(`/api/observers/${encodeURIComponent(query)}${qs ? `?${qs}` : ''}`, { cache: 'no-store' });
      const payload = await response.json() as { observer?: Observer; error?: { message?: string } };
      if (!response.ok || !payload.observer) {
        throw new Error(payload.error?.message ?? 'Observer lookup failed.');
      }
      setObserver(payload.observer);
      if (payload.observer.address && !permissionActor) {
        setPermissionActor(payload.observer.address);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Observer lookup failed.');
    } finally {
      setBusy(false);
    }
  }

  async function checkPermissions() {
    if (!observer) return;
    const actor = permissionActor.trim();
    if (!/^0x[a-fA-F0-9]{40}$/.test(actor)) {
      setPermissionError('Enter a valid 0x EVM address to verify record update permissions.');
      setPermissionResult(null);
      return;
    }
    setPermissionBusy(true);
    setPermissionError('');
    setPermissionResult(null);
    try {
      const response = await fetch(`/api/observers/${encodeURIComponent(observer.normalizedName)}/permissions/check`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ actor }),
        cache: 'no-store',
      });
      const payload = await response.json() as { permission?: EnsPermissionCheckResult; error?: { message?: string } };
      if (!response.ok || !payload.permission) {
        throw new Error(payload.error?.message ?? 'Permission check failed.');
      }
      setPermissionResult(payload.permission);
    } catch (cause) {
      setPermissionError(cause instanceof Error ? cause.message : 'Permission check failed.');
    } finally {
      setPermissionBusy(false);
    }
  }

  async function hireObserver() {
    if (!observer) return;
    const preferences = observer.paymentPreferences ?? observer.ensip31?.entries ?? [];
    const selected = preferences[Number(selectedPrefIndex)] ?? preferences[0];
    if (!observer.verified || !observer.endpoint || !selected) {
      setHireError('Observer must be ENSIP-verified with a decoded ENSIP-31 payment destination before hiring.');
      return;
    }
    setHireBusy(true);
    setHireError('');
    setHireReceipt(null);
    try {
      const response = await fetch(`/api/observers/${encodeURIComponent(observer.normalizedName)}/hire`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(registryChainId.trim() ? { registryChainId: Number(registryChainId.trim()) } : {}),
          ...(registryAddress.trim() ? { registryAddress: registryAddress.trim() } : {}),
          ...(agentId.trim() ? { agentId: agentId.trim() } : {}),
          paymentDestination: {
            ...(selected.chainId !== null ? { chainId: selected.chainId } : {}),
            chain: selected.chainId !== null ? `eip155:${selected.chainId}` : selected.chainType,
            address: selected.address ?? 'native',
            asset: selected.address ?? 'native',
          },
        }),
        cache: 'no-store',
      });
      const payload = await response.json() as { hire?: ObserverHireReceipt; error?: { message?: string } };
      if (!response.ok || !payload.hire) {
        throw new Error(payload.error?.message ?? 'Observer hire failed.');
      }
      setHireReceipt(payload.hire);
    } catch (cause) {
      setHireError(cause instanceof Error ? cause.message : 'Observer hire failed.');
    } finally {
      setHireBusy(false);
    }
  }

  const preferences = observer?.paymentPreferences ?? observer?.ensip31?.entries ?? [];
  const canHire = Boolean(observer?.verified && observer?.endpoint && preferences.length > 0);

  return <section className="page-wrap observer-page" aria-labelledby="observer-title">
    <div className="page-heading">
      <div>
        <p className="eyebrow">IDENTITY &amp; DISCOVERY</p>
        <h1 id="observer-title">Observer directory</h1>
        <p className="page-description">Resolve an ENS identity and review its published service and payment records.</p>
      </div>
    </div>

    <section className="panel observer-search-panel" aria-label="Look up an observer">
      <form onSubmit={lookup} className="observer-search-form">
        <label htmlFor="observer-name">ENS name</label>
        <div className="observer-search-row">
          <input
            id="observer-name"
            name="name"
            autoComplete="off"
            spellCheck={false}
            placeholder="observer.eth"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-describedby="observer-name-help"
          />
          <button className="button button-primary" type="submit" disabled={busy}>
            <Search size={16} aria-hidden="true" />
            {busy ? 'Looking up…' : 'Look up observer'}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor="observer-registry-chain">Registry chain ID (optional)</label>
            <input
              id="observer-registry-chain"
              name="registryChainId"
              inputMode="numeric"
              autoComplete="off"
              placeholder="8453"
              value={registryChainId}
              onChange={(event) => setRegistryChainId(event.target.value)}
              className="w-full min-h-[44px] rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)]"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="observer-registry-address">Registry contract address (optional)</label>
            <input
              id="observer-registry-address"
              name="registryAddress"
              autoComplete="off"
              spellCheck={false}
              placeholder="0x8004..."
              value={registryAddress}
              onChange={(event) => setRegistryAddress(event.target.value)}
              className="w-full min-h-[44px] rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)]"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="observer-agent-id">Agent ID (optional)</label>
            <input
              id="observer-agent-id"
              name="agentId"
              autoComplete="off"
              spellCheck={false}
              placeholder="42"
              value={agentId}
              onChange={(event) => setAgentId(event.target.value)}
              className="w-full min-h-[44px] rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)]"
            />
          </div>
        </div>

        <p id="observer-name-help" className="form-help">
          Names are resolved live through the configured ENS resolver. Unverified records cannot be used to authorize a task or payment.
        </p>
      </form>
    </section>

    {error && <p className="observer-message observer-error" role="alert"><AlertCircle size={17} aria-hidden="true" />{error}</p>}

    {observer && <section className="panel observer-result" aria-live="polite" aria-labelledby="observer-result-title">
      <div className="observer-result-heading">
        <div className={`observer-verification ${observer.verified ? 'is-verified' : 'is-unverified'}`}>
          {observer.verified ? <CheckCircle2 size={18} aria-hidden="true" /> : <AlertCircle size={18} aria-hidden="true" />}
          <h2 id="observer-result-title">{observer.verified ? 'Verified identity' : 'Identity not verified'}</h2>
        </div>
        <span className="observer-chain-label">{observer.verified ? 'ENS records checked' : 'Review required'}</span>
      </div>

      {!observer.verified && (
        <ul className="observer-message observer-error" aria-label="Verification requirements">
          {observer.reasons.length
            ? observer.reasons.map((reason) => <li key={reason}>{describeReason(reason)}</li>)
            : <li>The configured ENS records did not satisfy verification.</li>}
        </ul>
      )}

      <dl className="observer-records">
        <div><dt>ENS name</dt><dd>{observer.normalizedName}</dd></div>
        <div><dt>Resolved address</dt><dd><code>{observer.address ?? 'Not published'}</code></dd></div>
        <div><dt>Service endpoint</dt><dd>{observer.endpoint ? <a href={observer.endpoint} target="_blank" rel="noreferrer">{observer.endpoint}<ExternalLink size={13} aria-label="opens in a new tab" /></a> : 'Not published'}</dd></div>
        <div><dt>Payment preference</dt><dd>{observer.payment ? `${observer.payment.chain} · ${observer.payment.asset}` : 'Not published'}</dd></div>
        <div><dt>Resolved at</dt><dd><time dateTime={observer.resolvedAt}>{new Date(observer.resolvedAt).toLocaleString()}</time></dd></div>
      </dl>

      {(observer.ensip25 || observer.ensip26 || observer.ensip28 || observer.ensip31) && (
        <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2" aria-label="Decoded ENSIP verification details">
          <div className="min-w-0 rounded-[8px] border border-[var(--border)] bg-[var(--surface-muted)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--ink)]">ENSIP-25 Registry</span>
              <span className={`audit-status shrink-0 whitespace-nowrap ${observer.ensip25?.verified ? 'audit-status-ready' : 'audit-status-blocked'}`}>
                {observer.ensip25?.verified ? 'Verified' : observer.ensip25?.evaluated ? 'Missing record' : 'Not evaluated'}
              </span>
            </div>
            <p className="mt-2 mb-0 break-all text-[12px] text-[var(--muted)]">
              {observer.ensip25?.evaluated
                ? `Agent ${observer.ensip25.agentId ?? '-'} on chain ${observer.ensip25.registryChainId ?? '-'} (${observer.ensip25.registryAddress ?? 'unknown'})`
                : 'Supply optional registry chain, contract, and agent ID to evaluate.'}
            </p>
          </div>

          <div className="min-w-0 rounded-[8px] border border-[var(--border)] bg-[var(--surface-muted)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--ink)]">ENSIP-26 Context &amp; Endpoint</span>
              <span className={`audit-status shrink-0 whitespace-nowrap ${observer.ensip26?.verified ? 'audit-status-ready' : 'audit-status-blocked'}`}>
                {observer.ensip26?.verified ? 'Verified' : 'Unverified'}
              </span>
            </div>
            <p className="mt-2 mb-0 break-all text-[12px] text-[var(--muted)]">
              {observer.ensip26?.context ? observer.ensip26.context : 'agent-context not published'}
            </p>
          </div>

          <div className="min-w-0 rounded-[8px] border border-[var(--border)] bg-[var(--surface-muted)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--ink)]">ENSIP-28 Account Proof</span>
              <span className={`audit-status shrink-0 whitespace-nowrap ${observer.ensip28?.verified ? 'audit-status-ready' : 'audit-status-blocked'}`}>
                {observer.ensip28?.verified ? `Verified (${observer.ensip28.proofType ?? 'signed'})` : 'Unverified'}
              </span>
            </div>
            <p className="mt-2 mb-0 break-all text-[12px] text-[var(--muted)]">
              {observer.ensip28?.verified
                ? `Signed by ${observer.ensip28.signerAddress ?? observer.address}`
                : 'No valid EIP-191 or EIP-1271 association proof verified.'}
            </p>
          </div>

          <div className="min-w-0 rounded-[8px] border border-[var(--border)] bg-[var(--surface-muted)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--ink)]">ENSIP-31 Payment Destinations</span>
              <span className={`audit-status shrink-0 whitespace-nowrap ${observer.ensip31?.verified ? 'audit-status-ready' : 'audit-status-blocked'}`}>
                {observer.ensip31?.verified ? `${preferences.length} decoded` : 'Unverified'}
              </span>
            </div>
            <ul className="mt-2 mb-0 list-disc pl-4 text-[12px] text-[var(--muted)]">
              {preferences.length > 0 ? preferences.map((entry) => (
                <li key={entry.rawHex} className="break-all">
                  {entry.chainName ?? entry.chainType} ({entry.chainId ?? entry.chainReferenceHex}) · {entry.address ?? 'Native asset'}
                </li>
              )) : <li>No decoded ERC-7930 payment destinations.</li>}
            </ul>
          </div>
        </div>
      )}

      <div className="mt-5 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4" aria-label="Delegated update permission check">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]">
          <KeyRound size={16} aria-hidden="true" />
          <span>Delegated record update permissions</span>
        </div>
        <p className="mt-1 mb-3 text-[12px] text-[var(--muted)]">
          Verify pre-submit whether an owner or approved delegate is authorized to update ENSIP records on this name.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label htmlFor="observer-permission-actor" className="block mb-1.5 text-[13px] font-semibold text-[var(--ink)]">
              Actor address to verify update permissions
            </label>
            <input
              id="observer-permission-actor"
              name="permissionActor"
              autoComplete="off"
              spellCheck={false}
              placeholder="0x..."
              value={permissionActor}
              onChange={(event) => setPermissionActor(event.target.value)}
              className="w-full min-h-[44px] rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)]"
            />
          </div>
          <button
            type="button"
            className="button button-secondary min-h-[44px]"
            disabled={permissionBusy}
            onClick={() => void checkPermissions()}
          >
            {permissionBusy ? 'Checking…' : 'Check record permissions'}
          </button>
        </div>
        {permissionError && (
          <p className="observer-message observer-error" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            {permissionError}
          </p>
        )}
        {permissionResult && (
          <div className="mt-3 rounded-[6px] border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-[12px]">
            <p className="m-0 font-semibold text-[var(--ink)]">
              {permissionResult.authorized
                ? `Update authorized (${permissionResult.role})`
                : `Update denied (${permissionResult.reasons.map(describeReason).join('; ')})`}
            </p>
            <p className="mt-1 mb-0 break-all text-[var(--muted)]">
              Owner: {permissionResult.owner ?? 'None'} · Resolver: {permissionResult.resolver ?? 'None'}
            </p>
          </div>
        )}
      </div>

      <div className="mt-5 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4" aria-label="Hire observer and payment validation">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]">
          <ShieldCheck size={16} aria-hidden="true" />
          <span>Hire observer &amp; validate payment destination</span>
        </div>
        <p className="mt-1 mb-3 text-[12px] text-[var(--muted)]">
          {canHire
            ? 'Select a verified ENSIP-31 payment destination and confirm observer selection.'
            : 'Hiring is disabled until ENS identity, HTTPS endpoint, and decoded ENSIP-31 payment preferences are verified.'}
        </p>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label htmlFor="observer-payment-destination" className="block mb-1.5 text-[13px] font-semibold text-[var(--ink)]">
              Verified payment destination
            </label>
            <select
              id="observer-payment-destination"
              value={selectedPrefIndex}
              disabled={!canHire}
              onChange={(event) => setSelectedPrefIndex(event.target.value)}
              className="w-full min-h-[44px] rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] disabled:bg-[var(--surface-muted)] disabled:text-[var(--subtle)]"
            >
              {preferences.length > 0 ? preferences.map((entry, idx) => (
                <option key={entry.rawHex} value={String(idx)}>
                  {`${entry.chainName ?? entry.chainType} (${entry.chainId ?? entry.chainReferenceHex}) · ${entry.address ?? 'Native asset'}`}
                </option>
              )) : (
                <option value="0">No verified ENSIP-31 destination available</option>
              )}
            </select>
          </div>
          <button
            type="button"
            className="button button-primary min-h-[44px]"
            disabled={!canHire || hireBusy}
            onClick={() => void hireObserver()}
          >
            <Wallet size={16} aria-hidden="true" />
            {hireBusy ? 'Hiring…' : 'Hire observer'}
          </button>
        </div>

        {hireError && (
          <p className="observer-message observer-error" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            {hireError}
          </p>
        )}

        {hireReceipt && (
          <div className="mt-3 rounded-[6px] border border-[#B9D9C3] bg-[var(--success-bg)] p-3 text-[12px] text-[var(--success)]" role="status">
            <p className="m-0 font-semibold">
              Observer hired: {hireReceipt.normalizedName}
            </p>
            <p className="mt-1 mb-0 break-all">
              Selection ID: {hireReceipt.hireId} · Payment destination: {hireReceipt.paymentDestination.chain} ({hireReceipt.paymentDestination.asset})
            </p>
          </div>
        )}
      </div>

      <div className="observer-record-table-scroll mt-5 overflow-x-auto" role="region" aria-label="Exact ENS record keys and values" tabIndex={0}>
        <table className="observer-record-table">
          <thead>
            <tr>
              <th scope="col">Standard</th>
              <th scope="col">Exact record key</th>
              <th scope="col">Resolved value</th>
            </tr>
          </thead>
          <tbody>
            {observer.records.map((record) => (
              <tr key={record.standard + record.key}>
                <td>{record.standard}</td>
                <td className="break-all"><code>{record.key}</code></td>
                <td className="break-all"><code>{record.value ?? 'MISSING (null)'}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="observer-disclaimer">
        Draft ENSIP records and AgentSeal-specific legacy records are shown separately. A record match does not authorize a task, hire, payment, or spend.
      </p>
    </section>}
  </section>;
}
