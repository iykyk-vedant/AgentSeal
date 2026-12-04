'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Shield } from 'lucide-react';

type Membership = { tenant_id: string; tenant_name: string; roles: string[] };

export default function SetupPage() {
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem('agentseal_memberships') ?? '[]') as unknown;
      if (Array.isArray(saved)) setMemberships(saved.filter((item): item is Membership => typeof item?.tenant_id === 'string' && typeof item?.tenant_name === 'string' && Array.isArray(item?.roles)));
    } catch { setMemberships([]); }
    setReady(true);
  }, []);

  async function choose(tenantId: string) {
    setBusy(tenantId); setError('');
    try {
      const response = await fetch('/api/auth/select-tenant', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId }) });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? 'Organization selection failed.');
      sessionStorage.removeItem('agentseal_memberships');
      window.location.assign('/overview');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Organization selection failed. Try again.'); }
    finally { setBusy(''); }
  }
  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST' });
    sessionStorage.removeItem('agentseal_memberships');
    window.location.assign('/sign-in');
  }

  return <main className="auth-page"><section className="auth-card setup-card"><Link href="/sign-in" className="auth-brand"><span className="brand-mark"><Shield size={20} aria-hidden="true"/></span>AgentSeal</Link><p className="eyebrow">Workspace setup · Step 1 of 4</p><h1>Choose your organization</h1><p className="auth-description">Select an organization in your signed-in account. Access is verified by the API before a workspace opens.</p>
    {!ready ? <p role="status">Loading organization access…</p> : memberships.length ? <div className="membership-list" aria-label="Available organizations">{memberships.map((membership) => <article className="membership-card" key={membership.tenant_id}><div><h2>{membership.tenant_name}</h2><p>{membership.roles.join(', ')} · {membership.tenant_id.slice(0, 8)}</p></div><button className="button button-secondary" disabled={busy.length > 0} onClick={() => void choose(membership.tenant_id)}>{busy === membership.tenant_id ? 'Verifying…' : `Open ${membership.tenant_name}`}</button></article>)}</div> : <div className="no-membership" role="status"><h2>No organization access found</h2><p>Ask your administrator to provision an account with organization membership. AgentSeal does not create unverified memberships.</p><Link className="button button-secondary" href="/sign-in">Back to sign in</Link></div>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {memberships.length > 0 && <button className="button button-secondary setup-signout" onClick={() => void signOut()}>Sign out</button>}
    <ol className="setup-steps"><li aria-current="step"><span>1</span><div><strong>Organization access</strong><small>Membership checked by the API</small></div></li><li><span>2</span><div><strong>Observer identity</strong><small>Live ENS discovery is not connected</small></div></li><li><span>3</span><div><strong>Connect a project</strong><small>Project pairing arrives in M03</small></div></li><li><span>4</span><div><strong>Usage credits</strong><small>Wallet setup arrives in M04</small></div></li></ol>
  </section></main>;
}
