import assert from 'node:assert/strict';
import test from 'node:test';
import { privateKeyToAccount } from '../../packages/ens/node_modules/viem/_esm/accounts/index.js';
import { decodeFunctionData, parseAbi, toHex } from '../../packages/ens/node_modules/viem/_esm/index.js';
import { packetToBytes } from '../../packages/ens/node_modules/viem/_esm/ens/index.js';
import {
  checkEnsRecordUpdatePermission,
  createEnsObserverResolver,
  createEnsip28ConsentProof,
  decodePaymentPreference,
  encodeErc7930EvmAddress,
  executeEnsRecordUpdate,
  prepareEnsRecordUpdate,
  parseEnsip28AccountList,
} from '../../packages/ens/src/index.ts';

const TEST_SIGNER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const TEST_ACCOUNT = privateKeyToAccount(TEST_SIGNER_KEY);
const OTHER_ACCOUNT = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');

test('M09 ENSIP-28 accounts record decodes ABI-encoded address words and rejects text-list shorthands', () => {
  const word = `0x${'0'.repeat(24)}${TEST_ACCOUNT.address.slice(2).toLowerCase()}`;
  assert.deepEqual(parseEnsip28AccountList(word), [TEST_ACCOUNT.address.toLowerCase()]);
  assert.deepEqual(parseEnsip28AccountList(JSON.stringify([TEST_ACCOUNT.address])), []);
});

test('M09 ENSIP-31 decodes concatenated ERC-7930 v1 payment-preference entries and rejects malformed payloads', () => {
  const baseUsdc = encodeErc7930EvmAddress({
    chainId: 8453,
    address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  });
  const mainnetNative = encodeErc7930EvmAddress({ chainId: 1 });
  const hederaTestnetNative = encodeErc7930EvmAddress({ chainId: 296 });
  const combined = `0x${baseUsdc.slice(2)}${mainnetNative.slice(2)}${hederaTestnetNative.slice(2)}`;

  const decoded = decodePaymentPreference(combined);
  assert.equal(decoded.valid, true);
  assert.equal(decoded.entries.length, 3);
  assert.deepEqual(
    decoded.entries.map((entry) => ({
      chainType: entry.chainType,
      chainId: entry.chainId,
      address: entry.address,
      kind: entry.kind,
    })),
    [
      {
        chainType: 'eip155',
        chainId: 8453,
        address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        kind: 'token_or_account',
      },
      {
        chainType: 'eip155',
        chainId: 1,
        address: null,
        kind: 'native_chain',
      },
      {
        chainType: 'eip155',
        chainId: 296,
        address: null,
        kind: 'native_chain',
      },
    ],
  );

  const badVersion = decodePaymentPreference('0x00020000010100');
  assert.equal(badVersion.valid, false);
  const bothZero = decodePaymentPreference('0x000100000000');
  assert.equal(bothZero.valid, false);
  const truncated = decodePaymentPreference('0x00010000010114aabb');
  assert.equal(truncated.valid, false);
});

test('M09 ENSIP-25/26/28/31 full verification succeeds with valid EIP-712 proof and fails on tampered proof', async () => {
  const registryAddress = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
  const registryErc7930 = encodeErc7930EvmAddress({ chainId: 8453, address: registryAddress });
  const agentId = '42';
  const ensip25Key = `agent-registration[${registryErc7930}][${agentId}]`;
  const paymentHex = encodeErc7930EvmAddress({
    chainId: 8453,
    address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  });
  const proof = await createEnsip28ConsentProof({
    name: 'agentseal.eth',
    chainId: 11155111,
    account: TEST_ACCOUNT,
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
  });

  const textRecords = {
    'agent-context': JSON.stringify({ name: 'AgentSeal Observer', role: 'security-auditor' }),
    'agent-endpoint[web]': 'https://observer.agentseal.example/v1/audit',
    'payment-preference': paymentHex,
    'accounts[11155111]': `0x${'0'.repeat(24)}${TEST_ACCOUNT.address.slice(2).toLowerCase()}`,
    [`accounts[11155111][${TEST_ACCOUNT.address.toLowerCase()}]`]: proof,
    [ensip25Key]: '1',
  };

  const resolver = createEnsObserverResolver({
    chainId: 11155111,
    rpcUrl: 'https://rpc.example',
    expectedAddress: TEST_ACCOUNT.address,
    registry: { chainId: 8453, address: registryAddress, agentId },
    client: {
      normalize: (name) => name.trim().toLowerCase(),
      resolveAddress: async () => TEST_ACCOUNT.address,
      resolveText: async (_name, key) => textRecords[key] ?? null,
    },
  });

  const verifiedResult = await resolver.lookup('AgentSeal.eth');
  assert.equal(verifiedResult.verified, true, JSON.stringify(verifiedResult.reasons));
  assert.equal(verifiedResult.normalizedName, 'agentseal.eth');
  assert.equal(verifiedResult.endpoint, 'https://observer.agentseal.example/v1/audit');
  assert.equal(verifiedResult.ensip25?.verified, true);
  assert.equal(verifiedResult.ensip25?.key, ensip25Key);
  assert.equal(verifiedResult.ensip25?.registryChainId, 8453);
  assert.equal(verifiedResult.ensip26?.verified, true);
  assert.equal(verifiedResult.ensip28?.verified, true);
  assert.equal(verifiedResult.ensip28?.proofType, 'eip712');
  assert.equal(verifiedResult.ensip31?.verified, true);
  assert.equal(verifiedResult.paymentPreferences?.length, 1);
  assert.equal(verifiedResult.paymentPreferences?.[0]?.chainId, 8453);

  // Tamper proof with signature from a different signer
  const wrongProof = await createEnsip28ConsentProof({
    name: 'agentseal.eth',
    chainId: 11155111,
    account: OTHER_ACCOUNT,
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const tamperedResolver = createEnsObserverResolver({
    chainId: 11155111,
    rpcUrl: 'https://rpc.example',
    expectedAddress: TEST_ACCOUNT.address,
    registry: { chainId: 8453, address: registryAddress, agentId },
    client: {
      normalize: (name) => name.trim().toLowerCase(),
      resolveAddress: async () => TEST_ACCOUNT.address,
      resolveText: async (_name, key) => {
        if (key === `accounts[11155111][${TEST_ACCOUNT.address.toLowerCase()}]`) return wrongProof;
        return textRecords[key] ?? null;
      },
    },
  });

  const tampered = await tamperedResolver.lookup('agentseal.eth');
  assert.equal(tampered.verified, false);
  assert.equal(tampered.ensip28?.verified, false);
  assert.ok(tampered.reasons.includes('invalid_account_association_proof'));
});

test('M09 ENSIP-28 verifies EIP-1271 smart contract signatures via client.verifyTypedData', async () => {
  const contractAddress = '0x3333333333333333333333333333333333333333';
  const registryErc7930 = encodeErc7930EvmAddress({
    chainId: 8453,
    address: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
  });
  const proof = await createEnsip28ConsentProof({
    name: 'safe-observer.eth', chainId: 11155111,
    account: { address: contractAddress, signTypedData: async () => '0x1271deadbeef' },
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const records = {
    'agent-context': 'Safe-backed observer',
    'agent-endpoint[web]': 'https://safe-observer.example/audit',
    'payment-preference': encodeErc7930EvmAddress({ chainId: 8453 }),
    'accounts[11155111]': `0x${'0'.repeat(24)}${contractAddress.slice(2).toLowerCase()}`,
    [`accounts[11155111][${contractAddress}]`]: proof,
    [`agent-registration[${registryErc7930}][7]`]: '1',
  };

  let verifiedCall = null;
  const resolver = createEnsObserverResolver({
    chainId: 11155111,
    rpcUrl: 'https://rpc.example',
    expectedAddress: contractAddress,
    registry: { erc7930: registryErc7930, agentId: '7' },
    client: {
      normalize: (name) => name.trim().toLowerCase(),
      resolveAddress: async () => contractAddress,
      resolveText: async (_name, key) => records[key] ?? null,
      verifyMessage: async (params) => {
        verifiedCall = params;
        return params.signature === '0x1271deadbeef';
      },
    },
  });

  const result = await resolver.lookup('safe-observer.eth');
  assert.equal(result.verified, true);
  assert.equal(result.ensip28?.verified, true);
  assert.ok(verifiedCall);
  assert.equal(verifiedCall.address.toLowerCase(), contractAddress);
});

test('M09-T04 delegated permission checker and pre-submit calldata builder refuse unauthorized updates', async () => {
  const owner = TEST_ACCOUNT.address;
  const delegate = OTHER_ACCOUNT.address;
  const intruder = '0x9999999999999999999999999999999999999999';
  const resolverAddress = '0x8FADE66B79cC9f707aB26799354482EB93a5B7dD';

  const authority = {
    getOwner: async () => owner,
    getWrapperOwner: async () => null,
    getResolver: async () => resolverAddress,
    isApprovedForAll: async () => false,
    isApprovedFor: async (_owner, _node, actor) => actor.toLowerCase() === delegate.toLowerCase(),
  };

  // Unauthorized intruder is denied pre-submit
  const denied = await checkEnsRecordUpdatePermission({
    name: 'agentseal.eth',
    actor: intruder,
    keys: ['agent-context'],
    authority,
  });
  assert.equal(denied.authorized, false);
  assert.equal(denied.role, 'unauthorized');
  assert.ok(denied.reasons.includes('unauthorized_actor'));

  await assert.rejects(
    () => prepareEnsRecordUpdate({
      name: 'agentseal.eth',
      actor: intruder,
      updates: [{ key: 'agent-context', value: 'hijacked' }],
      authority,
    }),
    /unauthorized/i,
  );

  // Approved delegate is allowed for permitted ENSIP text keys, denied for unpermitted keys
  const delegateBlocked = await checkEnsRecordUpdatePermission({
    name: 'agentseal.eth',
    actor: delegate,
    keys: ['com.custom.admin'],
    allowedDelegateKeys: ['agent-context', 'agent-endpoint[web]', 'payment-preference'],
    authority,
  });
  assert.equal(delegateBlocked.authorized, false);
  assert.ok(delegateBlocked.reasons.includes('delegate_key_not_permitted'));

  // Owner prepares valid calldata
  const prepared = await prepareEnsRecordUpdate({
    name: 'agentseal.eth',
    actor: owner,
    updates: [
      { key: 'agent-context', value: 'AgentSeal Observer' },
      { key: 'agent-endpoint[web]', value: 'https://observer.agentseal.example/api' },
    ],
    authority,
  });
  assert.equal(prepared.permission.authorized, true);
  assert.equal(prepared.permission.role, 'owner');
  assert.equal(prepared.resolver.toLowerCase(), resolverAddress.toLowerCase());
  assert.equal(prepared.calls.length, 2);
  assert.ok(prepared.multicallData.startsWith('0x'));

  // Execute with mock wallet client — never broadcasts if unauthorized, never exposes key
  let sent = false;
  const receipt = await executeEnsRecordUpdate({
    chainId: 11155111,
    rpcUrl: 'https://rpc.example',
    name: 'agentseal.eth',
    privateKey: TEST_SIGNER_KEY,
    updates: [{ key: 'agent-context', value: 'AgentSeal Observer' }],
    authority,
    walletSender: async (tx) => {
      sent = true;
      assert.equal(tx.to.toLowerCase(), resolverAddress.toLowerCase());
      return { txHash: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', blockNumber: 12345n };
    },
  });
  assert.equal(sent, true);
  assert.equal(receipt.txHash, '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(JSON.stringify(receipt).includes(TEST_SIGNER_KEY.slice(2)), false);
});

test('M09 ENSv2 uses resolver text-key roles and DNS-encoded name setters', async () => {
  const resolverAddress = '0x8FADE66B79cC9f707aB26799354482EB93a5B7dD';
  const authority = {
    getOwner: async () => null,
    getWrapperOwner: async () => null,
    getResolver: async () => null,
    isApprovedForAll: async () => false,
    isApprovedFor: async () => false,
    getResolverForName: async () => resolverAddress,
    hasTextRole: async (_resolver, key) => key === 'agent-context',
  };
  const prepared = await prepareEnsRecordUpdate({
    name: 'agentseal.eth',
    actor: TEST_ACCOUNT.address,
    updates: [{ key: 'agent-context', value: 'AgentSeal observer' }],
    authority,
  });
  assert.equal(prepared.permission.authorized, true);
  const decoded = decodeFunctionData({
    abi: parseAbi(['function setText(bytes name, string key, string value)']),
    data: prepared.calls[0].data,
  });
  assert.equal(decoded.args[0], toHex(packetToBytes('agentseal.eth')));
  const denied = await checkEnsRecordUpdatePermission({
    name: 'agentseal.eth', actor: TEST_ACCOUNT.address, keys: ['payment-preference'], authority,
  });
  assert.equal(denied.authorized, false);
});

test('M09 sepolia-update writes ABI-encoded ENSIP-28 accounts list instead of JSON shorthand', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../packages/ens/src/sepolia-update.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /JSON\.stringify\(\[account\.address\]\)/, 'accounts[chainId] must be 32-byte ABI-encoded address words');
  assert.match(source, /encodeAbiParameters/, 'sepolia-update must ABI-encode accounts[chainId] for parseEnsip28AccountList');
});
