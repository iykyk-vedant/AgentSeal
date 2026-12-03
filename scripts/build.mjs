import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
const root = process.cwd();
const packageJson = JSON.parse(await readFile(`${root}/package.json`, 'utf8'));
const workspace = await readFile(`${root}/pnpm-workspace.yaml`, 'utf8');

if (packageJson.name !== 'agentseal' || !packageJson.private) {
  throw new Error('Expected a private AgentSeal workspace root package.');
}
for (const directory of ['apps', 'packages', 'services']) {
  if (!workspace.includes(`${directory}/*`)) {
    throw new Error(`Workspace is missing ${directory}/*`);
  }
}

const apiPackage = JSON.parse(await readFile(`${root}/apps/api/package.json`, 'utf8'));
if (apiPackage.name !== '@agentseal/api') throw new Error('Expected the M01 API workspace package.');
const cliPackage = JSON.parse(await readFile(`${root}/packages/cli/package.json`, 'utf8'));
if (cliPackage.name !== '@agentseal/cli') throw new Error('Expected the M03 local CLI workspace package.');
const billingPackage = JSON.parse(await readFile(`${root}/packages/billing/package.json`, 'utf8'));
if (billingPackage.name !== '@agentseal/billing') throw new Error('Expected the M04 billing workspace package.');
const recorderPackage = JSON.parse(await readFile(`${root}/services/recorder/package.json`, 'utf8'));
if (recorderPackage.name !== '@agentseal/recorder') throw new Error('Expected the M06 independent recorder workspace package.');
const policyPackage = JSON.parse(await readFile(`${root}/packages/policy/package.json`, 'utf8'));
if (policyPackage.name !== '@agentseal/policy') throw new Error('Expected the M07 deterministic policy workspace package.');
const hederaPackage = JSON.parse(await readFile(`${root}/packages/hedera/package.json`, 'utf8'));
if (hederaPackage.name !== '@agentseal/hedera') throw new Error('Expected the M08 Hedera verification workspace package.');
const ensPackage = JSON.parse(await readFile(`${root}/packages/ens/package.json`, 'utf8'));
if (ensPackage.name !== '@agentseal/ens') throw new Error('Expected the M09 ENS identity workspace package.');
const billing = spawnSync('pnpm', ['--filter', '@agentseal/billing', 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (billing.error) throw billing.error;
if (billing.status !== 0) process.exit(billing.status ?? 2);
const recorder = spawnSync('pnpm', ['--filter', '@agentseal/recorder', 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (recorder.error) throw recorder.error;
if (recorder.status !== 0) process.exit(recorder.status ?? 2);
const cli = spawnSync('pnpm', ['--filter', '@agentseal/cli', 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (cli.error) throw cli.error;
if (cli.status !== 0) process.exit(cli.status ?? 2);
const policy = spawnSync('pnpm', ['--filter', '@agentseal/policy', 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (policy.error) throw policy.error;
if (policy.status !== 0) process.exit(policy.status ?? 2);
const hedera = spawnSync('pnpm', ['--filter', '@agentseal/hedera', 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (hedera.error) throw hedera.error;
if (hedera.status !== 0) process.exit(hedera.status ?? 2);
const ens = spawnSync('pnpm', ['--filter', '@agentseal/ens', 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (ens.error) throw ens.error;
if (ens.status !== 0) process.exit(ens.status ?? 2);
const result = spawnSync('pnpm', ['--filter', '@agentseal/api', 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 2);
const dashboard = spawnSync('pnpm', ['--filter', '@agentseal/dashboard', 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (dashboard.error) throw dashboard.error;
if (dashboard.status !== 0) process.exit(dashboard.status ?? 2);
console.log('AgentSeal workspace, API, and dashboard builds passed.');
