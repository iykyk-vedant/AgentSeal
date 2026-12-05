'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { Activity, Archive, BadgeCheck, ChevronDown, ClipboardCheck, FolderGit2, Landmark, LayoutDashboard, Menu, Settings, Shield, Wallet, X } from 'lucide-react';

type Identity = { userId: string; tenantId: string; roles: string[] };
const sections = [
  { name: 'Work', items: [{ label: 'Overview', href: '/overview', icon: LayoutDashboard }, { label: 'Projects', href: '/projects', icon: FolderGit2 }, { label: 'Coding Workspace', href: '/projects', icon: ClipboardCheck }, { label: 'Observer directory', href: '/observers', icon: Activity }] },
  { name: 'Security', items: [{ label: 'Live Monitoring', icon: Activity }, { label: 'Audit Center', href: '/audits', icon: Shield }, { label: 'Approvals', href: '/approvals', icon: BadgeCheck }, { label: 'Evidence Vault', href: '/evidence', icon: Archive }] },
  { name: 'Organization', items: [{ label: 'Wallet & Usage', href:'/wallet', icon: Wallet }, { label: 'Settings', icon: Settings }] },
];

function formatCredits(cents:number):string{return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);}

type BreadcrumbItem = { label: string; href?: string };
function breadcrumbsFor(pathname: string): BreadcrumbItem[] {
  if (/^\/projects\/[^/]+\/workspace\/?$/.test(pathname)) return [{ label: 'Projects', href: '/projects' }, { label: 'Coding Workspace' }];
  const titles: Record<string, string> = {
    '/overview': 'Overview', '/projects': 'Projects', '/observers': 'Observer directory', '/audits': 'Audit Center',
    '/approvals': 'Approvals', '/evidence': 'Evidence Vault', '/wallet': 'Wallet & Usage',
    '/admin/economics': 'Operating Economics', '/admin/treasury': 'Conversion history',
  };
  return [{ label: 'AgentSeal', href: '/overview' }, { label: titles[pathname] ?? 'Workspace' }];
}

export function AuthenticatedShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const breadcrumbs = breadcrumbsFor(pathname);
  const router = useRouter();
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [failed, setFailed] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [availableCredits,setAvailableCredits]=useState<number|null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  async function loadIdentity() {
    setFailed(false);
    try {
      const response = await fetch('/api/session/me', { cache: 'no-store' });
      if (response.status === 401) { router.replace(`/sign-in?next=${encodeURIComponent(pathname)}`); return; }
      if (!response.ok) throw new Error('session unavailable');
      setIdentity(await response.json() as Identity);
    } catch { setFailed(true); }
  }
  useEffect(() => { void loadIdentity(); }, [pathname]);
  useEffect(()=>{
    let active=true;
    if(!identity){setAvailableCredits(null);return ()=>{active=false;};}
    void fetch('/api/wallet',{cache:'no-store'}).then(async(response)=>{
      if(!response.ok) throw new Error('wallet unavailable');
      const payload=await response.json() as {wallet?:{availableCents?:number}};
      if(active && Number.isSafeInteger(payload.wallet?.availableCents)) setAvailableCredits(payload.wallet!.availableCents!);
      else if(active) setAvailableCredits(null);
    }).catch(()=>{if(active)setAvailableCredits(null);});
    return ()=>{active=false;};
  },[identity?.tenantId]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialogOpen && !dialog.open) dialog.showModal();
    if (!dialogOpen && dialog.open) dialog.close();
  }, [dialogOpen]);

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.replace('/sign-in');
  }

  if (failed) return <main className="standalone-state"><div className="state-card"><Shield aria-hidden="true" /><h1>Could not verify your session</h1><p>The workspace API is unavailable. No workspace data was loaded.</p><button className="button button-primary" onClick={() => void loadIdentity()}>Retry</button></div></main>;
  if (!identity) return <main className="loading-page" aria-busy="true"><div className="skeleton-line"/><div className="skeleton-panel"/><span className="sr-only">Verifying session…</span></main>;

  return <div className="app-frame">
    <a className="skip-link" href="#main-content">Skip to main content</a>
    {mobileOpen && <button className="drawer-scrim" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
    <aside className={`sidebar${mobileOpen ? ' sidebar-open' : ''}`} aria-label="Primary navigation">
      <Link className="brand" href="/overview" aria-label="AgentSeal overview"><span className="brand-mark"><Image src="/agentseal-logo.png" alt="" width={30} height={30} priority /></span><span>AgentSeal</span></Link>
      <button className="workspace-trigger" onClick={() => setDialogOpen(true)} aria-haspopup="dialog"><span><span className="workspace-label">Current workspace</span><span className="workspace-value">Workspace <small>· {identity.tenantId.slice(0, 8)}</small></span></span><ChevronDown size={16} aria-hidden="true" /></button>
      <nav className="nav-groups">
        {sections.map((section) => {
          const isOperator = identity.roles.some((role) => role === 'owner' || role === 'admin' || role === 'operator');
          const items = section.name === 'Organization' && isOperator
            ? [...section.items, { label: 'Operating Economics', href: '/admin/economics', icon: Landmark }, { label: 'Conversion history', href: '/admin/treasury', icon: Wallet }]
            : section.items;
          return <div className="nav-section" key={section.name}><h2>{section.name}</h2>{items.map(({ label, href, icon: Icon }) => href ? <Link key={label} className={`nav-link${(pathname === href || (label === 'Coding Workspace' && pathname.endsWith('/workspace'))) ? ' nav-link-active' : ''}`} href={href} aria-label={label} aria-current={pathname.endsWith('/workspace') && label === 'Coding Workspace' ? 'page' : pathname === href ? 'page' : undefined} onClick={() => setMobileOpen(false)}><Icon size={18} aria-hidden="true"/><span>{label}</span></Link> : <button key={label} className="nav-link nav-link-planned" aria-label={`${label}, planned`} disabled title="Available in a later milestone"><Icon size={18} aria-hidden="true"/><span>{label}</span></button>)}</div>;
        })}
      </nav>
      <div className="sidebar-bottom"><button className="nav-link" aria-label="Sign out" onClick={() => void signOut()}><X size={18} aria-hidden="true"/><span>Sign out</span></button></div>
    </aside>
    <div className="content-frame">
      <header className="topbar"><button className="mobile-menu" aria-label={mobileOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={mobileOpen} onClick={() => setMobileOpen((open) => !open)}>{mobileOpen ? <X/> : <Menu/>}</button><nav className="breadcrumb" aria-label="Breadcrumb"><ol>{breadcrumbs.map((item, index) => <li key={`${item.label}-${index}`}>{index > 0 && <span className="breadcrumb-separator" aria-hidden="true">/</span>}{item.href ? <Link href={item.href}>{item.label}</Link> : <span aria-current="page">{item.label}</span>}</li>)}</ol></nav><div className="topbar-actions"><Link className="topbar-wallet-balance" href="/wallet" aria-label={availableCredits===null?'Wallet, credits unavailable':`${formatCredits(availableCredits)} available credits`}><Wallet size={16} aria-hidden="true"/><span>{availableCredits===null?'Credits unavailable':formatCredits(availableCredits)}</span></Link><span className="role-label">{identity.roles.join(', ')}</span><button className="avatar-button" aria-label="Workspace access" aria-haspopup="dialog" onClick={() => setDialogOpen(true)}><span>W</span></button></div></header>
    <main id="main-content" className="main-content">{children}</main>
    </div>
    <dialog ref={dialogRef} className="workspace-dialog" aria-labelledby="workspace-dialog-title" aria-describedby="workspace-dialog-description" onClose={() => setDialogOpen(false)} onKeyDown={(event) => {
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const controls = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }}>
      <button autoFocus className="dialog-close" aria-label="Close" onClick={() => setDialogOpen(false)}><X size={18}/></button>
      <div className="dialog-icon"><Shield size={20}/></div><h2 id="workspace-dialog-title">Workspace access</h2><p id="workspace-dialog-description">Your signed-in identity is scoped to this organization. Roles and access are verified by the API.</p>
      <dl className="identity-details"><div><dt>Organization ID</dt><dd>{identity.tenantId}</dd></div><div><dt>Access roles</dt><dd>{identity.roles.join(', ')}</dd></div></dl>
      <button className="button button-primary dialog-done" onClick={() => setDialogOpen(false)}>Done</button>
    </dialog>
  </div>;
}
