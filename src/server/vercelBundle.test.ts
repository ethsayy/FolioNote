import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

test('built api/index.mjs boots and handles register/login/session without ERR_REQUIRE_ESM', async () => {
  const apiBundlePath = path.resolve(process.cwd(), 'api/index.mjs');
  assert.equal(fs.existsSync(apiBundlePath), true, 'Expected api/index.mjs bundle to exist');

  const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-vercel-bundle-'));
  const script = `
    import http from 'node:http';
    import handler from ${JSON.stringify(apiBundlePath)};

    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = 'http://127.0.0.1:' + port;

    const healthRes = await fetch(baseUrl + '/api/health');
    const healthJson = await healthRes.json();

    const regRes = await fetch(baseUrl + '/api/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({
        username: 'bundle_user',
        password: 'Password1!',
        confirmPassword: 'Password1!',
        theme: 'light',
      }),
    });
    const regCookie = (regRes.headers.get('set-cookie') || '').split(';')[0];

    const sessionRes = await fetch(baseUrl + '/api/auth/session', {
      headers: { Cookie: regCookie },
    });
    const sessionJson = await sessionRes.json();

    const badLoginRes = await fetch(baseUrl + '/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({ username: 'bundle_user', password: 'WrongPassword1!' }),
    });

    const okLoginRes = await fetch(baseUrl + '/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({ username: 'bundle_user', password: 'Password1!' }),
    });
    const okLoginJson = await okLoginRes.json();

    console.log(JSON.stringify({
      healthStatus: healthRes.status,
      healthOk: healthJson.ok,
      regStatus: regRes.status,
      sessionStatus: sessionRes.status,
      sessionAuth: sessionJson.authenticated,
      badLoginStatus: badLoginRes.status,
      okLoginStatus: okLoginRes.status,
      okLoginUser: okLoginJson.user?.username,
    }));

    server.close();
  `;

  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--no-experimental-require-module', '--input-type=module', '-e', script],
      {
        cwd: tempWorkDir,
        env: {
          ...process.env,
          NODE_ENV: 'test',
          ALLOW_LOCAL_DEV_STORE: 'true',
          SUPABASE_URL: '',
          SUPABASE_SERVICE_ROLE_KEY: '',
          APP_URL: '',
        },
        timeout: 15000,
      }
    );

    assert.equal(stderr.trim(), '', `Unexpected stderr from api/index.mjs: ${stderr}`);
    const parsed = JSON.parse(stdout.trim()) as {
      healthStatus: number;
      healthOk: boolean;
      regStatus: number;
      sessionStatus: number;
      sessionAuth: boolean;
      badLoginStatus: number;
      okLoginStatus: number;
      okLoginUser: string;
    };

    assert.equal(parsed.healthStatus, 200);
    assert.equal(parsed.healthOk, true);
    assert.equal(parsed.regStatus, 201);
    assert.equal(parsed.sessionStatus, 200);
    assert.equal(parsed.sessionAuth, true);
    assert.equal(parsed.badLoginStatus, 401);
    assert.equal(parsed.okLoginStatus, 200);
    assert.equal(parsed.okLoginUser, 'bundle_user');
  } finally {
    fs.rmSync(tempWorkDir, { recursive: true, force: true });
  }
});
