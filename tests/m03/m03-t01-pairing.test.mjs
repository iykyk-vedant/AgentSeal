import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { app, fixture, pool } from '../m01/helpers.mjs';

test('M03-T01 pairing codes are short-lived and single-use', async () => {
  const actor = await fixture('owner');
  const projectResponse = await app.inject({ method: 'POST', url: '/v1/projects', headers: { authorization: actor.authorization }, payload: { name: 'm03-pairing-project' } });
  assert.equal(projectResponse.statusCode, 201, projectResponse.body);
  const projectId = projectResponse.json().project.id;
  const headers = { authorization: actor.authorization };
  const pairingResponse = await app.inject({ method: 'POST', url: `/v1/projects/${projectId}/pairings`, headers, payload: {} });
  assert.equal(pairingResponse.statusCode, 201, pairingResponse.body);
  const pairing = pairingResponse.json();
  assert.equal(typeof pairing.token, 'string');
  assert.ok(pairing.expiresAt);
  const claim = await app.inject({ method: 'POST', url: '/v1/project-pairings/claim', payload: { token: pairing.token } });
  assert.equal(claim.statusCode, 200, claim.body);
  assert.equal(typeof claim.json().syncToken, 'string');
  const replay = await app.inject({ method: 'POST', url: '/v1/project-pairings/claim', payload: { token: pairing.token } });
  assert.equal(replay.statusCode, 401, replay.body);

  const secondPairingResponse = await app.inject({ method:'POST', url:`/v1/projects/${projectId}/pairings`, headers, payload:{} });
  assert.equal(secondPairingResponse.statusCode,201,secondPairingResponse.body);
  const secondToken=secondPairingResponse.json().token;
  const tokenHash=createHash('sha256').update(secondToken).digest('hex');
  await pool.query("UPDATE agentseal.project_pairings SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[tokenHash]);
  const expired=await app.inject({method:'POST',url:'/v1/project-pairings/claim',payload:{token:secondToken}});
  assert.equal(expired.statusCode,401,expired.body);
});
