/**
 * test_password_reset.js
 * Comprehensive Test Suite for the 6-Digit Email OTP Password Reset System
 */

require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const crypto = require('crypto');
const axios = require('axios');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');

const connectDB = require('./config/db');
const User = require('./models/User');
const app = require('./app');
const { clearOtpCooldown, hashOtpValue } = require('./controllers/authController');
const {
  setMockEmailSender,
  generatePasswordResetOtpEmailHtml
} = require('./services/passwordResetEmailService');

async function runPasswordResetTests() {
  console.log('====================================================================');
  console.log('TESTING 6-DIGIT EMAIL OTP PASSWORD RESET SYSTEM');
  console.log('====================================================================\n');

  await connectDB();

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseURL = `http://127.0.0.1:${port}`;
  console.log(`Test server started on ${baseURL}`);

  const timestamp = Date.now();
  const testRegisteredEmail = `otp_user_${timestamp}@example.com`;
  const testSecondEmail = `otp_user2_${timestamp}@example.com`;
  const testConcurrentEmail = `otp_conc_${timestamp}@example.com`;
  const googleOnlyEmail = `otp_google_${timestamp}@example.com`;
  const originalPassword = 'InitialSecurePassword123!';
  const newPassword = 'NewlyResetPassword456!';
  const createdEmails = [testRegisteredEmail, testSecondEmail, testConcurrentEmail, googleOnlyEmail];

  let lastDispatchedEmail = null;
  setMockEmailSender(async (data) => {
    lastDispatchedEmail = data;
    return { success: true, id: `mock_msg_${Date.now()}` };
  });

  const origCreateTransport = nodemailer.createTransport;
  let passed = 0;
  let total = 0;

  async function runCase(name, fn) {
    total++;
    try {
      await fn();
      console.log(`  PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  FAIL: ${name} -> ${err.stack || err.message}`);
    }
  }

  try {
    const hashedOriginal = await bcrypt.hash(originalPassword, 10);
    await User.create([
      {
        name: 'OTP Reset User',
        email: testRegisteredEmail,
        password: hashedOriginal,
        authProvider: 'local',
        role: 'user'
      },
      {
        name: 'OTP Second User',
        email: testSecondEmail,
        password: hashedOriginal,
        authProvider: 'local',
        role: 'user'
      },
      {
        name: 'OTP Concurrent User',
        email: testConcurrentEmail,
        password: hashedOriginal,
        authProvider: 'local',
        role: 'user'
      },
      {
        name: 'Google Only User',
        email: googleOnlyEmail,
        googleId: `gid_${timestamp}`,
        authProvider: 'google',
        role: 'user'
      }
    ]);

    let capturedOtp = null;
    let issuedResetToken = null;
    let preResetJwt = null;

    // Login before reset to later verify passwordChangedAt revocation
    const preLoginRes = await axios.post(`${baseURL}/api/auth/login`, {
      email: testRegisteredEmail,
      password: originalPassword
    });
    preResetJwt = preLoginRes.data.token;

    // 1. OTP Generation, 5-minute TTL, HMAC+Salted Storage, No Plaintext
    await runCase('1. Forgot password generates CSPRNG 6-digit OTP, stores HMAC+salted hash (never plaintext) with 5-minute expiry', async () => {
      lastDispatchedEmail = null;
      const res = await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: testRegisteredEmail },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.success, true);
      assert.ok(res.data.message.includes('If an account exists with this email'));
      assert.ok(!res.data.otp && !res.data.resetToken, 'API response must never expose OTP or reset token');

      assert.ok(lastDispatchedEmail && lastDispatchedEmail.email === testRegisteredEmail);
      assert.ok(/^\d{6}$/.test(lastDispatchedEmail.otp), `Expected 6-digit OTP, got ${lastDispatchedEmail.otp}`);
      assert.ok(lastDispatchedEmail.html.includes(lastDispatchedEmail.otp));
      assert.ok(lastDispatchedEmail.html.includes('5 minutes'));
      capturedOtp = lastDispatchedEmail.otp;

      const userDoc = await User.findOne({ email: testRegisteredEmail }).select(
        '+resetOtpHash +resetOtpSalt +resetOtpExpires +resetOtpAttempts +resetOtpLastSentAt'
      );
      assert.ok(userDoc.resetOtpHash && userDoc.resetOtpSalt);
      assert.notStrictEqual(userDoc.resetOtpHash, capturedOtp, 'Plaintext OTP must never be stored in DB');
      assert.strictEqual(
        userDoc.resetOtpHash,
        hashOtpValue(testRegisteredEmail, userDoc.resetOtpSalt, capturedOtp)
      );
      assert.strictEqual(userDoc.resetOtpAttempts, 0);

      const diffMins = (new Date(userDoc.resetOtpExpires).getTime() - Date.now()) / (60 * 1000);
      assert.ok(diffMins >= 4.5 && diffMins <= 5.5, `Expected ~5 min OTP TTL, got ${diffMins}`);
    });

    // 2. Resend Cooldown (60 seconds) + Anti-enumeration on Unknown & Google-Only Accounts
    await runCase('2. 60-second resend cooldown & uniform anti-enumeration for unknown and Google-only accounts', async () => {
      // Rapid resend for same registered email -> 429 cooldown
      let cooldownErr = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: testRegisteredEmail },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
      } catch (e) { cooldownErr = e.response; }
      assert.strictEqual(cooldownErr?.status, 429);
      assert.ok(cooldownErr.headers['retry-after']);

      // Unknown email -> identical 200 & zero dispatch, and 2nd probe within 60s -> same 429 cooldown
      lastDispatchedEmail = null;
      const unknownEmail = `unknown_${timestamp}@example.com`;
      const resUnreg = await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: unknownEmail },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      assert.strictEqual(resUnreg.status, 200);
      assert.ok(resUnreg.data.message.includes('If an account exists with this email'));
      assert.strictEqual(lastDispatchedEmail, null);

      let unregCooldownErr = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: unknownEmail },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
      } catch (e) { unregCooldownErr = e.response; }
      assert.strictEqual(unregCooldownErr?.status, 429);

      // Google-only account -> identical generic 200 (never leaks Google registration status or sends OTP)
      lastDispatchedEmail = null;
      const resGoogle = await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: googleOnlyEmail },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      assert.strictEqual(resGoogle.status, 200);
      assert.strictEqual(resGoogle.data.message, resUnreg.data.message);
      assert.strictEqual(lastDispatchedEmail, null);
      const googleDb = await User.findOne({ email: googleOnlyEmail }).select('+resetOtpHash');
      assert.ok(!googleDb.resetOtpHash);
    });

    // 3. Valid OTP verification -> single-use enforcement & 10-minute reset authorization token
    await runCase('3. Verify OTP issues short-lived hashed resetToken (10m) and enforces single-use OTP', async () => {
      const verifyRes = await axios.post(
        `${baseURL}/api/auth/verify-reset-otp`,
        { email: testRegisteredEmail, otp: capturedOtp },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      assert.strictEqual(verifyRes.status, 200);
      assert.strictEqual(verifyRes.data.success, true);
      assert.ok(typeof verifyRes.data.resetToken === 'string' && verifyRes.data.resetToken.length === 64);
      issuedResetToken = verifyRes.data.resetToken;

      const userAfterVerify = await User.findOne({ email: testRegisteredEmail }).select(
        '+resetOtpHash +resetOtpSalt +resetOtpExpires +resetPasswordToken +resetPasswordExpires'
      );
      assert.ok(!userAfterVerify.resetOtpHash && !userAfterVerify.resetOtpSalt && !userAfterVerify.resetOtpExpires);
      const expectedTokenHash = crypto.createHash('sha256').update(issuedResetToken).digest('hex');
      assert.strictEqual(userAfterVerify.resetPasswordToken, expectedTokenHash);
      const tokenDiffMins = (new Date(userAfterVerify.resetPasswordExpires).getTime() - Date.now()) / (60 * 1000);
      assert.ok(tokenDiffMins >= 9 && tokenDiffMins <= 10.5, `Expected ~10m resetToken TTL, got ${tokenDiffMins}`);

      // Re-using same OTP must fail cleanly with 400
      let reuseErr = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/verify-reset-otp`,
          { email: testRegisteredEmail, otp: capturedOtp },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
      } catch (e) { reuseErr = e.response; }
      assert.strictEqual(reuseErr?.status, 400);
    });

    // 4. Password Validation + Reset Completion + Single-Use Reset Token + JWT Revocation
    await runCase('4. Reset password enforces password rules, single-use resetToken, bcrypt hash, and passwordChangedAt revocation', async () => {
      // Cannot reset without token or with weak passwords
      for (const badBody of [
        { password: 'ValidPassword123!' },
        { resetToken: issuedResetToken, password: 'short' },
        { resetToken: issuedResetToken, password: '        ' },
        { resetToken: issuedResetToken, password: 'A'.repeat(129) },
        { resetToken: 'invalid_token_xyz', password: newPassword }
      ]) {
        let errStatus = null;
        try {
          await axios.post(`${baseURL}/api/auth/reset-password`, badBody, {
            headers: { 'x-bypass-rate-limit': 'true' }
          });
        } catch (e) { errStatus = e.response?.status; }
        assert.strictEqual(errStatus, 400);
      }

      // Ensure passwordChangedAt > preResetJwt.iat (1s margin)
      await new Promise((r) => setTimeout(r, 1100));

      const resetRes = await axios.post(
        `${baseURL}/api/auth/reset-password`,
        { resetToken: issuedResetToken, password: newPassword },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      assert.strictEqual(resetRes.status, 200);
      assert.strictEqual(resetRes.data.success, true);

      // Single-use resetToken cannot be used twice
      let tokenReuseStatus = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/reset-password`,
          { resetToken: issuedResetToken, password: 'AnotherValidPassword1!' },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
      } catch (e) { tokenReuseStatus = e.response?.status; }
      assert.strictEqual(tokenReuseStatus, 400);

      // Pre-reset JWT revoked by passwordChangedAt
      let revokedStatus = null;
      try {
        await axios.get(`${baseURL}/api/auth/me`, {
          headers: { Authorization: `Bearer ${preResetJwt}` }
        });
      } catch (e) { revokedStatus = e.response?.status; }
      assert.strictEqual(revokedStatus, 401);

      // Old password rejected, new password works
      let oldPwStatus = null;
      try {
        await axios.post(`${baseURL}/api/auth/login`, { email: testRegisteredEmail, password: originalPassword });
      } catch (e) { oldPwStatus = e.response?.status; }
      assert.strictEqual(oldPwStatus, 401);

      const newLogin = await axios.post(`${baseURL}/api/auth/login`, {
        email: testRegisteredEmail,
        password: newPassword
      });
      assert.strictEqual(newLogin.status, 200);
      assert.ok(newLogin.data.token);
    });

    // 5. Expired OTP & Expired Reset Authorization Token Rejections
    await runCase('5. Expired 6-digit OTP and expired resetToken are rejected with HTTP 400', async () => {
      clearOtpCooldown(testSecondEmail);
      lastDispatchedEmail = null;
      await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: testSecondEmail },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      const otp2 = lastDispatchedEmail.otp;

      await User.updateOne(
        { email: testSecondEmail },
        { $set: { resetOtpExpires: new Date(Date.now() - 1000) } }
      );
      let expiredOtpStatus = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/verify-reset-otp`,
          { email: testSecondEmail, otp: otp2 },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
      } catch (e) { expiredOtpStatus = e.response?.status; }
      assert.strictEqual(expiredOtpStatus, 400);

      // Expired resetToken
      const rawExpired = crypto.randomBytes(32).toString('hex');
      const hashedExpired = crypto.createHash('sha256').update(rawExpired).digest('hex');
      await User.updateOne(
        { email: testSecondEmail },
        { $set: { resetPasswordToken: hashedExpired, resetPasswordExpires: new Date(Date.now() - 60000) } }
      );
      let expiredTokStatus = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/reset-password`,
          { resetToken: rawExpired, password: 'ValidPassword789!' },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
      } catch (e) { expiredTokStatus = e.response?.status; }
      assert.strictEqual(expiredTokStatus, 400);
    });

    // 6. Five Incorrect OTP Attempts Lockout & Atomic Concurrent OTP Handling
    await runCase('6. Five incorrect OTP attempts wipe OTP cleanly & concurrent valid verifies issue at most 1 resetToken', async () => {
      clearOtpCooldown(testSecondEmail);
      await User.updateOne({ email: testSecondEmail }, { $unset: { resetOtpLastSentAt: 1 } });
      lastDispatchedEmail = null;
      await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: testSecondEmail },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      const validOtp = lastDispatchedEmail.otp;
      const wrongOtp = validOtp === '000000' ? '111111' : '000000';

      for (let attempt = 1; attempt <= 5; attempt++) {
        let s = null;
        try {
          await axios.post(
            `${baseURL}/api/auth/verify-reset-otp`,
            { email: testSecondEmail, otp: wrongOtp },
            { headers: { 'x-bypass-rate-limit': 'true' } }
          );
        } catch (e) { s = e.response?.status; }
        assert.strictEqual(s, 400);
      }

      // Even the previously valid OTP must now fail (locked/wiped after 5 wrong attempts)
      let afterLockStatus = null;
      try {
        await axios.post(
          `${baseURL}/api/auth/verify-reset-otp`,
          { email: testSecondEmail, otp: validOtp },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
      } catch (e) { afterLockStatus = e.response?.status; }
      assert.strictEqual(afterLockStatus, 400);

      // Concurrent verification of single valid OTP: strictly 1 succeeds, others return 400
      lastDispatchedEmail = null;
      await axios.post(
        `${baseURL}/api/auth/forgot-password`,
        { email: testConcurrentEmail },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      const concOtp = lastDispatchedEmail.otp;
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          axios.post(
            `${baseURL}/api/auth/verify-reset-otp`,
            { email: testConcurrentEmail, otp: concOtp },
            { headers: { 'x-bypass-rate-limit': 'true' } }
          )
        )
      );
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.strictEqual(fulfilled.length, 1, `Expected strictly 1 winner, got ${fulfilled.length}`);
      assert.strictEqual(rejected.length, 4);
      rejected.forEach((r) => assert.strictEqual(r.reason.response?.status, 400));
    });

    // 7. Nodemailer SMTP Config + Timeouts + Rollback + Disabled Guard + Dev Preview
    await runCase('7. Nodemailer SMTP timeouts/dispatch, rollback on SMTP failure, EMAIL_PROVIDER=disabled (503), and dev-only preview', async () => {
      setMockEmailSender(null);
      const origEnv = {
        NODE_ENV: process.env.NODE_ENV,
        EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
        ENABLE_DEV_RESET_PREVIEW: process.env.ENABLE_DEV_RESET_PREVIEW,
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_PORT: process.env.SMTP_PORT,
        SMTP_SECURE: process.env.SMTP_SECURE,
        SMTP_USER: process.env.SMTP_USER,
        SMTP_PASS: process.env.SMTP_PASS,
        EMAIL_FROM: process.env.EMAIL_FROM
      };

      try {
        // 7a. Production + EMAIL_PROVIDER=disabled -> 503 & zero DB OTP state
        process.env.NODE_ENV = 'production';
        process.env.EMAIL_PROVIDER = 'disabled';
        process.env.ENABLE_DEV_RESET_PREVIEW = 'false';
        clearOtpCooldown(testSecondEmail);
        await User.updateOne({ email: testSecondEmail }, { $unset: { resetOtpLastSentAt: 1, resetOtpHash: 1 } });

        let disabledStatus = null;
        try {
          await axios.post(
            `${baseURL}/api/auth/forgot-password`,
            { email: testSecondEmail },
            { headers: { 'x-bypass-rate-limit': 'true' } }
          );
        } catch (e) { disabledStatus = e.response?.status; }
        assert.strictEqual(disabledStatus, 503);

        // 7b. Production + ENABLE_DEV_RESET_PREVIEW=true -> strictly blocked (503)
        process.env.ENABLE_DEV_RESET_PREVIEW = 'true';
        let prodPreviewStatus = null;
        try {
          await axios.post(
            `${baseURL}/api/auth/forgot-password`,
            { email: testSecondEmail },
            { headers: { 'x-bypass-rate-limit': 'true' } }
          );
        } catch (e) { prodPreviewStatus = e.response?.status; }
        assert.strictEqual(prodPreviewStatus, 503);

        // 7c. Development + ENABLE_DEV_RESET_PREVIEW=true -> 200 & logs OTP only in console
        process.env.NODE_ENV = 'development';
        let devLogged = false;
        const origLog = console.log;
        console.log = (...args) => {
          if (args.join(' ').includes('[DevResetPreview]')) devLogged = true;
          origLog(...args);
        };
        const devRes = await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: testSecondEmail },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
        console.log = origLog;
        assert.strictEqual(devRes.status, 200);
        assert.strictEqual(devLogged, true);
        assert.ok(!devRes.data.otp);

        // 7d. Mocked Nodemailer SMTP failure -> 500 & full DB OTP rollback
        process.env.NODE_ENV = 'production';
        process.env.EMAIL_PROVIDER = 'smtp';
        process.env.ENABLE_DEV_RESET_PREVIEW = 'false';
        process.env.SMTP_HOST = 'smtp-relay.brevo.com';
        process.env.SMTP_PORT = '587';
        process.env.SMTP_SECURE = 'false';
        process.env.SMTP_USER = 'smtp_user@example.com';
        process.env.SMTP_PASS = 'mock_smtp_pass';
        process.env.EMAIL_FROM = 'Zakat Calculator <noreply@example.com>';
        clearOtpCooldown(testSecondEmail);
        await User.updateOne({ email: testSecondEmail }, { $unset: { resetOtpLastSentAt: 1, resetOtpHash: 1 } });

        let transportOpts = null;
        nodemailer.createTransport = (opts) => {
          transportOpts = opts;
          return {
            sendMail: async () => { throw new Error('SMTP connection timeout'); }
          };
        };

        let smtpFailStatus = null;
        try {
          await axios.post(
            `${baseURL}/api/auth/forgot-password`,
            { email: testSecondEmail },
            { headers: { 'x-bypass-rate-limit': 'true' } }
          );
        } catch (e) { smtpFailStatus = e.response?.status; }
        assert.strictEqual(smtpFailStatus, 500);
        assert.strictEqual(transportOpts.host, 'smtp-relay.brevo.com');
        assert.strictEqual(transportOpts.port, 587);
        assert.strictEqual(transportOpts.secure, false);
        assert.ok(transportOpts.connectionTimeout > 0 && transportOpts.greetingTimeout > 0 && transportOpts.socketTimeout > 0);

        const afterRollback = await User.findOne({ email: testSecondEmail }).select(
          '+resetOtpHash +resetOtpSalt +resetOtpExpires +resetOtpLastSentAt'
        );
        assert.ok(!afterRollback.resetOtpHash && !afterRollback.resetOtpSalt && !afterRollback.resetOtpExpires && !afterRollback.resetOtpLastSentAt);

        // 7e. Mocked Nodemailer SMTP success -> 200 & OTP HTML dispatched
        let sentMail = null;
        nodemailer.createTransport = () => ({
          sendMail: async (mail) => {
            sentMail = mail;
            return { messageId: 'brevo-msg-1' };
          }
        });
        const smtpOk = await axios.post(
          `${baseURL}/api/auth/forgot-password`,
          { email: testSecondEmail },
          { headers: { 'x-bypass-rate-limit': 'true' } }
        );
        assert.strictEqual(smtpOk.status, 200);
        assert.ok(sentMail && sentMail.to === testSecondEmail && sentMail.html.includes('5 minutes'));

        // Verify HTML escaping helper on OTP email template
        const escapedHtml = generatePasswordResetOtpEmailHtml({ name: '<script>alert(1)</script>', otp: '123456' });
        assert.ok(!escapedHtml.includes('<script>alert(1)</script>') && escapedHtml.includes('&lt;script&gt;'));
      } finally {
        nodemailer.createTransport = origCreateTransport;
        for (const [k, v] of Object.entries(origEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });

    // 8. Rate Limiting & Existing Auth Regressions (Signup, Login, Google Login)
    await runCase('8. IP rate limits (forgot/verify) & existing Google/local auth flows remain intact', async () => {
      setMockEmailSender(async () => ({ success: true, id: 'rl_ok' }));

      // Exhaust forgotPasswordLimiter (max: 5) on isolated IP
      let forgot429 = false;
      for (let i = 0; i < 6; i++) {
        try {
          await axios.post(
            `${baseURL}/api/auth/forgot-password`,
            { email: `rl_forgot_${i}_${timestamp}@example.com` },
            { headers: { 'x-forwarded-for': '198.51.100.71' } }
          );
        } catch (e) {
          if (e.response?.status === 429) { forgot429 = true; break; }
        }
      }
      assert.strictEqual(forgot429, true);

      // Exhaust verifyOtpLimiter (max: 15) on isolated IP
      let verify429 = false;
      for (let i = 0; i < 17; i++) {
        try {
          await axios.post(
            `${baseURL}/api/auth/verify-reset-otp`,
            { email: `rl_verify_${i}@example.com`, otp: '123456' },
            { headers: { 'x-forwarded-for': '198.51.100.72' } }
          );
        } catch (e) {
          if (e.response?.status === 429) { verify429 = true; break; }
        }
      }
      assert.strictEqual(verify429, true);

      // Existing Google login still works cleanly
      const gRes = await axios.post(
        `${baseURL}/api/auth/google`,
        {
          credential: `mock_google_token:${JSON.stringify({ sub: `gid_${timestamp}`, email: googleOnlyEmail, name: 'Google Only User' })}`,
          mode: 'login'
        },
        { headers: { 'x-bypass-rate-limit': 'true' } }
      );
      assert.strictEqual(gRes.status, 200);
      assert.strictEqual(gRes.data.user.authProvider, 'google');
    });

    console.log(`\nSummary: ${passed}/${total} tests passed.`);
    if (passed !== total) process.exitCode = 1;
  } finally {
    setMockEmailSender(null);
    nodemailer.createTransport = origCreateTransport;
    await User.deleteMany({ email: { $in: createdEmails } });
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
  }
}

runPasswordResetTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
