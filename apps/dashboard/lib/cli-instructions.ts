const DEFAULT_CLI_API_URL = 'http://127.0.0.1:3000';

/**
 * Resolves the public API origin displayed in dashboard CLI onboarding snippets.
 */
export function resolveCliApiUrl(env: Record<string, string | undefined> = process.env): string {
  const configured = env.AGENTSEAL_PUBLIC_API_URL?.trim() || env.AGENTSEAL_API_ORIGIN?.trim();
  if (!configured) return DEFAULT_CLI_API_URL;
  try {
    const parsed = new URL(configured);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
  } catch {
    // Fall back to loopback default when an invalid origin string is supplied.
  }
  return DEFAULT_CLI_API_URL;
}

export interface ProjectCliStep {
  label: string;
  command: string;
}

/**
 * Builds the exact step-by-step and copyable CLI onboarding commands for a project.
 */
export function buildProjectCliCommands(
  projectId: string,
  apiUrl = DEFAULT_CLI_API_URL,
): { steps: ProjectCliStep[]; text: string } {
  const normalizedApiUrl = resolveCliApiUrl({ AGENTSEAL_PUBLIC_API_URL: apiUrl });
  const steps: ProjectCliStep[] = [
    { label: 'Sign in to the same organization', command: `pnpm agentseal login --api-url ${normalizedApiUrl}` },
    { label: 'Connect the selected folder', command: `pnpm agentseal connect --project ${projectId} --path .` },
    { label: 'Review exclusions, then upload', command: 'pnpm agentseal push' },
    { label: 'Check the latest saved snapshot', command: 'pnpm agentseal status' },
  ];
  return { steps, text: steps.map((step) => step.command).join('\n') };
}
