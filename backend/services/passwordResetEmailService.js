/**
 * passwordResetEmailService.js
 * Independent service for password reset emails.
 * Supports configurable providers with delivery disabled pending domain verification.
 */

const nodemailer = require('nodemailer');
const { maskEmail } = require('./emailService');

// Internal test hook for capturing mock email dispatches in automated test suites
let mockEmailSender = null;

const setMockEmailSender = (fn) => {
  mockEmailSender = fn;
};

const hasMockEmailSender = () => {
  return typeof mockEmailSender === 'function';
};

/**
 * Escape HTML special characters so user-controlled text cannot be interpreted as HTML markup.
 */
const escapeHtml = (value) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
};

/**
 * Generate a responsive, professional HTML 6-digit OTP Password Reset Email
 */
const generatePasswordResetOtpEmailHtml = ({ name, otp }) => {
  const cleanName = (name && typeof name === 'string') ? name.trim() : '';
  const escapedName = cleanName ? escapeHtml(cleanName) : '';
  const greeting = escapedName ? `Assalamu Alaikum, ${escapedName}!` : 'Assalamu Alaikum!';
  const safeOtp = escapeHtml(typeof otp === 'string' ? otp.trim() : '');

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Password Reset Verification Code - Zakat Calculator</title>
  <style>
    body {
      margin: 0;
      padding: 0;
      background-color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #334155;
      -webkit-font-smoothing: antialiased;
    }
    table { border-spacing: 0; }
    td { padding: 0; }
    @media only screen and (max-width: 600px) {
      .email-container { width: 100% !important; padding: 16px 12px !important; }
      .email-card { padding: 24px 20px !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #334155;">
  <table width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#f8fafc" style="background-color: #f8fafc; padding: 32px 12px;">
    <tr>
      <td align="center">
        <table class="email-container" width="560" border="0" cellpadding="0" cellspacing="0" style="max-width: 560px; width: 100%;">
          <tr>
            <td align="center" style="padding-bottom: 24px;">
              <h1 style="margin: 0; font-size: 26px; font-weight: 700; color: #166534; letter-spacing: -0.01em;">
                Zakat Calculator
              </h1>
            </td>
          </tr>
          <tr>
            <td class="email-card" bgcolor="#ffffff" style="background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 36px 32px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
              <h2 style="margin: 0 0 16px; font-size: 20px; font-weight: 700; color: #166534; line-height: 1.3;">
                ${greeting}
              </h2>
              <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.6; color: #0f172a;">
                Use the 6-digit verification code below to reset your Zakat Calculator password:
              </p>
              <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin: 24px 0;">
                <tr>
                  <td align="center" style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 10px; padding: 18px 16px;">
                    <span style="font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace; font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #166534;">
                      ${safeOtp}
                    </span>
                  </td>
                </tr>
              </table>
              <p style="margin: 0 0 20px; font-size: 14px; line-height: 1.6; color: #475569;">
                This code expires in <strong>5 minutes</strong> and can only be used once. Do not share this code with anyone.
              </p>
              <div style="background-color: #f8fafc; border-left: 4px solid #166534; border-radius: 4px; padding: 12px 16px; margin-bottom: 24px;">
                <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #475569;">
                  <strong>Note:</strong> If you did not request a password reset, you can safely ignore this email. Your password will remain unchanged.
                </p>
              </div>
              <table border="0" cellpadding="0" cellspacing="0" style="border-top: 1px solid #e2e8f0; width: 100%; padding-top: 20px;">
                <tr>
                  <td>
                    <p style="margin: 0 0 4px; font-size: 14px; color: #64748b;">Warm regards,</p>
                    <p style="margin: 0; font-size: 15px; font-weight: 600; color: #0f172a;">Team Zakat Calculator</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-top: 24px; padding-bottom: 8px; font-size: 12px; line-height: 1.6; color: #64748b;">
              <p style="margin: 0 0 4px; font-weight: 600; color: #475569;">Zakat Calculator</p>
              <p style="margin: 0 0 4px; font-size: 12px; color: #94a3b8;">This is an automated security notification. Please do not reply directly to this email.</p>
              <p style="margin: 0; font-size: 12px; color: #94a3b8;">© ${new Date().getFullYear()} Zakat Calculator. All rights reserved.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
};

/**
 * Generate a responsive, professional HTML Password Reset Email (legacy link template)
 */
const generatePasswordResetEmailHtml = ({ name, resetUrl }) => {
  const cleanName = (name && typeof name === 'string') ? name.trim() : '';
  const escapedName = cleanName ? escapeHtml(cleanName) : '';
  const greeting = escapedName ? `Assalamu Alaikum, ${escapedName}!` : 'Assalamu Alaikum!';
  const safeResetUrl = escapeHtml(typeof resetUrl === 'string' ? resetUrl.trim() : '');

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Reset Your Password - Zakat Calculator</title>
  <style>
    body {
      margin: 0;
      padding: 0;
      background-color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #334155;
      -webkit-font-smoothing: antialiased;
    }
    table {
      border-spacing: 0;
    }
    td {
      padding: 0;
    }
    @media only screen and (max-width: 600px) {
      .email-container {
        width: 100% !important;
        padding: 16px 12px !important;
      }
      .email-card {
        padding: 24px 20px !important;
      }
      .cta-button {
        display: block !important;
        width: 100% !important;
        text-align: center !important;
        box-sizing: border-box !important;
      }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #334155;">
  <!-- Background Wrapper -->
  <table width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#f8fafc" style="background-color: #f8fafc; padding: 32px 12px;">
    <tr>
      <td align="center">
        <!-- Main Email Container (Max 560px) -->
        <table class="email-container" width="560" border="0" cellpadding="0" cellspacing="0" style="max-width: 560px; width: 100%;">
          
          <!-- BRAND HEADER -->
          <tr>
            <td align="center" style="padding-bottom: 24px;">
              <h1 style="margin: 0; font-size: 26px; font-weight: 700; color: #166534; letter-spacing: -0.01em;">
                Zakat Calculator
              </h1>
            </td>
          </tr>

          <!-- MAIN CARD BODY -->
          <tr>
            <td class="email-card" bgcolor="#ffffff" style="background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 36px 32px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
              
              <!-- Greeting -->
              <h2 style="margin: 0 0 16px; font-size: 20px; font-weight: 700; color: #166534; line-height: 1.3;">
                ${greeting}
              </h2>

              <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.6; color: #0f172a;">
                We received a request to reset the password for your Zakat Calculator account.
              </p>

              <p style="margin: 0 0 24px; font-size: 15px; line-height: 1.6; color: #475569;">
                Click the secure button below to set a new password. For your security, this link is valid for <strong>15 minutes</strong>:
              </p>

              <!-- CTA Button -->
              <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom: 26px;">
                <tr>
                  <td align="center">
                    <a href="${safeResetUrl}" target="_blank" class="cta-button" style="display: inline-block; background-color: #166534; color: #ffffff; font-weight: 600; font-size: 15px; text-decoration: none; padding: 13px 36px; border-radius: 8px; text-align: center;">
                      Reset Password
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Expiry & Security Notice -->
              <div style="background-color: #f8fafc; border-left: 4px solid #166534; border-radius: 4px; padding: 12px 16px; margin-bottom: 24px;">
                <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #475569;">
                  <strong>Note:</strong> If you did not request a password reset, you can safely ignore this email. Your current password will remain unchanged and your account is secure.
                </p>
              </div>

              <!-- Fallback plain URL -->
              <p style="margin: 0 0 6px; font-size: 13px; color: #64748b;">
                If the button above does not work, copy and paste this link into your browser:
              </p>
              <p style="margin: 0 0 24px; font-size: 12px; word-break: break-all; color: #166534;">
                <a href="${safeResetUrl}" target="_blank" style="color: #166534;">${safeResetUrl}</a>
              </p>

              <table border="0" cellpadding="0" cellspacing="0" style="border-top: 1px solid #e2e8f0; width: 100%; padding-top: 20px;">
                <tr>
                  <td>
                    <p style="margin: 0 0 4px; font-size: 14px; color: #64748b;">Warm regards,</p>
                    <p style="margin: 0; font-size: 15px; font-weight: 600; color: #0f172a;">Team Zakat Calculator</p>
                  </td>
                </tr>
              </table>

            </td>
          </tr>

          <!-- FOOTER -->
          <tr>
            <td align="center" style="padding-top: 24px; padding-bottom: 8px; font-size: 12px; line-height: 1.6; color: #64748b;">
              <p style="margin: 0 0 4px; font-weight: 600; color: #475569;">
                Zakat Calculator
              </p>
              <p style="margin: 0 0 4px; font-size: 12px; color: #94a3b8;">
                This is an automated security notification. Please do not reply directly to this email.
              </p>
              <p style="margin: 0; font-size: 12px; color: #94a3b8;">
                © ${new Date().getFullYear()} Zakat Calculator. All rights reserved.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
};

/**
 * Inspect whether password reset email delivery is currently configured and enabled.
 * Never returns secret values; reports only configuration status and missing variable names.
 */
const getEmailDeliveryConfiguration = () => {
  if (hasMockEmailSender()) {
    return { active: true, mode: 'mock' };
  }

  const provider = (process.env.EMAIL_PROVIDER || 'disabled').toLowerCase().trim();
  const nodeEnv = process.env.NODE_ENV || 'development';
  if (nodeEnv === 'development' && process.env.ENABLE_DEV_RESET_PREVIEW === 'true') {
    return { active: true, mode: 'dev_preview' };
  }

  if (!provider || provider === 'disabled') {
    return {
      active: false,
      reason: 'email_provider_disabled',
      missingEnvVars: ['EMAIL_PROVIDER']
    };
  }

  if (provider === 'smtp') {
    const host = (process.env.SMTP_HOST || '').trim();
    const rawPort = (process.env.SMTP_PORT || '').trim();
    const port = Number(rawPort);
    const user = (process.env.SMTP_USER || '').trim();
    const pass = (process.env.SMTP_PASS || '').trim();
    const emailFrom = (process.env.EMAIL_FROM || '').trim();

    const missingEnvVars = [];
    if (!host) missingEnvVars.push('SMTP_HOST');
    if (!rawPort || !Number.isInteger(port) || port < 1 || port > 65535) missingEnvVars.push('SMTP_PORT');
    if (!user) missingEnvVars.push('SMTP_USER');
    if (!pass) missingEnvVars.push('SMTP_PASS');
    if (!emailFrom) missingEnvVars.push('EMAIL_FROM');

    if (missingEnvVars.length > 0) {
      return {
        active: false,
        reason: 'missing_email_configuration',
        missingEnvVars
      };
    }

    return { active: true, mode: 'smtp' };
  }

  if (provider === 'resend') {
    const apiKey = (process.env.RESEND_API_KEY || process.env.EMAIL_API_KEY || '').trim();
    const emailFrom = (process.env.EMAIL_FROM || '').trim();
    const missingEnvVars = [];
    if (!apiKey) missingEnvVars.push('RESEND_API_KEY');
    if (!emailFrom) missingEnvVars.push('EMAIL_FROM');

    if (missingEnvVars.length > 0) {
      return {
        active: false,
        reason: 'missing_email_configuration',
        missingEnvVars
      };
    }

    return { active: true, mode: 'resend' };
  }

  return {
    active: false,
    reason: 'unsupported_email_provider',
    missingEnvVars: []
  };
};

/**
 * Dispatch Password Reset Email
 *
 * @param {Object} options
 * @param {string} options.email - Target recipient email
 * @param {string} options.name - Recipient user name
 * @param {string} options.resetUrl - Full reset URL with token
 * @returns {Promise<{ success: boolean, reason?: string, id?: string }>}
 */
const sendPasswordResetEmail = async ({ email, name, otp, resetUrl }) => {
  try {
    if (!email || typeof email !== 'string') {
      return { success: false, reason: 'invalid_email' };
    }

    const html = otp
      ? generatePasswordResetOtpEmailHtml({ name, otp })
      : generatePasswordResetEmailHtml({ name, resetUrl });
    const subject = otp
      ? 'Password Reset Verification Code - Zakat Calculator'
      : 'Reset Your Password - Zakat Calculator';

    // 1. If a test mock is registered, call it
    if (mockEmailSender) {
      return await mockEmailSender({ email, name, otp, resetUrl, html, subject });
    }

    const config = getEmailDeliveryConfiguration();

    // 2. Development-only preview (strictly guarded: ONLY in development, NEVER in production)
    if (config.mode === 'dev_preview') {
      console.log(
        `[DevResetPreview] Password reset ${otp ? 'OTP' : 'link'} for ${maskEmail(email)}: ${otp || resetUrl}`
      );
      return {
        success: true,
        status: 'dev_preview_logged'
      };
    }

    // 3. Reject disabled, unconfigured, or unsupported email providers (never silently claim success)
    if (!config.active) {
      if (config.missingEnvVars && config.missingEnvVars.length > 0) {
        console.warn(`[PasswordResetEmailService] Delivery unavailable (${config.reason}); unconfigured: ${config.missingEnvVars.join(', ')}`);
      }
      return {
        success: false,
        reason: config.reason
      };
    }

    // 4. Nodemailer SMTP dispatch (e.g. Brevo smtp-relay.brevo.com:587)
    if (config.mode === 'smtp') {
      const host = (process.env.SMTP_HOST || '').trim();
      const port = Number((process.env.SMTP_PORT || '587').trim());
      const secure = String(process.env.SMTP_SECURE || 'false').trim().toLowerCase() === 'true';
      const user = (process.env.SMTP_USER || '').trim();
      const pass = (process.env.SMTP_PASS || '').trim();
      const from = (process.env.EMAIL_FROM || '').trim();

      const transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user, pass },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
      });

      const info = await transporter.sendMail({
        from,
        to: email,
        subject,
        html
      });

      return {
        success: true,
        status: 'dispatched',
        id: info?.messageId
      };
    }

    // 5. Resend HTTP API dispatch when explicitly enabled and configured
    if (config.mode === 'resend') {
      const apiKey = (process.env.RESEND_API_KEY || process.env.EMAIL_API_KEY || '').trim();
      const from = (process.env.EMAIL_FROM || '').trim();

      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject,
          html
        })
      });

      if (!response.ok) {
        console.error(`[PasswordResetEmailService] Provider rejected delivery with status ${response.status}`);
        return {
          success: false,
          reason: 'provider_delivery_failed'
        };
      }

      const data = await response.json().catch(() => ({}));
      return {
        success: true,
        status: 'dispatched',
        id: data.id
      };
    }

    return {
      success: false,
      reason: 'unsupported_email_provider'
    };

  } catch (error) {
    console.error('[PasswordResetEmailService] Dispatch error:', error.message);
    return { success: false, reason: 'provider_delivery_failed' };
  }
};

module.exports = {
  sendPasswordResetEmail,
  generatePasswordResetOtpEmailHtml,
  generatePasswordResetEmailHtml,
  escapeHtml,
  getEmailDeliveryConfiguration,
  setMockEmailSender,
  hasMockEmailSender
};
