import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'http';
import { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { getPool } from '../src/db.js';

let pool: Pool;
let baseUrl = '';
let server: Server | undefined;
let dbReady = false;

before(async () => {
  pool = getPool();

  try {
    await pool.query('SELECT 1');

    const app = await buildApp();
    server = app.listen(0);
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await resetDb(pool);
    dbReady = true;
  } catch (error) {
    dbReady = false;
    console.warn('Skipping access grants integration tests: database is not available.', error);
  }
});

beforeEach(async () => {
  if (!dbReady) return;
  await resetDb(pool);
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((err: any) => (err ? reject(err) : resolve()));
    });
  }

  if (pool) {
    await pool.end();
  }
});

test('diagram access list: consumption, listing, banning, enforcement and unbanning', async (t) => {
  if (!dbReady) {
    t.skip('Database is not available in this environment');
    return;
  }

  // 1. Register Owner (User A) and Collaborator (User B)
  const owner = await register('owner-grants@example.test');
  const collaborator = await register('collab-grants@example.test');

  // 2. Owner creates diagram
  const diagramId = await createDiagram(owner.cookie, 'Access Grants Test Diagram');

  // 3. Owner creates an edit share token
  const share = await createShare(owner.cookie, diagramId, 'edit');
  const token = share.token;
  assert.ok(token);

  // 4. Owner lists grants (should be empty initially)
  const initialGrants = await getJson(`/api/v1/diagrams/${diagramId}/grants`, owner.cookie);
  assert.equal(initialGrants.items.length, 0);

  // 5. Collaborator consumes the edit share token (requests state)
  // This should trigger the grant creation
  const collabState = await getJson(`/api/v1/shares/${token}/state`, collaborator.cookie);
  assert.equal(collabState.diagram.id, diagramId);
  assert.equal(collabState.access.permission, 'edit');
  assert.equal(collabState.access.canWrite, true);

  // 6. Owner lists grants again (should show the collaborator as NOT banned)
  const grantsAfterConsume = await getJson(`/api/v1/diagrams/${diagramId}/grants`, owner.cookie);
  assert.equal(grantsAfterConsume.items.length, 1);
  const grant = grantsAfterConsume.items[0];
  assert.equal(grant.email, 'collab-grants@example.test');
  assert.equal(grant.is_banned, false);
  const collaboratorUserId = grant.user_id;
  assert.ok(collaboratorUserId);

  // 7. Collaborator edits diagram through the edit share link (should succeed)
  const updatedDiag = await putJson(
    `/api/v1/shares/${token}/diagram`,
    { name: 'Collaborator Edit', svg_data: '<svg>collab</svg>' },
    collaborator.cookie,
    200
  );
  assert.equal(updatedDiag.name, 'Collaborator Edit');

  // 8. Owner bans Collaborator
  await request('DELETE', `/api/v1/diagrams/${diagramId}/grants/${collaboratorUserId}`, owner.cookie, undefined, 200);

  // 9. Owner lists grants again (should show the collaborator as banned)
  const grantsAfterBan = await getJson(`/api/v1/diagrams/${diagramId}/grants`, owner.cookie);
  assert.equal(grantsAfterBan.items.length, 1);
  assert.equal(grantsAfterBan.items[0].is_banned, true);

  // 10. Collaborator attempts to access diagram/state via direct api or edit token (should fail)
  // They are banned, so they should get 403 or 404
  await getJson(`/api/v1/shares/${token}/state`, collaborator.cookie, 403);
  await putJson(`/api/v1/shares/${token}/diagram`, { name: 'Hack' }, collaborator.cookie, 403);

  // Direct endpoints:
  await getJson(`/api/v1/diagrams/${diagramId}`, collaborator.cookie, 404); // should return 404 (or 403 depending on controller design, but 404 is standard since they have no read access)
  await putJson(`/api/v1/diagrams/${diagramId}`, { name: 'Hack Direct' }, collaborator.cookie, 404);

  // 11. Owner unbans Collaborator
  await postJson(`/api/v1/diagrams/${diagramId}/grants/${collaboratorUserId}/unban`, undefined, owner.cookie, 200);

  // 12. Owner lists grants again (should show collaborator is NOT banned)
  const grantsAfterUnban = await getJson(`/api/v1/diagrams/${diagramId}/grants`, owner.cookie);
  assert.equal(grantsAfterUnban.items.length, 1);
  assert.equal(grantsAfterUnban.items[0].is_banned, false);

  // 13. Collaborator retrieves state again (should succeed again)
  const collabStateRestored = await getJson(`/api/v1/shares/${token}/state`, collaborator.cookie);
  assert.equal(collabStateRestored.diagram.id, diagramId);
  assert.equal(collabStateRestored.access.canWrite, true);
});

async function resetDb(p: Pool) {
  await p.query('DELETE FROM diagram_share_grants');
  await p.query('DELETE FROM diagram_type_share_grants');
  await p.query('DELETE FROM diagram_type_share_tokens');
  await p.query('DELETE FROM share_tokens');
  await p.query('DELETE FROM diagram_history');
  await p.query('DELETE FROM diagram_connections');
  await p.query('DELETE FROM diagram_blocks');
  await p.query('DELETE FROM diagrams');
  await p.query('DELETE FROM diagram_types WHERE is_builtin = FALSE');
  await p.query('DELETE FROM user_sessions');
  await p.query('DELETE FROM users');
}

async function register(email: string): Promise<{ cookie: string }> {
  const res = await fetch(baseUrl + '/api/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123', display_name: email }),
  });
  if (!res.ok) throw new Error(`register failed: ${res.status} ${await res.text()}`);
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) throw new Error('register did not return a session cookie');
  return { cookie: setCookie.split(';')[0] };
}

async function createDiagram(cookie: string, name: string, diagramTypeId?: string): Promise<string> {
  const res = await postJson(
    '/api/v1/diagrams',
    { name, type: 'class', diagram_type_id: diagramTypeId, svg_data: '<svg>initial</svg>' },
    cookie,
    201
  );
  return res.id;
}

async function createShare(cookie: string, diagramId: string, permission: 'read' | 'edit') {
  return postJson(`/api/v1/diagrams/${diagramId}/shares/${permission}`, undefined, cookie, 201);
}

async function getJson(path: string, cookie?: string, expectedStatus = 200) {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(baseUrl + path, { headers });
  if (res.status !== expectedStatus) {
    assert.equal(res.status, expectedStatus, `GET ${path} returned ${res.status}: ${await res.text()}`);
  }
  if (res.headers.get('content-type')?.includes('application/json')) return res.json();
  return null;
}

async function postJson(path: string, body?: Record<string, any>, cookie?: string, expectedStatus = 200) {
  return request('POST', path, cookie, body, expectedStatus);
}

async function putJson(path: string, body: Record<string, any>, cookie?: string, expectedStatus = 200) {
  return request('PUT', path, cookie, body, expectedStatus);
}

async function request(method: string, path: string, cookie?: string, body?: Record<string, any>, expectedStatus = 200) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;

  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status !== expectedStatus) {
    assert.equal(res.status, expectedStatus, `${method} ${path} returned ${res.status}: ${await res.text()}`);
  }
  if (res.headers.get('content-type')?.includes('application/json')) return res.json();
  return null;
}
