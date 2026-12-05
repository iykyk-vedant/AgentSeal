'use client';

import Link from 'next/link';
import Image from 'next/image';
import { FormEvent, useState } from 'react';

export default function SignInPage() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: data.get('email'), password: data.get('password') }) });
      const result = await response.json() as { memberships?: Array<{ tenant_id?: string; tenant_name?: string; roles?: string[] }>; error?: string };
      if (!response.ok) throw new Error(result.error ?? 'Sign in failed. Check your details and try again.');
      if (result.memberships?.length === 1) window.location.assign('/overview');
      else {
        sessionStorage.setItem('agentseal_memberships', JSON.stringify(result.memberships ?? []));
        window.location.assign('/setup');
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Sign in failed. Try again.'); }
    finally { setBusy(false); }
  }
  return <main className="auth-page"><section className="auth-card"><Link href="/sign-in" className="auth-brand"><span className="brand-mark"><Image src="/agentseal-logo.png" alt="" width={30} height={30} priority/></span>AgentSeal</Link><p className="eyebrow">Secure coding workspace</p><h1>Sign in</h1><p className="auth-description">Use your organization account to open your workspace.</p>
    <form onSubmit={submit} noValidate><div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="username" required maxLength={254}/></div><div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required maxLength={1024}/></div>{error && <p className="form-error" role="alert">{error}</p>}<button className="button button-primary auth-submit" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button></form>
    <p className="auth-footnote">Workspace accounts are provisioned by your organization administrator. <Link href="/setup">Set up a workspace</Link></p>
  </section></main>;
}
