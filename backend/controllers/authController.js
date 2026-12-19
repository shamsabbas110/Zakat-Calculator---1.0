const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');
const User = require('../models/User');
const {
  sendPasswordResetEmail,
  getEmailDeliveryConfiguration
} = require('../services/passwordResetEmailService');
const { getJwtSecret } = require('../config/jwt');

const getConfiguredGoogleClientId = () => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (typeof clientId !== 'string' || !clientId.trim()) {
    return null;
  }
  return clientId.trim();
};

const googleClient = new OAuth2Client();
// RFC-compliant email regex: rejects abc, test@, @gmail.com, user@gmail, user@@gmail.com
const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

/**
 * Generate standard JWT Token for a user
 */
const generateToken = (user) => {
  return jwt.sign(
    {
      id: user._id,
      email: user.email,
      role: user.role
    },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
};

/**
 * Register with Email and Password
 * POST /api/auth/register
 */
const register = async (req, res) => {
  try {
    const { name, email, password } = req.body;

    // 1. Full Name Validation
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Full name is required.' });
    }
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      return res.status(400).json({ success: false, message: 'Full name must be at least 2 characters.' });
    }
    if (trimmedName.length > 80) {
      return res.status(400).json({ success: false, message: 'Full name cannot exceed 80 characters.' });
    }

    // 2. Email Validation & Normalization
    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
    }

    // 3. Password Validation (Never trim password)
    if (!password || typeof password !== 'string' || !password.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Password cannot be empty or whitespace only.'
      });
    }
    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters long.'
      });
    }
    if (password.length > 128) {
      return res.status(400).json({
        success: false,
        message: 'Password cannot exceed 128 characters.'
      });
    }

    // 4. Duplicate Check (HTTP 409 Conflict)
    const existingUser = await User.findOne({ email: normalizedEmail }).select('+password');
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email is already registered. Please log in.'
      });
    }

    // 5. Secure Password Hashing
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // 6. Create User Record
    const newUser = new User({
      name: trimmedName,
      email: normalizedEmail,
      password: hashedPassword,
      authProvider: 'local',
      role: 'user' // Default to normal user, never admin
    });

    await newUser.save();

    const token = generateToken(newUser);

    return res.status(201).json({
      success: true,
      message: 'Account registered successfully.',
      token,
      user: {
        id: newUser._id,
        name: newUser.name,
        email: newUser.email,
        avatar: newUser.avatar,
        role: newUser.role,
        authProvider: newUser.authProvider
      }
    });

  } catch (error) {
    console.error('Registration Error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error during registration.'
    });
  }
};

/**
 * Login with Email and Password
 * POST /api/auth/login
 */
const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // 1. Basic Presence Validation
    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required.'
      });
    }

    if (typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Invalid credentials format.'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.'
      });
    }

    if (password.length > 128) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.'
      });
    }

    // 2. Find User by Normalized Email
    const user = await User.findOne({ email: normalizedEmail }).select('+password');
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.'
      });
    }

    // 3. Check for Google-authenticated user without a local password
    if (!user.password) {
      if (user.authProvider === 'google' || user.googleId) {
        return res.status(400).json({
          success: false,
          message: 'This email is linked to Google Sign-In. Please click "Continue with Google".'
        });
      }
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.'
      });
    }

    // 4. Verify Password with bcrypt.compare
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.'
      });
    }

    // 5. Issue JWT on Success
    const token = generateToken(user);

    return res.status(200).json({
      success: true,
      message: 'Logged in successfully.',
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        avatar: user.avatar,
        role: user.role,
        authProvider: user.authProvider
      }
    });

  } catch (error) {
    console.error('Login Error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error during login.'
    });
  }
};

/**
 * Verify Google ID Token Helper
 * Strictly requires a configured GOOGLE_CLIENT_ID audience in non-mock verification paths.
 */
const verifyGoogleIdToken = async (credential) => {
  // Support mock tokens strictly in test mode for automated test suites
  if (process.env.NODE_ENV === 'test' && typeof credential === 'string' && credential.startsWith('mock_google_token:')) {
    const raw = credential.replace('mock_google_token:', '');
    return JSON.parse(raw);
  }

  const clientId = getConfiguredGoogleClientId();
  if (!clientId) {
    const cfgError = new Error('Google Sign-In is not configured on the server.');
    cfgError.code = 'GOOGLE_CLIENT_ID_MISSING';
    throw cfgError;
  }

  const ticket = await googleClient.verifyIdToken({
    idToken: credential,
    audience: clientId
  });
  return ticket.getPayload();
};

/**
 * Google OAuth Authentication (Separate Login and Sign Up Flows)
 * POST /api/auth/google
 * Body: { credential, mode: 'login' | 'signup' }
 */
const googleAuth = async (req, res) => {
  try {
    const credential = req.body.credential || req.body.idToken || req.body.token;
    const mode = (req.body.mode || 'login').toLowerCase().trim();

    if (!credential) {
      return res.status(400).json({
        success: false,
        message: 'Google ID token credential is required.'
      });
    }

    let payload;
    try {
      // Verify token cryptographically with Google's public certificates
      payload = await verifyGoogleIdToken(credential);
    } catch (verifyError) {
      if (verifyError.code === 'GOOGLE_CLIENT_ID_MISSING') {
        console.error('Google Auth Configuration Error:', verifyError.message);
        return res.status(503).json({
          success: false,
          message: 'Google authentication is temporarily unavailable.'
        });
      }
      console.error('Google Token Verification Failed:', verifyError.message);
      return res.status(401).json({
        success: false,
        message: 'Google authentication failed: Invalid or expired token.'
      });
    }

    const { sub: googleId, email, name, picture } = payload;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Google account does not provide an email address.'
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check if user already exists by googleId OR by email
    let user = await User.findOne({
      $or: [{ googleId }, { email: normalizedEmail }]
    });

    // ─────────────────────────────────────────────────────────────
    // FLOW 1: SIGN UP (Registration)
    // ─────────────────────────────────────────────────────────────
    if (mode === 'signup' || mode === 'register') {
      if (user) {
        return res.status(400).json({
          success: false,
          message: 'Account already exists. Please log in.'
        });
      }

      // Create new Google-authenticated user
      // Role is ALWAYS 'user' — Google sign-in never inherits admin privileges
      user = new User({
        name: name || normalizedEmail.split('@')[0],
        email: normalizedEmail,
        googleId,
        avatar: picture || '',
        authProvider: 'google',
        role: 'user'
      });

      await user.save();

      const token = generateToken(user);

      return res.status(201).json({
        success: true,
        message: 'Google account created successfully.',
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          avatar: user.avatar,
          role: user.role,
          authProvider: user.authProvider
        }
      });
    }

    // ─────────────────────────────────────────────────────────────
    // FLOW 2: LOGIN
    // ─────────────────────────────────────────────────────────────
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'Account not found. Please create an account first.'
      });
    }

    // Account exists: link googleId and update avatar if needed
    let hasChanges = false;

    if (!user.googleId) {
      user.googleId = googleId;
      hasChanges = true;
    }
    if (!user.avatar && picture) {
      user.avatar = picture;
      hasChanges = true;
    }
    if (!user.name && name) {
      user.name = name;
      hasChanges = true;
    }

    if (hasChanges) {
      await user.save();
    }

    const token = generateToken(user);

    return res.status(200).json({
      success: true,
      message: 'Logged in successfully.',
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        avatar: user.avatar,
        role: user.role,
        authProvider: user.authProvider
      }
    });

  } catch (error) {
    console.error('Google Auth Error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error during Google authentication.'
    });
  }
};

/**
 * Get Current Authenticated User Profile
 * GET /api/auth/me
 */
const getMe = async (req, res) => {
  try {
    // req.user is populated by requireAuth middleware
    res.status(200).json({
      success: true,
      user: {
        id: req.user._id,
        name: req.user.name,
        email: req.user.email,
        avatar: req.user.avatar,
        role: req.user.role,
        authProvider: req.user.authProvider,
        createdAt: req.user.createdAt
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Error fetching user profile.'
    });
  }
};

/**
 * Update Profile Name or Avatar
 * PUT /api/auth/profile
 */
const updateProfile = async (req, res) => {
  try {
    const { name, avatar } = req.body;
    const user = await User.findById(req.userId);

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (name && typeof name === 'string' && name.trim()) {
      if (name.trim().length > 100) {
        return res.status(400).json({ success: false, message: 'Name cannot exceed 100 characters.' });
      }
      user.name = name.trim();
    }
    if (avatar !== undefined && typeof avatar === 'string') {
      user.avatar = avatar;
    }

    await user.save();

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully.',
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        avatar: user.avatar,
        role: user.role,
        authProvider: user.authProvider
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Error updating profile.'
    });
  }
};

const OTP_EXPIRY_MS = 5 * 60 * 1000;          // 5 minutes
const OTP_MAX_ATTEMPTS = 5;                   // Max wrong attempts before lock/wipe
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;     // 60 seconds resend cooldown
const RESET_TOKEN_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes after OTP verification

// In-memory cooldown map keyed by normalized email to prevent account enumeration
// on unknown or Google-only emails during resend-cooldown checks.
const recentOtpCooldowns = new Map();
const MAX_OTP_COOLDOWN_ENTRIES = 5000;

const pruneOtpCooldowns = () => {
  const now = Date.now();
  for (const [key, expiresAt] of recentOtpCooldowns.entries()) {
    if (expiresAt <= now) recentOtpCooldowns.delete(key);
  }
  while (recentOtpCooldowns.size >= MAX_OTP_COOLDOWN_ENTRIES) {
    const oldestKey = recentOtpCooldowns.keys().next().value;
    recentOtpCooldowns.delete(oldestKey);
  }
};

const clearOtpCooldown = (email) => {
  if (typeof email === 'string' && email.trim()) {
    recentOtpCooldowns.delete(email.trim().toLowerCase());
  }
};

const hashOtpValue = (normalizedEmail, salt, otp) => {
  return crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${normalizedEmail}:${salt}:${otp}`)
    .digest('hex');
};

const verifyOtpConstantTime = (normalizedEmail, salt, candidateOtp, storedHashHex) => {
  if (!salt || !storedHashHex) return false;
  const candidateHex = hashOtpValue(normalizedEmail, salt, candidateOtp);
  const bufA = Buffer.from(candidateHex, 'hex');
  const bufB = Buffer.from(storedHashHex, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Forgot Password - Generate 6-Digit OTP & Dispatch Email
 * POST /api/auth/forgot-password
 */
const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.'
      });
    }

    // Delivery Guard BEFORE database lookup so disabled/unconfigured service
    // never creates OTPs or reveals account/provider state
    const deliveryConfig = getEmailDeliveryConfiguration();
    if (!deliveryConfig.active) {
      return res.status(503).json({
        success: false,
        message: 'Password reset via email is temporarily unavailable. Please contact support or try again later.'
      });
    }

    pruneOtpCooldowns();
    const now = Date.now();
    const memoryCooldownUntil = recentOtpCooldowns.get(normalizedEmail) || 0;
    if (memoryCooldownUntil > now) {
      const retryAfterSeconds = Math.max(1, Math.ceil((memoryCooldownUntil - now) / 1000));
      res.setHeader('Retry-After', retryAfterSeconds);
      return res.status(429).json({
        success: false,
        retryAfterSeconds,
        message: `Please wait ${retryAfterSeconds} seconds before requesting another verification code.`
      });
    }

    const user = await User.findOne({ email: normalizedEmail }).select(
      '+password +resetOtpHash +resetOtpSalt +resetOtpExpires +resetOtpAttempts +resetOtpLastSentAt +resetPasswordToken +resetPasswordExpires'
    );

    if (user?.resetOtpLastSentAt) {
      const dbCooldownUntil = user.resetOtpLastSentAt.getTime() + OTP_RESEND_COOLDOWN_MS;
      if (dbCooldownUntil > now) {
        recentOtpCooldowns.set(normalizedEmail, dbCooldownUntil);
        const retryAfterSeconds = Math.max(1, Math.ceil((dbCooldownUntil - now) / 1000));
        res.setHeader('Retry-After', retryAfterSeconds);
        return res.status(429).json({
          success: false,
          retryAfterSeconds,
          message: `Please wait ${retryAfterSeconds} seconds before requesting another verification code.`
        });
      }
    }

    const genericSuccessResponse = {
      success: true,
      message: 'If an account exists with this email, a 6-digit verification code has been sent.'
    };

    // Preserve uniform anti-enumeration response for unknown & Google-only accounts
    if (!user || (user.authProvider === 'google' && !user.password)) {
      recentOtpCooldowns.set(normalizedEmail, now + OTP_RESEND_COOLDOWN_MS);
      return res.status(200).json(genericSuccessResponse);
    }

    // Generate cryptographically secure 6-digit OTP & per-OTP random salt
    const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const otpSalt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtpValue(normalizedEmail, otpSalt, otp);

    user.resetOtpHash = otpHash;
    user.resetOtpSalt = otpSalt;
    user.resetOtpExpires = new Date(now + OTP_EXPIRY_MS);
    user.resetOtpAttempts = 0;
    user.resetOtpLastSentAt = new Date(now);
    // Clear any prior unconsumed reset authorization token when a new OTP is issued
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();

    recentOtpCooldowns.set(normalizedEmail, now + OTP_RESEND_COOLDOWN_MS);

    const dispatchResult = await sendPasswordResetEmail({
      email: user.email,
      name: user.name,
      otp
    });

    // If email delivery fails, safely roll back OTP and cooldown state immediately
    if (!dispatchResult || dispatchResult.success === false) {
      recentOtpCooldowns.delete(normalizedEmail);
      await User.updateOne(
        { _id: user._id },
        {
          $unset: {
            resetOtpHash: 1,
            resetOtpSalt: 1,
            resetOtpExpires: 1,
            resetOtpLastSentAt: 1
          },
          $set: { resetOtpAttempts: 0 }
        }
      );

      return res.status(500).json({
        success: false,
        message: 'Failed to send verification code email. Please try again later.'
      });
    }

    return res.status(200).json(genericSuccessResponse);

  } catch (error) {
    console.error('Forgot Password Error:', error);
    return res.status(500).json({
      success: false,
      message: 'An error occurred while processing your password reset request.'
    });
  }
};

/**
 * Verify 6-Digit Password Reset OTP & Issue Short-Lived Reset Authorization Token
 * POST /api/auth/verify-reset-otp
 */
const verifyResetOtp = async (req, res) => {
  try {
    const { email, otp } = req.body || {};

    if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim().toLowerCase())) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.'
      });
    }

    const cleanOtp = typeof otp === 'string' ? otp.trim() : '';
    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid 6-digit verification code.'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const now = new Date();

    // Atomically increment attempts only if OTP exists, is unexpired, and < max attempts
    const candidate = await User.findOneAndUpdate(
      {
        email: normalizedEmail,
        resetOtpHash: { $exists: true, $ne: null },
        resetOtpSalt: { $exists: true, $ne: null },
        resetOtpExpires: { $gt: now },
        resetOtpAttempts: { $lt: OTP_MAX_ATTEMPTS }
      },
      { $inc: { resetOtpAttempts: 1 } },
      { new: true }
    ).select('+password +resetOtpHash +resetOtpSalt +resetOtpExpires +resetOtpAttempts');

    if (!candidate || (candidate.authProvider === 'google' && !candidate.password)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification code.'
      });
    }

    const isMatch = verifyOtpConstantTime(
      normalizedEmail,
      candidate.resetOtpSalt,
      cleanOtp,
      candidate.resetOtpHash
    );

    if (!isMatch) {
      // Lock/wipe OTP immediately once maximum attempts (5) are exhausted
      if (candidate.resetOtpAttempts >= OTP_MAX_ATTEMPTS) {
        await User.updateOne(
          { _id: candidate._id, resetOtpHash: candidate.resetOtpHash },
          {
            $unset: { resetOtpHash: 1, resetOtpSalt: 1, resetOtpExpires: 1 },
            $set: { resetOtpAttempts: 0 }
          }
        );
      }
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification code.'
      });
    }

    // Generate cryptographically secure, single-use reset authorization token (10-minute expiry)
    const rawResetToken = crypto.randomBytes(32).toString('hex');
    const hashedResetToken = crypto.createHash('sha256').update(rawResetToken).digest('hex');

    // Atomically consume OTP (enforcing strict single-use even under concurrent requests)
    const claimed = await User.findOneAndUpdate(
      {
        _id: candidate._id,
        resetOtpHash: candidate.resetOtpHash,
        resetOtpExpires: { $gt: now }
      },
      {
        $set: {
          resetPasswordToken: hashedResetToken,
          resetPasswordExpires: new Date(Date.now() + RESET_TOKEN_EXPIRY_MS),
          resetOtpAttempts: 0
        },
        $unset: {
          resetOtpHash: 1,
          resetOtpSalt: 1,
          resetOtpExpires: 1
        }
      },
      { new: true }
    );

    if (!claimed) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification code.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Verification code confirmed. You may now reset your password.',
      resetToken: rawResetToken
    });
  } catch (error) {
    console.error('Verify Reset OTP Error:', error);
    return res.status(500).json({
      success: false,
      message: 'An error occurred while verifying your code.'
    });
  }
};

/**
 * Reset Password - Verify Authorization Token & Set New Password
 * POST /api/auth/reset-password (and POST /api/auth/reset-password/:token)
 */
const resetPassword = async (req, res) => {
  try {
    const bodyToken = typeof req.body?.resetToken === 'string' ? req.body.resetToken.trim() : '';
    const paramToken = typeof req.params?.token === 'string' ? req.params.token.trim() : '';
    const token = bodyToken || paramToken;
    const { password } = req.body || {};

    if (!token) {
      return res.status(400).json({
        success: false,
        message: 'Reset authorization token is required.'
      });
    }

    // Validate new password (min 8, max 128 characters)
    if (!password || typeof password !== 'string' || !password.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Password cannot be empty or whitespace only.'
      });
    }
    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters long.'
      });
    }
    if (password.length > 128) {
      return res.status(400).json({
        success: false,
        message: 'Password cannot exceed 128 characters.'
      });
    }

    // Hash received token with SHA-256 to compare against stored hash
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    // Query unexpired matching reset authorization token
    const user = await User.findOne({
      resetPasswordToken: hashedToken,
      resetPasswordExpires: { $gt: Date.now() }
    }).select('_id');

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired password reset token.'
      });
    }

    // Hash new password using bcrypt
    const salt = await bcrypt.genSalt(10);
    const hashedNewPassword = await bcrypt.hash(password, salt);

    // Atomically enforce single-use token, clear all OTP/reset state, and revoke prior JWTs
    const updatedUser = await User.findOneAndUpdate(
      {
        _id: user._id,
        resetPasswordToken: hashedToken,
        resetPasswordExpires: { $gt: Date.now() }
      },
      {
        $set: {
          password: hashedNewPassword,
          passwordChangedAt: new Date(),
          resetOtpAttempts: 0
        },
        $unset: {
          resetPasswordToken: 1,
          resetPasswordExpires: 1,
          resetOtpHash: 1,
          resetOtpSalt: 1,
          resetOtpExpires: 1
        }
      },
      { new: true }
    );

    if (!updatedUser) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired password reset token.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Password has been reset successfully. You can now log in.'
    });

  } catch (error) {
    console.error('Reset Password Error:', error);
    return res.status(500).json({
      success: false,
      message: 'An error occurred while resetting your password.'
    });
  }
};

module.exports = {
  register,
  login,
  googleAuth,
  getMe,
  updateProfile,
  forgotPassword,
  verifyResetOtp,
  resetPassword,
  clearOtpCooldown,
  hashOtpValue,
  verifyGoogleIdToken,
  googleClient
};
