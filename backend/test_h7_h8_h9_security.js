require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const crypto = require('crypto');
const axios = require('axios');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const connectDB = require('./config/db');
const app = require('./app');
const User = require('./models/User');
const { clearOtpCooldown } = require('./controllers/authController');
const {
  getEmailDeliveryConfiguration,
  setMockEmailSender
} = require('./services/passwordResetEmailService');

async function runTests() {
  let server;
  const createdEmails = [];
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

  const origEnv = {
    NODE_ENV: process.env.NODE_ENV,
    EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
    ENABLE_DEV_RESET_PREVIEW: process.env.ENABLE_DEV_RESET_PREVIEW,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_SECURE: process.env.SMTP_SECURE,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    FRONTEND_URL: process.env.FRONTEND_URL,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS
  };
  const origFetch = global.fetch;

  try {
    await connectDB();

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseURL = `http://127.0.0.1:${port}`;

    const tag = `h789_${Date.now()}`;
    const localEmail = `${tag}_local@example.com`;
    const googleEmail = `${tag}_google@example.com`;
    const password = 'ValidPassword123!';
    createdEmails.push(localEmail, googleEmail);

    const hashedPassword = await bcrypt.hash(password, 10);
    await User.create([
      {
        name: 'H789 Local User',
        email: localEmail,
        password: hashedPassword,
        authProvider: 'local',
        role: 'user'
      },
      {
        name: 'H789 Google User',
        email: googleEmail,
        googleId: `gid_${tag}`,
        authProvider: 'google',
        role: 'user'
      }
    ]);

    console.log(`\n--- Running H7, H8, H9 Security Regression Suite (${baseURL}) ---\n`);

    // =========================================================================
    // H7: FORGOT PASSWORD EMAIL SERVICE
    // =========================================================================
    await runCase('H7.1: Valid reset request & unknown email with mocked provider (200 anti-enumeration)', async () => {
      let dispatched = null;
      setMockEmailSender(async (payload) => {
        dispatched = payload;
        return { success: true, id: 'mock_ok' };
      });

      const resValid = await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: localEmail },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      assert.strictEqual(resValid.status, 200);
      assert.ok(dispatched && dispatched.email === localEmail);
      assert.ok(/^\d{6}$/.test(dispatched.otp));

      dispatched = null;
      const resUnknown = await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: `unknown_${tag}@example.com` },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      assert.strictEqual(resUnknown.status, 200);
      assert.strictEqual(resUnknown.data.message, resValid.data.message);
      assert.strictEqual(dispatched, null);
    });

    await runCase('H7.2: Disabled email provider returns uniform 503 without generating OTP or leaking account state', async () => {
      setMockEmailSender(null);
      clearOtpCooldown(localEmail);
      await User.updateOne(
        { email: localEmail },
        { $unset: { resetOtpHash: '', resetOtpSalt: '', resetOtpExpires: '', resetOtpLastSentAt: '', resetPasswordToken: '', resetPasswordExpires: '' } }
      );

      process.env.NODE_ENV = 'production';
      process.env.EMAIL_PROVIDER = 'disabled';
      process.env.ENABLE_DEV_RESET_PREVIEW = 'false';

      for (const targetEmail of [localEmail, `unknown_${tag}@example.com`, googleEmail]) {
        let errRes = null;
        try {
          await axios.post(
            `${baseURL}/api/auth/forgot-password`,
            { email: targetEmail },
            { headers: { 'x-forwarded-for': '203.0.113.10', 'x-bypass-rate-limit': 'true' } }
          );
        } catch (e) {
          errRes = e.response;
        }
        assert.ok(errRes, `Expected 503 for ${targetEmail}`);
        assert.strictEqual(errRes.status, 503);
        assert.strictEqual(errRes.data.success, false);
        assert.ok(!errRes.data.resetUrl && !errRes.data.token);
      }

      const dbUser = await User.findOne({ email: localEmail }).select('+resetOtpHash +resetPasswordToken');
      assert.ok(!dbUser.resetOtpHash && !dbUser.resetPasswordToken, 'No OTP or reset token should be stored when provider is disabled');
    });

    await runCase('H7.3: Missing email configuration (EMAIL_PROVIDER=smtp or resend without keys) refuses 200 lie and returns 503', async () => {
      setMockEmailSender(null);
      process.env.NODE_ENV = 'production';
      process.env.EMAIL_PROVIDER = 'resend';
      delete process.env.RESEND_API_KEY;
      delete process.env.EMAIL_FROM;

      const cfg = getEmailDeliveryConfiguration();
      assert.strictEqual(cfg.active, false);
      assert.strictEqual(cfg.reason, 'missing_email_configuration');
      assert.deepStrictEqual(cfg.missingEnvVars, ['RESEND_API_KEY', 'EMAIL_FROM']);

      process.env.EMAIL_PROVIDER = 'smtp';
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_PORT;
      delete process.env.SMTP_USER;
      delete process.env.SMTP_PASS;
      const smtpCfg = getEmailDeliveryConfiguration();
      assert.strictEqual(smtpCfg.active, false);
      assert.strictEqual(smtpCfg.reason, 'missing_email_configuration');
      assert.ok(smtpCfg.missingEnvVars.includes('SMTP_HOST') && smtpCfg.missingEnvVars.includes('SMTP_PASS'));

      process.env.EMAIL_PROVIDER = 'resend';

      let errRes = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: localEmail },
          { headers: { 'x-forwarded-for': '203.0.113.11' } }
        );
      } catch (e) {
        errRes = e.response;
      }
      assert.strictEqual(errRes?.status, 503);
      const dbUser = await User.findOne({ email: localEmail }).select('+resetPasswordToken');
      assert.ok(!dbUser.resetPasswordToken);
    });

    await runCase('H7.4: Unsupported EMAIL_PROVIDER value safely returns 503 instead of silent success', async () => {
      setMockEmailSender(null);
      process.env.NODE_ENV = 'production';
      process.env.EMAIL_PROVIDER = 'nonexistent_provider';

      let status = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: localEmail },
          { headers: { 'x-forwarded-for': '203.0.113.12' } }
        );
      } catch (e) {
        status = e.response?.status;
      }
      assert.strictEqual(status, 503);
    });

    await runCase('H7.5: Active Resend configuration dispatches via API and rolls back DB token on provider HTTP failure', async () => {
      setMockEmailSender(null);
      process.env.NODE_ENV = 'production';
      process.env.EMAIL_PROVIDER = 'resend';
      process.env.RESEND_API_KEY = 're_test_mock_key';
      process.env.EMAIL_FROM = 'noreply@example.com';

      // Provider HTTP 500 failure -> 500 response & DB token rolled back
      global.fetch = async () => ({ ok: false, status: 500, json: async () => ({ message: 'Provider error' }) });
      let failStatus = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: localEmail },
          { headers: { 'x-forwarded-for': '203.0.113.13' } }
        );
      } catch (e) {
        failStatus = e.response?.status;
      }
      assert.strictEqual(failStatus, 500);
      const afterFail = await User.findOne({ email: localEmail }).select('+resetPasswordToken');
      assert.ok(!afterFail.resetPasswordToken, 'Dangling token must be rolled back when provider fails');

      // Provider HTTP 200 success -> 200 generic response & valid hashed token saved
      let capturedFetch = null;
      global.fetch = async (url, opts) => {
        capturedFetch = { url, opts };
        return { ok: true, status: 200, json: async () => ({ id: 'email_123' }) };
      };
      const okRes = await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: localEmail },
        { headers: { 'x-forwarded-for': '203.0.113.14' } }
      );
      assert.strictEqual(okRes.status, 200);
      assert.strictEqual(capturedFetch.url, 'https://api.resend.com/emails');
      const afterOk = await User.findOne({ email: localEmail }).select('+resetOtpHash +resetOtpExpires');
      assert.ok(afterOk.resetOtpHash && afterOk.resetOtpExpires);
    });

    await runCase('H7.6: Expired and invalid reset tokens are rejected with HTTP 400', async () => {
      const rawExpired = crypto.randomBytes(32).toString('hex');
      const hashedExpired = crypto.createHash('sha256').update(rawExpired).digest('hex');
      await User.updateOne(
        { email: localEmail },
        { resetPasswordToken: hashedExpired, resetPasswordExpires: Date.now() - 60000 }
      );

      for (const tok of [rawExpired, 'invalid_nonexistent_token_123']) {
        let status = null;
        try {
          await axios.post(
            `${baseURL}/api/auth/reset-password/${tok}`,
            { password: 'NewPassword999!' },
            { headers: { 'x-forwarded-for': '203.0.113.15' } }
          );
        } catch (e) {
          status = e.response?.status;
        }
        assert.strictEqual(status, 400);
      }
    });

    // Restore test env for H8 & H9
    global.fetch = origFetch;
    setMockEmailSender(null);
    process.env.NODE_ENV = 'test';
    process.env.EMAIL_PROVIDER = origEnv.EMAIL_PROVIDER;
    process.env.ENABLE_DEV_RESET_PREVIEW = origEnv.ENABLE_DEV_RESET_PREVIEW;

    // =========================================================================
    // H8: LOGIN, GOOGLE AUTH, FORGOT & RESET RATE LIMITING
    // =========================================================================
    await runCase('H8.1: Successful logins do NOT lock out legitimate users, while 10 failed logins trigger 429', async () => {
      const testIp = '198.51.100.81';
      // 12 successful logins should ALL succeed because skipSuccessfulRequests=true
      for (let i = 0; i < 12; i++) {
        const res = await axios.post(
          `${baseURL}/api/auth/login`,
          { email: localEmail, password },
          { headers: { 'x-forwarded-for': testIp } }
        );
        assert.strictEqual(res.status, 200);
      }

      // Now simulate 10 failed login attempts from same IP -> 401
      for (let i = 0; i < 10; i++) {
        let status = null;
        try {
          await axios.post(
            `${baseURL}/api/auth/login`,
            { email: i % 2 === 0 ? localEmail : `ghost_${i}@example.com`, password: 'WrongPassword!' },
            { headers: { 'x-forwarded-for': testIp } }
          );
        } catch (e) {
          status = e.response?.status;
        }
        assert.strictEqual(status, 401, `Attempt ${i + 1} should return 401`);
      }

      // Attempt #11 -> HTTP 429 with generic message and Retry-After header
      let limitedErr = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/login`,
          { email: localEmail, password: 'WrongPassword!' },
          { headers: { 'x-forwarded-for': testIp } }
        );
      } catch (e) {
        limitedErr = e.response;
      }
      assert.strictEqual(limitedErr?.status, 429);
      assert.ok(limitedErr.headers['retry-after'], 'Missing Retry-After header');
      assert.ok(!limitedErr.data.message.includes(localEmail), '429 message must remain generic');

      // Different IP & unrelated health endpoint remain completely unblocked
      const otherIpLogin = await axios.post(
        `${baseURL}/api/auth/login`,
        { email: localEmail, password },
        { headers: { 'x-forwarded-for': '198.51.100.82' } }
      );
      assert.strictEqual(otherIpLogin.status, 200);

      const healthRes = await axios.get(`${baseURL}/api/health`, {
        headers: { 'x-forwarded-for': testIp }
      });
      assert.strictEqual(healthRes.status, 200);
    });

    await runCase('H8.2: Google auth endpoints rate-limit invalid token floods (429) while allowing valid logins', async () => {
      const googleIp = '198.51.100.83';
      const validMockToken = `mock_google_token:${JSON.stringify({
        sub: `gid_${tag}`,
        email: googleEmail,
        name: 'H789 Google User'
      })}`;

      // Valid Google login passes
      const okRes = await axios.post(
        `${baseURL}/api/auth/google/login`,
        { credential: validMockToken },
        { headers: { 'x-forwarded-for': googleIp } }
      );
      assert.strictEqual(okRes.status, 200);

      // 20 invalid token probes -> 401
      for (let i = 0; i < 20; i++) {
        let status = null;
        try {
          await axios.post(
            `${baseURL}/api/auth/google`,
            { credential: 'invalid.token.value', mode: 'login' },
            { headers: { 'x-forwarded-for': googleIp } }
          );
        } catch (e) {
          status = e.response?.status;
        }
        assert.strictEqual(status, 401);
      }

      // Probe #21 across /google/login -> 429 (unified scope)
      let gLimited = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/google/login`,
          { credential: 'invalid.token.value' },
          { headers: { 'x-forwarded-for': googleIp } }
        );
      } catch (e) {
        gLimited = e.response;
      }
      assert.strictEqual(gLimited?.status, 429);
      assert.ok(gLimited.headers['retry-after']);
    });

    await runCase('H8.3: Forgot-password (max 5) and reset-password (max 10) enforce 429 limits', async () => {
      const fpIp = '198.51.100.84';
      setMockEmailSender(async () => ({ success: true, id: 'ok' }));
      for (let i = 0; i < 5; i++) {
        await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: `fp_${i}@example.com` },
          { headers: { 'x-forwarded-for': fpIp } }
        );
      }
      let fpStatus = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: 'fp_blocked@example.com' },
          { headers: { 'x-forwarded-for': fpIp } }
        );
      } catch (e) { fpStatus = e.response?.status; }
      assert.strictEqual(fpStatus, 429);

      const rpIp = '198.51.100.85';
      for (let i = 0; i < 10; i++) {
        try {
          await axios.post(
            `${baseURL}/api/auth/reset-password/bad_tok_${i}`,
            { password: 'ValidPassword123!' },
            { headers: { 'x-forwarded-for': rpIp } }
          );
        } catch { /* expected 400 */ }
      }
      let rpStatus = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/reset-password/bad_tok_11`,
          { password: 'ValidPassword123!' },
          { headers: { 'x-forwarded-for': rpIp } }
        );
      } catch (e) { rpStatus = e.response?.status; }
      assert.strictEqual(rpStatus, 429);
    });

    // =========================================================================
    // H9: CORS SECURITY
    // =========================================================================
    await runCase('H9.1: Untrusted & null origins are rejected (403) with ZERO ACAO/ACAC reflection even in non-production', async () => {
      process.env.FRONTEND_URL = 'https://zakat-calc-example.vercel.app';
      process.env.ALLOWED_ORIGINS = '*'; // Wildcard must NEVER be added

      const allowedSet = app.locals.getAllowedOrigins();
      assert.ok(!allowedSet.has('*'), 'Wildcard * must never enter CORS allowlist');
      assert.ok(allowedSet.has('https://zakat-calc-example.vercel.app'));

      for (const badOrigin of ['https://evil-attacker.com', 'https://not-allowed.vercel.app', 'null']) {
        for (const envMode of ['development', 'production']) {
          process.env.NODE_ENV = envMode;

          // Preflight OPTIONS
          let preflightErr = null;
          try {
            await axios.options(`${baseURL}/api/auth/login`, {
              headers: {
                Origin: badOrigin,
                'Access-Control-Request-Method': 'POST'
              }
            });
          } catch (e) {
            preflightErr = e.response;
          }
          assert.strictEqual(preflightErr?.status, 403, `Expected 403 on OPTIONS for ${badOrigin} (${envMode})`);
          assert.strictEqual(preflightErr.headers['access-control-allow-origin'], undefined);
          assert.strictEqual(preflightErr.headers['access-control-allow-credentials'], undefined);

          // Actual request
          let reqErr = null;
          try {
            await axios.get(`${baseURL}/api/health`, {
              headers: { Origin: badOrigin }
            });
          } catch (e) {
            reqErr = e.response;
          }
          assert.strictEqual(reqErr?.status, 403, `Expected 403 on GET for ${badOrigin} (${envMode})`);
          assert.strictEqual(reqErr.headers['access-control-allow-origin'], undefined);
          assert.strictEqual(reqErr.headers['access-control-allow-credentials'], undefined);
        }
      }
      process.env.NODE_ENV = 'test';
    });

    await runCase('H9.2: Allowlisted production Vercel and localhost origins succeed with credentials and preflight OPTIONS', async () => {
      process.env.NODE_ENV = 'production';
      process.env.FRONTEND_URL = 'https://zakat-calc-example.vercel.app/'; // trailing slash normalized
      delete process.env.ALLOWED_ORIGINS;

      for (const goodOrigin of [
        'https://zakat-calc-example.vercel.app',
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'http://localhost:3000'
      ]) {
        const optRes = await axios.options(`${baseURL}/api/auth/google`, {
          headers: {
            Origin: goodOrigin,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'Content-Type, Authorization'
          }
        });
        assert.strictEqual(optRes.status, 204);
        assert.strictEqual(optRes.headers['access-control-allow-origin'], goodOrigin);
        assert.strictEqual(optRes.headers['access-control-allow-credentials'], 'true');

        const getRes = await axios.get(`${baseURL}/api/health`, {
          headers: { Origin: goodOrigin }
        });
        assert.strictEqual(getRes.status, 200);
        assert.strictEqual(getRes.headers['access-control-allow-origin'], goodOrigin);
        assert.strictEqual(getRes.headers['access-control-allow-credentials'], 'true');
      }

      // Google login still works from allowlisted origin
      const mockToken = `mock_google_token:${JSON.stringify({
        sub: `gid_${tag}`,
        email: googleEmail,
        name: 'H789 Google User'
      })}`;
      process.env.NODE_ENV = 'test'; // allow mock_google_token helper
      const gRes = await axios.post(
        `${baseURL}/api/auth/google`,
        { credential: mockToken, mode: 'login' },
        {
          headers: {
            Origin: 'https://zakat-calc-example.vercel.app',
            'x-forwarded-for': '198.51.100.89'
          }
        }
      );
      assert.strictEqual(gRes.status, 200);
      assert.strictEqual(gRes.headers['access-control-allow-origin'], 'https://zakat-calc-example.vercel.app');
      assert.strictEqual(gRes.headers['access-control-allow-credentials'], 'true');
    });

    console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    global.fetch = origFetch;
    setMockEmailSender(null);
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await User.deleteMany({ email: { $in: createdEmails } });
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
