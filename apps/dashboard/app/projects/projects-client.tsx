'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { AlertTriangle, Copy, FolderGit2, Plus, RefreshCw } from 'lucide-react';

interface Project {
  id: string;
  tenant_id: string;
  name: string;
  created_at: string;
  latest_snapshot_id?: string | null;
  latest_snapshot_digest?: string | null;
  last_sync_at?: string | null;
  cli_paired?: boolean;
}

export function ProjectsClient() {
  const [projects,setProjects]=useState<Project[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [creating,setCreating]=useState(false);
  const [name,setName]=useState('');
  const [busy,setBusy]=useState(false);
  const [selected,setSelected]=useState<Project|null>(null);
  const [formError,setFormError]=useState('');
  const [copied,setCopied]=useState(false);

  async function loadProjects() {
    setLoading(true); setError('');
    try {
      const response=await fetch('/api/projects',{cache:'no-store'});
      const payload=await response.json() as {projects?:Project[];error?:{message?:string}};
      if(!response.ok) throw new Error(payload.error?.message ?? 'Projects could not be loaded.');
      setProjects(payload.projects ?? []);
    } catch(caught) { setError(caught instanceof Error ? caught.message : 'Projects could not be loaded.'); }
    finally { setLoading(false); }
  }

  useEffect(()=>{ void loadProjects(); },[]);

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setFormError('');
    try {
      const response=await fetch('/api/projects',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name})});
      const payload=await response.json() as {project?:Project;error?:{message?:string}};
      if(!response.ok || !payload.project) throw new Error(payload.error?.message ?? 'Project could not be created.');
      setProjects((current)=>[payload.project!,...current]);
      setSelected(payload.project);
      setCreating(false); setName('');
    } catch(caught) { setFormError(caught instanceof Error ? caught.message : 'Project could not be created.'); }
    finally { setBusy(false); }
  }

  async function copyCommands() {
    if(!selected) return;
    const commands=`pnpm agentseal login --api-url http://127.0.0.1:3000\npnpm agentseal connect --project ${selected.id} --path .\npnpm agentseal push\npnpm agentseal status`;
    try { await navigator.clipboard.writeText(commands); setCopied(true); window.setTimeout(()=>setCopied(false),1800); }
    catch { setCopied(false); }
  }

  return <>
    <div className="page-heading projects-heading"><div><p className="eyebrow">Work</p><h1>Projects</h1><p className="page-description">Connect a local folder and upload an encrypted, immutable snapshot.</p></div><button className="button button-primary" onClick={()=>{setCreating(true);setSelected(null);}}><Plus size={16} aria-hidden="true"/>Create project</button></div>
    {error && <div className="projects-error" role="alert"><AlertTriangle size={18} aria-hidden="true"/><p>{error}</p><button className="button button-secondary" onClick={()=>void loadProjects()}><RefreshCw size={15} aria-hidden="true"/>Retry</button></div>}
    {!error && loading && <section className="panel projects-loading" aria-label="Loading projects"><div className="skeleton-line"/><div className="skeleton-line short"/></section>}
    {!error && !loading && projects.length===0 && !creating && <section className="panel projects-empty"><div className="projects-empty-icon"><FolderGit2 size={22} aria-hidden="true"/></div><h2>Connect your first project</h2><p>Create a project entry, then use the local CLI to select a folder. Your original files stay on this device.</p><button className="button button-primary" onClick={()=>setCreating(true)}><Plus size={16} aria-hidden="true"/>Create project</button></section>}
    {creating && <section className="panel project-create-panel" aria-labelledby="project-create-title"><div><p className="eyebrow">Local source</p><h2 id="project-create-title">Create a project</h2><p>Choose a name for the workspace. You will select the local folder from the CLI after creation.</p></div><form onSubmit={createProject}><label htmlFor="project-name">Project name</label><input id="project-name" name="project-name" value={name} onChange={(event)=>setName(event.target.value)} maxLength={120} minLength={1} required placeholder="e.g. agentseal-web"/><p className="form-hint">The project entry contains metadata only; source files are uploaded later as an encrypted snapshot.</p>{formError&&<p className="form-error" role="alert">{formError}</p>}<div className="project-form-actions"><button className="button button-secondary" type="button" onClick={()=>{setCreating(false);setFormError('');}}>Cancel</button><button className="button button-primary" type="submit" disabled={busy}>{busy?'Creating…':'Save project'}</button></div></form></section>}
    {!error && !loading && projects.length>0 && <section className="panel projects-table-panel"><div className="section-heading"><div><h2>Organization projects</h2><p>{projects.length} {projects.length===1?'project':'projects'}</p></div></div><div className="projects-table-scroll" role="region" aria-label="Project list table" tabIndex={0}><table className="projects-table"><thead><tr><th scope="col">Project</th><th scope="col">Source</th><th scope="col">Latest snapshot</th><th scope="col">Last sync</th><th scope="col">Connection</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead><tbody>{projects.map((project)=><tr key={project.id}><th scope="row"><button className="project-name-button" onClick={()=>{setSelected(project);setCreating(false);}}>{project.name}</button><span className="project-id" aria-label={`Project ID ${project.id}`} title={project.id}>{project.id.slice(0,12)}…</span></th><td><span className="project-source"><FolderGit2 size={15} aria-hidden="true"/>Local</span></td><td>{project.latest_snapshot_digest?<code aria-label={`Snapshot SHA-256 ${project.latest_snapshot_digest}`} title={project.latest_snapshot_digest}>{project.latest_snapshot_digest.slice(0,12)}</code>:<span className="muted-value">No snapshot yet</span>}</td><td>{project.last_sync_at?new Date(project.last_sync_at).toLocaleString():'Never'}</td><td><span className="project-state">{project.latest_snapshot_id?'Snapshot stored':project.cli_paired?'CLI paired':'Not paired'}</span></td><td><button className="button button-secondary project-connect-button" onClick={()=>{setSelected(project);setCreating(false);}}>Connect</button></td></tr>)}</tbody></table></div></section>}
    {selected && <section className="panel project-connect-panel" aria-labelledby="connect-project-title"><div className="section-heading"><div><p className="eyebrow">Local connector</p><h2 id="connect-project-title">Connect this local project</h2><p>Run these commands in the folder you want to snapshot. The CLI excludes credential files and leaves local files unchanged.</p></div><button className="button button-secondary copy-commands" onClick={()=>void copyCommands()}><Copy size={15} aria-hidden="true"/>{copied?'Copied':'Copy commands'}</button></div><ol className="project-cli-steps"><li><span>Sign in to the same organization</span><code>pnpm agentseal login --api-url http://127.0.0.1:3000</code></li><li><span>Connect the selected folder</span><code>pnpm agentseal connect --project {selected.id} --path .</code></li><li><span>Review exclusions, then upload</span><code>pnpm agentseal push</code></li><li><span>Check the latest saved snapshot</span><code>pnpm agentseal status</code></li></ol><p className="project-local-note">Your original files stay on this device. The API stores only an authenticated encrypted snapshot; it does not run an agent on your computer.</p><Link className="button button-primary workspace-link" href={`/projects/${selected.id}/workspace`}>Open Coding Workspace</Link></section>}
  </>;
}
