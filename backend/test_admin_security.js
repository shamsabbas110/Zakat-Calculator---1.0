/**
 * test_admin_security.js
 * Phase 1 Security Audit Test Suite (C1 + C2 Remediation)
 * Verifies:
 * 1. Unauthenticated requests to all admin endpoints return 401.
 * 2. Normal authenticated users accessing admin endpoints receive 403.
 * 3. Client-supplied role/isAdmin tampering cannot elevate privileges.
 * 4. Authorized admin accounts can publish/access admin endpoints.
 * 5. Invalid/negative/non-finite/unreasonable rate payloads return 400.
 * 6. Zero occurrences of the old hardcoded admin password in source or built dist/.
 */

require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
const fs = require('fs');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const axios = require('axios');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const app = require('./app');
const User = require('./models/User');
const PastRate = require('./models/PastRate');

async function runAdminSecurityTests() {
  console.log('════════════════════════════════════════════════════════════════════');
  console.log('🛡️  ADMIN SECURITY REMEDIATION TEST SUITE (C1 + C2)');
  console.log('════════════════════════════════════════════════════════════════════\n');

  await connectDB();
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();
  const baseURL = `http://localhost:${port}`;
  console.log(`✅ Test server started on ${baseURL}`);

  const ts = Date.now();
  const normalEmail = `normal_user_${ts}@example.com`;
  const adminEmail = `admin_user_${ts}@example.com`;
  const testPassword = 'SecurePass@123!';
  const isolatedTestDate = '2099-01-15';

  let normalToken = null;
  let adminToken = null;
  let passed = 0;
  let total = 0;

  async function runTest(name, fn) {
    total++;
    console.log(`\n--- ${name} ---`);
    try {
      await fn();
      console.log(`  ✅ PASSED: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAILED: ${name}`);
      console.error(`     ${err.message}`);
    }
  }

  try {
    // Setup normal user (attempting privilege escalation via registration body)
    const regNormal = await axios.post(`${baseURL}/api/auth/register`, {
      name: 'Ordinary User',
      email: normalEmail,
      password: testPassword,
      role: 'admin' // Must be ignored by backend
    });
    assert.strictEqual(regNormal.data.user.role, 'user', 'Register must ignore client-supplied role');
    normalToken = regNormal.data.token;

    // Setup temporary test admin directly in DB (for isolated test run only)
    const hashedPassword = await bcrypt.hash(testPassword, 10);
    await User.create({
      name: 'Test Admin',
      email: adminEmail,
      password: hashedPassword,
      authProvider: 'local',
      role: 'admin'
    });
    const loginAdmin = await axios.post(`${baseURL}/api/auth/login`, {
      email: adminEmail,
      password: testPassword
    });
    assert.strictEqual(loginAdmin.data.user.role, 'admin');
    adminToken = loginAdmin.data.token;

    // Test 1: Unauthenticated admin API requests return 401
    await runTest('1. Unauthenticated requests to all admin endpoints return 401', async () => {
      const endpoints = [
        { url: '/api/zakat/admin/update-rates', body: {} },
        { url: '/api/zakat/admin/update-rates-manual', body: { date: isolatedTestDate, goldRatePerGram: 8000, silverRatePerGram: 100 } },
        { url: '/api/zakat/update-manual-rates', body: { goldRate: 8000, silverRate: 100 } }
      ];

      for (const ep of endpoints) {
        try {
          await axios.post(`${baseURL}${ep.url}`, ep.body);
          throw new Error(`Expected 401 for unauthenticated ${ep.url}`);
        } catch (err) {
          assert.strictEqual(err.response?.status, 401, `Expected 401 on ${ep.url}, got ${err.response?.status}`);
        }
      }
      console.log('  All 3 admin endpoints reject unauthenticated requests with 401.');
    });

    // Test 2: Normal authenticated user receives 403 Forbidden
    await runTest('2. Authenticated non-admin user receives 403 on all admin endpoints', async () => {
      const endpoints = [
        { url: '/api/zakat/admin/update-rates', body: { role: 'admin', isAdmin: true } },
        { url: '/api/zakat/admin/update-rates-manual', body: { date: isolatedTestDate, goldRatePerGram: 8000, silverRatePerGram: 100, role: 'admin' } },
        { url: '/api/zakat/update-manual-rates', body: { goldRate: 8000, silverRate: 100, role: 'admin' } }
      ];

      for (const ep of endpoints) {
        try {
          await axios.post(`${baseURL}${ep.url}`, ep.body, {
            headers: { Authorization: `Bearer ${normalToken}` }
          });
          throw new Error(`Expected 403 for non-admin on ${ep.url}`);
        } catch (err) {
          assert.strictEqual(err.response?.status, 403, `Expected 403 on ${ep.url}, got ${err.response?.status}`);
        }
      }
      console.log('  All 3 admin endpoints enforce role === "admin" and reject normal users with 403.');
    });

    // Test 3: /api/auth/me exposes verified role accurately
    await runTest('3. /api/auth/me returns verified server-side role for normal vs admin user', async () => {
      const meNormal = await axios.get(`${baseURL}/api/auth/me`, {
        headers: { Authorization: `Bearer ${normalToken}` }
      });
      assert.strictEqual(meNormal.data.user.role, 'user');

      const meAdmin = await axios.get(`${baseURL}/api/auth/me`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      assert.strictEqual(meAdmin.data.user.role, 'admin');
      console.log('  Verified /api/auth/me accurately reflects server-side roles.');
    });

    // Test 4: Server-side rate validation rejects invalid/negative/extreme values
    await runTest('4. Server-side validation rejects invalid, negative, non-finite, and unreasonable rates', async () => {
      const invalidPayloads = [
        { date: isolatedTestDate, goldRatePerGram: -500, silverRatePerGram: 100 },
        { date: isolatedTestDate, goldRatePerGram: 8000, silverRatePerGram: 0 },
        { date: isolatedTestDate, goldRatePerGram: 'not-a-number', silverRatePerGram: 100 },
        { date: isolatedTestDate, goldRatePerGram: 99999999, silverRatePerGram: 100 },
        { date: 'invalid-date', goldRatePerGram: 8000, silverRatePerGram: 100 }
      ];

      for (const payload of invalidPayloads) {
        try {
          await axios.post(`${baseURL}/api/zakat/admin/update-rates-manual`, payload, {
            headers: { Authorization: `Bearer ${adminToken}` }
          });
          throw new Error(`Expected 400 for invalid payload: ${JSON.stringify(payload)}`);
        } catch (err) {
          assert.strictEqual(err.response?.status, 400, `Expected 400, got ${err.response?.status}`);
        }
      }
      console.log('  All 5 invalid rate/date payloads rejected with HTTP 400.');
    });

    // Test 5: Authorized admin can publish manual rates cleanly
    await runTest('5. Authorized admin can publish valid manual rates', async () => {
      const res = await axios.post(
        `${baseURL}/api/zakat/admin/update-rates-manual`,
        {
          date: isolatedTestDate,
          goldRatePerGram: 9500.5,
          silverRatePerGram: 112.25
        },
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.success, true);

      const saved = await PastRate.findOne({ date: new Date(`${isolatedTestDate}T00:00:00.000Z`) }).lean();
      assert.ok(saved, 'Saved test rate must exist in MongoDB');
      assert.strictEqual(saved.goldRatePerGram, 9500.5);
      assert.strictEqual(saved.silverRatePerGram, 112.25);
      console.log('  Authorized admin rate publish verified on isolated test date.');
    });

    // Test 6: Hardcoded old password absent from frontend source & production build
    await runTest('6. Old hardcoded admin password absent from frontend source and dist/ bundle', async () => {
      const forbidden = ['admin', '110'].join('');
      const scanDir = (dir) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            scanDir(full);
          } else if (/\.(js|jsx|css|html)$/i.test(entry.name)) {
            const content = fs.readFileSync(full, 'utf8');
            assert.strictEqual(
              content.includes(forbidden),
              false,
              `Forbidden hardcoded credential detected in ${full}`
            );
          }
        }
      };

      const frontendSrc = path.join(__dirname, '..', 'frontend', 'src');
      const frontendDist = path.join(__dirname, '..', 'frontend', 'dist');
      scanDir(frontendSrc);
      assert.ok(fs.existsSync(frontendDist), 'frontend/dist must exist (run npm run build first)');
      scanDir(frontendDist);
      console.log('  Zero occurrences of legacy hardcoded password in frontend/src and frontend/dist.');
    });

  } finally {
    console.log('\n🧹 Cleaning up test user and isolated test rate...');
    await User.deleteMany({ email: { $in: [normalEmail, adminEmail] } });
    await PastRate.deleteOne({ date: new Date(`${isolatedTestDate}T00:00:00.000Z`) });
    await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
  }

  console.log('\n════════════════════════════════════════════════════════════════════');
  console.log(`🎉 SUMMARY: ${passed}/${total} ADMIN SECURITY TESTS PASSED`);
  console.log('════════════════════════════════════════════════════════════════════\n');

  process.exit(passed === total ? 0 : 1);
}

runAdminSecurityTests().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
