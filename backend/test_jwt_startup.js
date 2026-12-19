/**
 * test_jwt_startup.js
 * Verifies:
 * 1. Backend startup (server.js) fails immediately with non-sensitive error when JWT_SECRET is empty or whitespace.
 * 2. getJwtSecret() throws cleanly without leaking any secret value when JWT_SECRET is undefined/empty.
 * 3. Backend starts cleanly when JWT_SECRET is configured in .env.
 * 4. Zero hardcoded default JWT secret strings remain in backend/.
 */

const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { getJwtSecret } = require('./config/jwt');

const backendDir = __dirname;
const serverPath = path.join(backendDir, 'server.js');

function spawnServerWithEnv(envOverrides, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [serverPath], {
      cwd: backendDir,
      env: { ...process.env, ...envOverrides },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGTERM');
        resolve({ code: null, stdout, stderr, timedOut: true });
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (!finished && stdout.includes('Server is running on port')) {
        finished = true;
        clearTimeout(timer);
        child.kill('SIGTERM');
        resolve({ code: 0, stdout, stderr, timedOut: false });
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('exit', (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr, timedOut: false });
      }
    });
  });
}

async function main() {
  console.log('════════════════════════════════════════════════════════════════════');
  console.log('🔑 JWT SECRET STARTUP & CONFIGURATION GUARD TEST SUITE');
  console.log('════════════════════════════════════════════════════════════════════\n');

  let passed = 0;
  let total = 0;

  async function runTest(name, fn) {
    total++;
    console.log(`--- ${name} ---`);
    try {
      await fn();
      console.log(`  ✅ PASSED: ${name}\n`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAILED: ${name}`);
      console.error(`     ${err.message}\n`);
    }
  }

  // Test 1: getJwtSecret rejects missing/empty/whitespace
  await runTest('1. getJwtSecret() throws non-sensitive error when JWT_SECRET is missing or empty', async () => {
    const prev = process.env.JWT_SECRET;
    try {
      delete process.env.JWT_SECRET;
      assert.throws(() => getJwtSecret(), /JWT_SECRET environment variable is required/);

      process.env.JWT_SECRET = '';
      assert.throws(() => getJwtSecret(), /JWT_SECRET environment variable is required/);

      process.env.JWT_SECRET = '   ';
      assert.throws(() => getJwtSecret(), /JWT_SECRET environment variable is required/);
    } finally {
      if (prev === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prev;
    }
  });

  // Test 2: server.js fails immediately when JWT_SECRET=""
  await runTest('2. server.js fails startup immediately with exit code 1 when JWT_SECRET is empty', async () => {
    const res = await spawnServerWithEnv({ JWT_SECRET: '', PORT: '5971' });
    assert.strictEqual(res.code, 1, `Expected exit code 1, got ${res.code}`);
    assert.ok(
      res.stderr.includes('Configuration Error: JWT_SECRET environment variable is required'),
      `Unexpected stderr: ${res.stderr}`
    );
    assert.strictEqual(res.stdout.includes('Server is running'), false, 'Server must not listen');
  });

  // Test 3: server.js fails immediately when JWT_SECRET="   "
  await runTest('3. server.js fails startup immediately with exit code 1 when JWT_SECRET is whitespace-only', async () => {
    const res = await spawnServerWithEnv({ JWT_SECRET: '   ', PORT: '5972' });
    assert.strictEqual(res.code, 1, `Expected exit code 1, got ${res.code}`);
    assert.ok(res.stderr.includes('Configuration Error: JWT_SECRET environment variable is required'));
  });

  // Test 4: server.js starts cleanly when JWT_SECRET is configured via .env
  await runTest('4. server.js starts cleanly when JWT_SECRET is configured', async () => {
    const cleanEnv = { ...process.env, PORT: '5973' };
    delete cleanEnv.JWT_SECRET; // let dotenv load from backend/.env
    const res = await spawnServerWithEnv(cleanEnv, 8000);
    assert.strictEqual(res.code, 0, `Expected clean startup, stderr: ${res.stderr}`);
    assert.ok(res.stdout.includes('Server is running on port 5973'));
    assert.strictEqual(res.stderr.includes('JWT_SECRET'), false);
  });

  // Test 5: Zero hardcoded default secret fallback anywhere in backend/
  await runTest('5. Zero hardcoded JWT fallback secret strings remain in backend/', async () => {
    const forbidden = ['zakat_calc_default', '_secure_secret_2026'].join('');
    const scan = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scan(full);
        else if (/\.js$/i.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          assert.strictEqual(text.includes(forbidden), false, `Forbidden fallback found in ${full}`);
        }
      }
    };
    scan(backendDir);
  });

  console.log('════════════════════════════════════════════════════════════════════');
  console.log(`🎉 SUMMARY: ${passed}/${total} JWT STARTUP TESTS PASSED`);
  console.log('════════════════════════════════════════════════════════════════════\n');
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
