require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const connectDB = require('./config/db');
const app = require('./app');
const User = require('./models/User');
const PastZakatRecord = require('./models/PastZakatRecord');
const imagekit = require('./config/imagekit');
const authController = require('./controllers/authController');
const { getJwtSecret } = require('./config/jwt');
const {
  generatePasswordResetEmailHtml,
  escapeHtml
} = require('./services/passwordResetEmailService');

const buildMultipartBody = (boundary, fieldName, filename, mimeType, fileBuffer) => {
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return Buffer.concat([head, fileBuffer, tail]);
};

async function runTests() {
  let server;
  const createdEmails = [];
  const origUpload = imagekit.upload;
  const origVerifyIdToken = authController.googleClient.verifyIdToken;
  const origEnv = {
    NODE_ENV: process.env.NODE_ENV,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID
  };

  let passed = 0;
  let failed = 0;
  const runCase = async (name, fn) => {
    try {
      await fn();
      console.log(`PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${name} -> ${err.message}`);
      failed++;
    }
  };

  try {
    await connectDB();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseURL = `http://127.0.0.1:${server.address().port}`;

    const tag = `phase7_${Date.now()}`;
    const userEmail = `${tag}_user@example.com`;
    const googleEmail = `${tag}_google@example.com`;
    createdEmails.push(userEmail, googleEmail);

    const hashedPassword = await bcrypt.hash('TestPass123!', 10);
    const nowSec = Math.floor(Date.now() / 1000);
    const userDoc = await User.create({
      name: 'Phase 7 User',
      email: userEmail,
      password: hashedPassword,
      authProvider: 'local',
      role: 'user',
      passwordChangedAt: new Date((nowSec - 60) * 1000)
    });

    await User.create({
      name: 'Phase 7 Google User',
      email: googleEmail,
      googleId: `gid_${tag}`,
      authProvider: 'google',
      role: 'user'
    });

    const validJwt = jwt.sign(
      { id: userDoc._id, email: userDoc.email, role: 'user', iat: nowSec },
      getJwtSecret(),
      { expiresIn: '1h' }
    );
    const revokedPreChangeJwt = jwt.sign(
      { id: userDoc._id, email: userDoc.email, role: 'user', iat: nowSec - 300 },
      getJwtSecret(),
      { expiresIn: '1h' }
    );
    const expiredJwt = jwt.sign(
      { id: userDoc._id, email: userDoc.email, role: 'user', iat: nowSec - 7200 },
      getJwtSecret(),
      { expiresIn: '1s' }
    );

    const feHelpersUrl = pathToFileURL(path.resolve(__dirname, '../frontend/src/utils/historyTotals.js')).href;
    const { formatMissedYearDisplay } = await import(feHelpersUrl);
    const readFe = (relPath) => fs.readFileSync(path.resolve(__dirname, '../frontend', relPath), 'utf8');

    // ─── Fix 1: optionalAuth passwordChangedAt revocation ─────────────────────
    await runCase('Fix 1: optionalAuth preserves guest/valid JWT and blocks revoked pre-reset JWT on /calculate-past', async () => {
      const samplePayload = { years: [{ yearLabel: '1446 AH', hijriYear: 1446, totalWealth: 200000, droppedBelowNisab: false }] };

      // 1a. No Authorization header -> guest calculation without saving
      const guestRes = await axios.post(`${baseURL}/api/zakat/calculate-past`, samplePayload);
      assert.strictEqual(guestRes.status, 200);
      assert.strictEqual(guestRes.data.savedRecord, null);

      // 1b. Invalid & Expired JWT -> treated anonymously without saving
      const invalidRes = await axios.post(`${baseURL}/api/zakat/calculate-past`, samplePayload, {
        headers: { Authorization: 'Bearer not.a.valid.jwt' }
      });
      assert.strictEqual(invalidRes.status, 200);
      assert.strictEqual(invalidRes.data.savedRecord, null);

      const expiredRes = await axios.post(`${baseURL}/api/zakat/calculate-past`, samplePayload, {
        headers: { Authorization: `Bearer ${expiredJwt}` }
      });
      assert.strictEqual(expiredRes.status, 200);
      assert.strictEqual(expiredRes.data.savedRecord, null);

      // 1c. JWT issued BEFORE passwordChangedAt -> revoked, must NOT attach userId or persist DB record
      const countBefore = await PastZakatRecord.countDocuments({ userId: userDoc._id });
      const revokedRes = await axios.post(`${baseURL}/api/zakat/calculate-past`, samplePayload, {
        headers: { Authorization: `Bearer ${revokedPreChangeJwt}` }
      });
      assert.strictEqual(revokedRes.status, 200);
      assert.strictEqual(revokedRes.data.savedRecord, null);
      const countAfterRevoked = await PastZakatRecord.countDocuments({ userId: userDoc._id });
      assert.strictEqual(countAfterRevoked, countBefore, 'Revoked JWT must not create PastZakatRecord');

      // 1d. Revoked JWT on /current still calculates anonymously (does not convert optionalAuth into 401)
      const currentRevoked = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: 200000,
        goldGm: 0,
        silverGm: 0,
        isOneYearComplete: true
      }, {
        headers: { Authorization: `Bearer ${revokedPreChangeJwt}` }
      });
      assert.strictEqual(currentRevoked.status, 200);
      assert.strictEqual(currentRevoked.data.zakatAmount, 5000);

      // 1e. Valid JWT issued AFTER passwordChangedAt -> attaches user and persists record
      const validRes = await axios.post(`${baseURL}/api/zakat/calculate-past`, samplePayload, {
        headers: { Authorization: `Bearer ${validJwt}` }
      });
      assert.strictEqual(validRes.status, 200);
      assert.ok(validRes.data.savedRecord && String(validRes.data.savedRecord.userId) === String(userDoc._id));
    });

    // ─── Fix 2: Receipt upload resource & content protection ─────────────────
    await runCase('Fix 2: /upload-receipt enforces auth, size limit (413), MIME/ext/magic-bytes (400), and malformed multipart handling', async () => {
      let uploadCalls = 0;
      imagekit.upload = async ({ fileName }) => {
        uploadCalls++;
        return { url: `https://ik.imagekit.io/test/${fileName}` };
      };

      const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
      const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

      // 2a. Unauthenticated -> 401
      const b1 = '----TestBoundary1';
      let err401 = null;
      try {
        await axios.post(`${baseURL}/api/zakat/upload-receipt`, buildMultipartBody(b1, 'receiptImage', 'r.png', 'image/png', validPng), {
          headers: { 'Content-Type': `multipart/form-data; boundary=${b1}` }
        });
      } catch (e) { err401 = e.response; }
      assert.strictEqual(err401?.status, 401);

      // 2b. Valid PNG & JPEG -> 200
      const okPng = await axios.post(`${baseURL}/api/zakat/upload-receipt`, buildMultipartBody(b1, 'receiptImage', 'receipt.png', 'image/png', validPng), {
        headers: { Authorization: `Bearer ${validJwt}`, 'Content-Type': `multipart/form-data; boundary=${b1}` }
      });
      assert.strictEqual(okPng.status, 200);
      assert.strictEqual(okPng.data.success, true);

      const okJpeg = await axios.post(`${baseURL}/api/zakat/upload-receipt`, buildMultipartBody(b1, 'receiptImage', 'receipt.jpg', 'image/jpeg', validJpeg), {
        headers: { Authorization: `Bearer ${validJwt}`, 'Content-Type': `multipart/form-data; boundary=${b1}` }
      });
      assert.strictEqual(okJpeg.status, 200);
      assert.strictEqual(uploadCalls, 2);

      // 2c. Unsupported MIME type (image/svg+xml) -> 400
      let errMime = null;
      try {
        await axios.post(`${baseURL}/api/zakat/upload-receipt`, buildMultipartBody(b1, 'receiptImage', 'r.svg', 'image/svg+xml', Buffer.from('<svg></svg>')), {
          headers: { Authorization: `Bearer ${validJwt}`, 'Content-Type': `multipart/form-data; boundary=${b1}` }
        });
      } catch (e) { errMime = e.response; }
      assert.strictEqual(errMime?.status, 400);

      // 2d. Unsupported extension (.exe labeled as image/png) -> 400
      let errExt = null;
      try {
        await axios.post(`${baseURL}/api/zakat/upload-receipt`, buildMultipartBody(b1, 'receiptImage', 'evil.exe', 'image/png', validPng), {
          headers: { Authorization: `Bearer ${validJwt}`, 'Content-Type': `multipart/form-data; boundary=${b1}` }
        });
      } catch (e) { errExt = e.response; }
      assert.strictEqual(errExt?.status, 400);

      // 2e. Spoofed magic bytes (.png / image/png containing HTML script) -> 400
      let errMagic = null;
      try {
        await axios.post(`${baseURL}/api/zakat/upload-receipt`, buildMultipartBody(b1, 'receiptImage', 'fake.png', 'image/png', Buffer.from('<script>alert(1)</script>')), {
          headers: { Authorization: `Bearer ${validJwt}`, 'Content-Type': `multipart/form-data; boundary=${b1}` }
        });
      } catch (e) { errMagic = e.response; }
      assert.strictEqual(errMagic?.status, 400);

      // 2f. Oversized file (> 5MB) -> 413
      const bigPng = Buffer.concat([validPng, Buffer.alloc(5 * 1024 * 1024 + 100, 0x01)]);
      let errSize = null;
      try {
        await axios.post(`${baseURL}/api/zakat/upload-receipt`, buildMultipartBody(b1, 'receiptImage', 'huge.png', 'image/png', bigPng), {
          headers: { Authorization: `Bearer ${validJwt}`, 'Content-Type': `multipart/form-data; boundary=${b1}` },
          maxBodyLength: Infinity
        });
      } catch (e) { errSize = e.response; }
      assert.strictEqual(errSize?.status, 413);

      // 2g. Missing file -> 400
      let errMissing = null;
      try {
        await axios.post(`${baseURL}/api/zakat/upload-receipt`, Buffer.from(`--${b1}\r\nContent-Disposition: form-data; name="note"\r\n\r\nhello\r\n--${b1}--\r\n`), {
          headers: { Authorization: `Bearer ${validJwt}`, 'Content-Type': `multipart/form-data; boundary=${b1}` }
        });
      } catch (e) { errMissing = e.response; }
      assert.strictEqual(errMissing?.status, 400);

      // 2h. Malformed multipart request -> 400 (not 500)
      let errMalformed = null;
      try {
        await axios.post(`${baseURL}/api/zakat/upload-receipt`, Buffer.from('corrupt-multipart-payload'), {
          headers: { Authorization: `Bearer ${validJwt}`, 'Content-Type': 'multipart/form-data; boundary=nonexistent' }
        });
      } catch (e) { errMalformed = e.response; }
      assert.strictEqual(errMalformed?.status, 400);
      assert.strictEqual(uploadCalls, 2, 'Blocked uploads must never invoke imagekit.upload');
    });

    // ─── Fix 3: Email HTML Escaping ─────────────────────────────────────────
    await runCase('Fix 3: generatePasswordResetEmailHtml escapes HTML tags, quotes, ampersands, and script strings', async () => {
      assert.strictEqual(escapeHtml(`A & B <tag> "q" 's'`), 'A &amp; B &lt;tag&gt; &quot;q&quot; &#39;s&#39;');
      const maliciousName = `Shams <script>alert("xss")</script> & <img src=x onerror='alert(1)'>`;
      const html = generatePasswordResetEmailHtml({
        name: maliciousName,
        resetUrl: 'https://example.com/reset-password/abc123'
      });
      assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
      assert.ok(html.includes('&amp; &lt;img src=x onerror=&#39;alert(1)&#39;&gt;'));
      assert.ok(!html.includes('<script>'));
      assert.ok(!html.includes('<img src=x'));
      assert.ok(html.includes('href="https://example.com/reset-password/abc123"'));
    });

    // ─── Fix 4: Partial missing historical rate UI ──────────────────────────
    await runCase('Fix 4: MissedZakat displays N/A / Rate Data Missing instead of ₹0.00 for rateMissing years while keeping genuine zero years at ₹0.00', async () => {
      const missedSrc = readFe('src/pages/MissedZakat.jsx');
      assert.ok(missedSrc.includes('formatMissedYearDisplay'), 'MissedZakat.jsx must use formatMissedYearDisplay');

      const mixed = [
        { year: 1444, rateMissing: false, userWealth: 25000, nisab: 53590.29, zakatAmount: 0, status: 'Below Nisab' },
        { year: 1445, rateMissing: true, userWealth: null, nisab: null, zakatAmount: null, status: 'Rate Data Missing' },
        { year: 1446, rateMissing: false, userWealth: 200000, nisab: 53590.29, zakatAmount: 5000, status: 'Eligible' }
      ];

      const zeroRes = formatMissedYearDisplay(mixed[0]);
      assert.strictEqual(zeroRes.isRateMissing, false);
      assert.strictEqual(zeroRes.zakatText, '₹0.00');
      assert.ok(zeroRes.detailsText.includes('₹25,000.00'));

      const missingRes = formatMissedYearDisplay(mixed[1]);
      assert.strictEqual(missingRes.isRateMissing, true);
      assert.strictEqual(missingRes.zakatText, 'N/A');
      assert.ok(!missingRes.detailsText.includes('₹0.00'));
      assert.ok(missingRes.detailsText.includes('Rate Data Missing'));

      const eligibleRes = formatMissedYearDisplay(mixed[2]);
      assert.strictEqual(eligibleRes.isRateMissing, false);
      assert.strictEqual(eligibleRes.zakatText, '₹5,000.00');
    });

    // ─── Fix 5 & Fix 6: Enter key guard & remaining label associations ──────
    await runCase('Fix 5 & Fix 6: CurrentZakat prevents Enter submit on #hasHawl and Auth/ForgotPassword/ResetPassword connect htmlFor/id labels', async () => {
      const currSrc = readFe('src/pages/CurrentZakat.jsx');
      assert.ok(currSrc.includes("e.target?.id === 'hasHawl'") && currSrc.includes('e.stopPropagation()'), 'CurrentZakat must guard Enter on #hasHawl');

      const authSrc = readFe('src/pages/Auth.jsx');
      assert.ok(authSrc.includes('htmlFor="auth-name"') && authSrc.includes('id="auth-name"'));
      assert.ok(authSrc.includes('htmlFor="auth-email"') && authSrc.includes('id="auth-email"'));
      assert.ok(authSrc.includes('htmlFor="auth-password"') && authSrc.includes('id="auth-password"'));

      const forgotSrc = readFe('src/pages/ForgotPassword.jsx');
      assert.ok(forgotSrc.includes('htmlFor="forgot-email"') && forgotSrc.includes('id="forgot-email"'));

      const resetSrc = readFe('src/pages/ResetPassword.jsx');
      assert.ok(resetSrc.includes('htmlFor="reset-password"') && resetSrc.includes('id="reset-password"'));
      assert.ok(resetSrc.includes('htmlFor="reset-confirm-password"') && resetSrc.includes('id="reset-confirm-password"'));
    });

    // ─── Fix 7: Google Client ID configuration & audience guard ─────────────
    await runCase('Fix 7: Google auth enforces configured audience in production, rejects mismatch (401), returns 503 if unconfigured, and keeps mock tests working', async () => {
      // 7a. Existing mock_google_token works in NODE_ENV=test
      process.env.NODE_ENV = 'test';
      const mockRes = await axios.post(`${baseURL}/api/auth/google`, {
        credential: `mock_google_token:${JSON.stringify({ sub: `gid_${tag}`, email: googleEmail, name: 'Phase 7 Google User' })}`,
        mode: 'login'
      }, { headers: { 'x-forwarded-for': '198.51.100.1' } });
      assert.strictEqual(mockRes.status, 200);
      assert.ok(mockRes.data.token);

      // 7b. Missing GOOGLE_CLIENT_ID in NODE_ENV=production returns 503 and does not call verifyIdToken with undefined audience
      process.env.NODE_ENV = 'production';
      delete process.env.GOOGLE_CLIENT_ID;
      let verifyCalls = 0;
      authController.googleClient.verifyIdToken = async () => {
        verifyCalls++;
        return { getPayload: () => ({ sub: `gid_${tag}`, email: googleEmail }) };
      };

      let missingRes = null;
      try {
        await axios.post(`${baseURL}/api/auth/google`, {
          credential: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
          mode: 'login'
        }, { headers: { 'x-forwarded-for': '198.51.100.2' } });
      } catch (e) { missingRes = e.response; }
      assert.strictEqual(missingRes?.status, 503);
      assert.strictEqual(verifyCalls, 0);

      // 7c. Configured audience passes expected client ID and succeeds; wrong audience rejects with 401
      process.env.GOOGLE_CLIENT_ID = 'expected-google-client-id.apps.googleusercontent.com';
      let capturedAudience = null;
      authController.googleClient.verifyIdToken = async ({ audience }) => {
        capturedAudience = audience;
        return { getPayload: () => ({ sub: `gid_${tag}`, email: googleEmail, aud: audience }) };
      };

      const validAudRes = await axios.post(`${baseURL}/api/auth/google`, {
        credential: 'valid.google.jwt',
        mode: 'login'
      }, { headers: { 'x-forwarded-for': '198.51.100.3' } });
      assert.strictEqual(validAudRes.status, 200);
      assert.strictEqual(capturedAudience, 'expected-google-client-id.apps.googleusercontent.com');

      authController.googleClient.verifyIdToken = async ({ audience }) => {
        assert.strictEqual(audience, 'expected-google-client-id.apps.googleusercontent.com');
        throw new Error('Wrong recipient, payload audience != requiredAudience');
      };
      let wrongAudRes = null;
      try {
        await axios.post(`${baseURL}/api/auth/google`, {
          credential: 'wrong.audience.jwt',
          mode: 'login'
        }, { headers: { 'x-forwarded-for': '198.51.100.4' } });
      } catch (e) { wrongAudRes = e.response; }
      assert.strictEqual(wrongAudRes?.status, 401);
    });

    console.log(`\nSummary: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    imagekit.upload = origUpload;
    authController.googleClient.verifyIdToken = origVerifyIdToken;
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    const users = await User.find({ email: { $in: createdEmails } }).select('_id').lean();
    const ids = users.map((u) => u._id);
    if (ids.length > 0) {
      await PastZakatRecord.deleteMany({ userId: { $in: ids } });
      await User.deleteMany({ _id: { $in: ids } });
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
