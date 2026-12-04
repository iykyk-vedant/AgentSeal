'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowRight, FolderGit2, RefreshCw } from 'lucide-react';
import { AuthenticatedShell } from './authenticated-shell';

type Project = { id: string; name: string; created_at: string };
type OverviewData = { projects: Project[]; wallet?:{availableCents:number}|null };

function credits(cents:number):string{return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);}

function OverviewContent() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  async function load() {
    setLoading(true); setFailed(false);
    try {
      const response = await fetch('/api/overview', { cache: 'no-store' });
      if (!response.ok) throw new Error('overview unavailable');
      setData(await response.json() as OverviewData);
    } catch { setFailed(true); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  return <>
    <div className="page-heading"><div><p className="eyebrow">Workspace</p><h1>Overview</h1><p className="page-description">Monitor coding activity and review security findings.</p></div></div>
    {loading && <section className="overview-loading" aria-busy="true" aria-label="Loading workspace activity"><div className="skeleton-card"/><div className="skeleton-card"/><span className="sr-only">Loading workspace activity…</span></section>}
    {failed && <section className="alert alert-error" role="alert"><div><h2>Could not load workspace activity</h2><p>The API did not return current project data. No sample metrics are shown.</p></div><button className="button button-secondary" onClick={() => void load()}><RefreshCw size={16} aria-hidden="true"/>Retry</button></section>}
    {!loading && !failed && data && <>
      <section className="metric-grid" aria-label="Workspace summary">
        <article className="metric-card"><span>Connected projects</span><strong>{data.projects.length}</strong><small>From the current organization</small></article>
        <article className="metric-card metric-unavailable"><span>Running tasks</span><strong>Not available</strong><small>Task activity is not connected yet</small></article>
        <article className="metric-card metric-unavailable"><span>Awaiting review</span><strong>Not available</strong><small>Audit workflow is not connected yet</small></article>
        <article className={data.wallet?'metric-card':'metric-card metric-unavailable'}><span>Available credits</span><strong>{data.wallet?credits(data.wallet.availableCents):'Not available'}</strong><small>{data.wallet?<Link href="/wallet">Wallet balance · view usage</Link>:'Wallet data is unavailable'}</small></article>
      </section>
      <section className="panel projects-panel"><div className="panel-heading"><div><h2>Projects</h2><p>Organization projects reported by the API.</p></div><Link href="/projects" className="text-link">All projects <ArrowRight size={15} aria-hidden="true"/></Link></div>
        {data.projects.length === 0 ? <div className="empty-state"><FolderGit2 size={22} aria-hidden="true"/><h3>No connected projects</h3><p>Create a project and select a local folder from the CLI. Your original files stay on this device.</p><Link className="button button-secondary" href="/projects">View projects</Link></div> : <div className="table-scroll" role="region" aria-label="Connected projects" tabIndex={0}><table><thead><tr><th>Project</th><th>Created</th><th>Connection</th></tr></thead><tbody>{data.projects.map((project) => <tr key={project.id}><td><span className="project-name"><FolderGit2 size={16} aria-hidden="true"/>{project.name}</span></td><td>{new Date(project.created_at).toLocaleDateString()}</td><td><span className="status status-neutral">Snapshot unavailable</span></td></tr>)}</tbody></table></div>}
      </section>
      <section className="panel notice-panel"><h2>More workspace data is not connected</h2><p>Task execution, coding agents, audit, approval and evidence services will appear after their milestones. This page does not substitute sample values.</p></section>
    </>}
  </>;
}

export function OverviewPage() { return <AuthenticatedShell><OverviewContent/></AuthenticatedShell>; }
