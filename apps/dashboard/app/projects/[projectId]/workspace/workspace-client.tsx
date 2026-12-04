'use client';

import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';

type Project = { id: string; name: string; latest_snapshot_id?: string | null; latest_snapshot_digest?: string | null };
type Runner = { available: boolean; recorderReady: boolean; mode?: string; reason?: string; agent?: { name: string; version: string } };
type Wallet = { availableCents: number };
type Run = { id: string; taskId?: string; task_id?: string; status: string; result?: { output?: string; changedFiles?: string[]; verification?: { output?: string }; artifactDigest?: string } };

export function WorkspaceClient({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<Project>();
  const [runner, setRunner] = useState<Runner>();
  const [wallet, setWallet] = useState<Wallet>();
  const [prompt, setPrompt] = useState('');
  const [run, setRun] = useState<Run>();
  const [liveOutput, setLiveOutput] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const disabledReason = useMemo(() => !project?.latest_snapshot_id ? 'Upload a project snapshot to enable task execution.' : !runner?.available ? runner?.reason ?? 'The cloud runner is unavailable.' : !wallet || wallet.availableCents < 1 ? 'Add credits before running a task.' : !prompt.trim() ? 'Enter a task prompt to continue.' : null, [project, runner, wallet, prompt]);

  async function load() {
    setError('');
    try {
      const [p, r, w] = await Promise.all([fetch(`/api/projects/${projectId}`, { cache: 'no-store' }), fetch('/api/runner/status', { cache: 'no-store' }), fetch('/api/wallet', { cache: 'no-store' })]);
      if (!p.ok || !r.ok || !w.ok) throw new Error('Workspace status could not be loaded. Retry when the API is reachable.');
      const [projectResult, runnerResult, walletResult] = await Promise.all([p.json(), r.json(), w.json()]);
      setProject(projectResult.project); setRunner(runnerResult); setWallet(walletResult.wallet);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Workspace status is unavailable.'); }
  }
  useEffect(() => { void load(); }, [projectId]);

  async function submit(event: FormEvent) {
    event.preventDefault(); if (disabledReason || busy) return;
    setBusy(true); setError('');
    try {
      const taskResponse = await fetch(`/api/projects/${projectId}/tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ prompt }) });
      const taskPayload = await taskResponse.json();
      if (!taskResponse.ok) throw new Error(taskPayload.error?.message ?? 'Task could not be created.');
      const startResponse = await fetch(`/api/tasks/${taskPayload.task.id}/run`, { method: 'POST' });
      const startPayload = await startResponse.json();
      if (!startResponse.ok) throw new Error(startPayload.error?.message ?? 'Task could not be started.');
      setRun({ ...startPayload.run, taskId: taskPayload.task.id }); setLiveOutput([]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Task could not be started.'); }
    finally { setBusy(false); }
  }

  async function cancel() {
    const taskId = run?.taskId ?? run?.task_id;
    if (!taskId) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/tasks/${taskId}/cancel`, { method: 'POST' });
      if (!response.ok) throw new Error('The supervisor could not confirm that the process tree stopped.');
      setRun((current) => current ? { ...current, status: 'CANCELLED' } : current);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Task cancellation failed.'); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!run?.id || ['COMPLETED_UNAUDITED', 'FAILED', 'CANCELLED'].includes(run.status)) return;
    let active = true;
    const taskId = run.taskId ?? run.task_id;
    if (!taskId) return;
    const source = new EventSource(`/api/tasks/${taskId}/events`);
    const onOutput = (event: Event) => {
      try { const payload = JSON.parse((event as MessageEvent<string>).data) as { text?: string }; if (payload.text) setLiveOutput((current) => [...current.slice(-199), payload.text!]); } catch { /* Ignore malformed event payloads; task status remains available through polling. */ }
    };
    source.addEventListener('agent_output', onOutput);
    const poll = async () => {
      const response = await fetch(`/api/tasks/${taskId}/run`, { cache: 'no-store' });
      if (!response.ok) return;
      const payload = await response.json(); if (active) setRun(payload.run);
    };
    const timer = window.setInterval(() => void poll(), 1500); void poll();
    return () => { active = false; source.close(); window.clearInterval(timer); };
  }, [run?.id, run?.status]);

  return <>
    <div className="page-heading"><div><p className="eyebrow">Work / {project?.name ?? 'Project'}</p><h1>Coding Workspace</h1><p className="page-description">Submit a bounded task against the latest encrypted snapshot. Results remain frozen for independent audit.</p></div></div>
    {runner && <p className="runner-badge" role="status">{runner.agent?.name ?? 'OpenCode'} {runner.agent?.version ?? ''} · {runner.mode === 'gcp' ? 'Google Cloud isolated runner' : 'Runner status: ' + (runner.available ? 'available' : 'unavailable')}{!runner.recorderReady && ' · Smoke-only until independent recorder is ready'}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="workspace-grid">
      <form className="panel workspace-prompt" onSubmit={submit}>
        <label htmlFor="task-prompt">Task prompt</label><textarea id="task-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={10000} rows={10} placeholder="Describe the change and how to verify it." />
        <p className="form-hint">Prompt intent is stored with its SHA-256 digest before the runner receives control.</p>
        <label htmlFor="task-agent">Coding agent</label><select id="task-agent" value="opencode" disabled><option value="opencode">OpenCode</option></select>
        {disabledReason && <p className="workspace-blocker" role="status">{disabledReason}</p>}
        <button className="button button-primary" type="submit" disabled={busy || Boolean(disabledReason)}>{busy ? 'Starting…' : 'Run task'}</button>
      </form>
      <section className="panel workspace-inspector" aria-labelledby="workspace-inspector-title"><h2 id="workspace-inspector-title">Run inspector</h2>
        {!run && <p className="muted-value">No task has run in this workspace.</p>}
        {run && <><p><strong>Status:</strong> {run.status}</p>{!['COMPLETED_UNAUDITED', 'FAILED', 'CANCELLED'].includes(run.status) && <button className="button button-secondary" type="button" disabled={busy} onClick={() => void cancel()}>Cancel task</button>}<p><strong>Changed files:</strong> {run.result?.changedFiles?.join(', ') || 'Waiting for verified result'}</p><h3>Agent output</h3><pre>{run.result?.output ?? (liveOutput.length ? liveOutput.join('\n') : 'Waiting for runner output…')}</pre>{run.result?.verification && <><h3>Independent verification</h3><pre>{run.result.verification.output}</pre></>}</>}
      </section>
    </div>
  </>;
}
