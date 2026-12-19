import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { forgotPassword, verifyResetOtp, resetPassword } from '../services/api';
import {
  KeyRound,
  Mail,
  Lock,
  Eye,
  EyeOff,
  ShieldCheck,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ArrowRight,
  RefreshCw
} from 'lucide-react';
import '../styles/Auth.css';

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export default function ForgotPassword() {
  const [step, setStep] = useState('email'); // 'email' | 'otp' | 'reset' | 'done'
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const [statusMessage, setStatusMessage] = useState('');

  useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const normalizedEmail = email.trim().toLowerCase();

  // STEP 1: Request 6-digit OTP
  const handleSendOtp = async (e) => {
    e.preventDefault();
    if (loading) return;
    setErrorMessage('');
    setStatusMessage('');

    if (!normalizedEmail) {
      setErrorMessage('Please enter your email address.');
      return;
    }
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    setLoading(true);
    try {
      const res = await forgotPassword(normalizedEmail);
      if (res.success) {
        setEmail(normalizedEmail);
        setOtp('');
        setResetToken('');
        setResendCooldown(60);
        setStatusMessage(
          `If an account is associated with ${normalizedEmail}, a 6-digit verification code has been sent. It expires in 5 minutes.`
        );
        setStep('otp');
      } else {
        setErrorMessage(res.message || 'Unable to process request.');
      }
    } catch (err) {
      const retrySec = err.response?.data?.retryAfterSeconds;
      if (err.response?.status === 429 && Number.isInteger(retrySec) && retrySec > 0) {
        setResendCooldown(retrySec);
      }
      setErrorMessage(err.response?.data?.message || err.message || 'An error occurred. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // STEP 2A: Verify 6-digit OTP
  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    if (loading) return;
    setErrorMessage('');
    setStatusMessage('');

    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMessage('Please enter the 6-digit verification code sent to your email.');
      return;
    }

    setLoading(true);
    try {
      const res = await verifyResetOtp(normalizedEmail, cleanOtp);
      if (res.success && res.resetToken) {
        setResetToken(res.resetToken);
        setOtp('');
        setStep('reset');
      } else {
        setErrorMessage(res.message || 'Invalid or expired verification code.');
      }
    } catch (err) {
      setErrorMessage(err.response?.data?.message || err.message || 'Invalid or expired verification code.');
    } finally {
      setLoading(false);
    }
  };

  // STEP 2B: Resend OTP with 60s cooldown
  const handleResendOtp = async () => {
    if (loading || resendCooldown > 0) return;
    setErrorMessage('');
    setStatusMessage('');
    setLoading(true);

    try {
      const res = await forgotPassword(normalizedEmail);
      if (res.success) {
        setOtp('');
        setResendCooldown(60);
        setStatusMessage(
          `If an account is associated with ${normalizedEmail}, a new 6-digit verification code has been sent. Valid for 5 minutes.`
        );
      } else {
        setErrorMessage(res.message || 'Unable to resend verification code.');
      }
    } catch (err) {
      const retrySec = err.response?.data?.retryAfterSeconds;
      if (err.response?.status === 429 && Number.isInteger(retrySec) && retrySec > 0) {
        setResendCooldown(retrySec);
      }
      setErrorMessage(err.response?.data?.message || err.message || 'Unable to resend verification code.');
    } finally {
      setLoading(false);
    }
  };

  // STEP 3: Reset Password using authorization token
  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (loading) return;
    setErrorMessage('');

    if (!resetToken) {
      setErrorMessage('Password reset authorization is missing or expired. Please request a new OTP.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter a new password.');
      return;
    }
    if (!password.trim()) {
      setErrorMessage('Password cannot be whitespace only.');
      return;
    }
    if (password.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }
    if (password.length > 128) {
      setErrorMessage('Password cannot exceed 128 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('Passwords do not match. Please verify both fields.');
      return;
    }

    setLoading(true);
    try {
      const res = await resetPassword(resetToken, password);
      if (res.success) {
        setResetToken('');
        setPassword('');
        setConfirmPassword('');
        setStep('done');
      } else {
        setErrorMessage(res.message || 'Unable to reset password.');
      }
    } catch (err) {
      setErrorMessage(err.response?.data?.message || err.message || 'Invalid or expired password reset authorization.');
    } finally {
      setLoading(false);
    }
  };

  const handleBackToEmail = () => {
    if (loading) return;
    setStep('email');
    setOtp('');
    setResetToken('');
    setPassword('');
    setConfirmPassword('');
    setErrorMessage('');
    setStatusMessage('');
  };

  const headerSubtitle =
    step === 'email'
      ? 'Enter your registered email address to receive a 6-digit verification code.'
      : step === 'otp'
        ? 'Enter the 6-digit verification code sent to your email.'
        : step === 'reset'
          ? 'Create a strong, secure new password for your account.'
          : 'Your password has been updated.';

  return (
    <div className="auth-wrapper fade-up">
      <div className="auth-card">
        <div className="auth-header">
          <div className="auth-logo-badge">
            {step === 'reset' || step === 'done' ? (
              <ShieldCheck size={26} color="#f59e0b" />
            ) : (
              <KeyRound size={26} color="#f59e0b" />
            )}
          </div>
          <h1 className="auth-title">
            {step === 'reset' ? 'Set New Password' : 'Reset Password'}
          </h1>
          <p className="auth-subtitle">{headerSubtitle}</p>
        </div>

        {step !== 'done' && (
          <div className="otp-steps" aria-label="Password reset steps">
            <div className={`otp-step-pill ${step === 'email' ? 'active' : 'done'}`}>1. Email</div>
            <div className={`otp-step-pill ${step === 'otp' ? 'active' : step === 'reset' ? 'done' : ''}`}>
              2. Verify OTP
            </div>
            <div className={`otp-step-pill ${step === 'reset' ? 'active' : ''}`}>3. New Password</div>
          </div>
        )}

        {errorMessage && (
          <div className="auth-error-banner" role="alert">
            <AlertCircle size={18} />
            <span>{errorMessage}</span>
          </div>
        )}

        {step === 'email' && (
          <form onSubmit={handleSendOtp} noValidate>
            <div className="input-group">
              <label htmlFor="forgot-email">Email Address</label>
              <div className="auth-input-wrapper">
                <Mail size={18} className="auth-input-icon" />
                <input
                  id="forgot-email"
                  type="email"
                  name="email"
                  className="auth-input"
                  placeholder="name@example.com"
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); setErrorMessage(''); }}
                  autoComplete="email"
                  autoFocus
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              className="auth-submit-btn"
              disabled={loading}
            >
              {loading ? (
                <>
                  <Loader2 size={18} className="spinning" />
                  <span>Sending OTP...</span>
                </>
              ) : (
                <>
                  <span>Send OTP</span>
                  <ArrowRight size={18} />
                </>
              )}
            </button>

            <div className="auth-footer" style={{ marginTop: '1.5rem' }}>
              <Link to="/auth" className="auth-back-link">
                <ArrowLeft size={16} />
                <span>Return to Sign In</span>
              </Link>
            </div>
          </form>
        )}

        {step === 'otp' && (
          <form onSubmit={handleVerifyOtp} noValidate>
            <div className="otp-info-banner">
              {statusMessage || (
                <>
                  If an account is associated with <strong>{normalizedEmail}</strong>, a 6-digit verification code has been sent. Valid for <strong>5 minutes</strong>.
                </>
              )}
            </div>

            <div className="input-group">
              <label htmlFor="forgot-otp">6-Digit Verification Code</label>
              <div className="auth-input-wrapper">
                <KeyRound size={18} className="auth-input-icon" />
                <input
                  id="forgot-otp"
                  type="text"
                  name="otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="auth-input otp-code-input"
                  placeholder="000000"
                  value={otp}
                  onChange={(e) => {
                    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
                    setOtp(digitsOnly);
                    setErrorMessage('');
                  }}
                  autoFocus
                  required
                />
              </div>
              <p className="auth-input-hint">Code expires in 5 minutes (maximum 5 attempts).</p>
            </div>

            <button
              type="submit"
              className="auth-submit-btn"
              disabled={loading || otp.length !== 6}
            >
              {loading ? (
                <>
                  <Loader2 size={18} className="spinning" />
                  <span>Verifying OTP...</span>
                </>
              ) : (
                <>
                  <span>Verify OTP</span>
                  <ArrowRight size={18} />
                </>
              )}
            </button>

            <button
              type="button"
              className="auth-secondary-btn"
              onClick={handleResendOtp}
              disabled={loading || resendCooldown > 0}
            >
              <RefreshCw size={15} />
              <span>
                {resendCooldown > 0 ? `Resend OTP in ${resendCooldown}s` : 'Resend OTP'}
              </span>
            </button>

            <div className="auth-footer" style={{ marginTop: '1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="auth-back-link"
                onClick={handleBackToEmail}
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0 }}
              >
                <ArrowLeft size={16} />
                <span>Change Email</span>
              </button>
              <Link to="/auth" className="auth-back-link">
                <span>Return to Sign In</span>
              </Link>
            </div>
          </form>
        )}

        {step === 'reset' && (
          <form onSubmit={handleResetPassword} noValidate>
            <div className="input-group">
              <label htmlFor="reset-password">New Password</label>
              <div className="auth-input-wrapper">
                <Lock size={18} className="auth-input-icon" />
                <input
                  id="reset-password"
                  type={showPassword ? 'text' : 'password'}
                  name="password"
                  className="auth-input"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setErrorMessage(''); }}
                  autoComplete="new-password"
                  autoFocus
                  required
                />
                <button
                  type="button"
                  className="auth-eye-btn"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              <p className="auth-input-hint">Must be 8–128 characters.</p>
            </div>

            <div className="input-group">
              <label htmlFor="reset-confirm-password">Confirm New Password</label>
              <div className="auth-input-wrapper">
                <Lock size={18} className="auth-input-icon" />
                <input
                  id="reset-confirm-password"
                  type={showConfirmPassword ? 'text' : 'password'}
                  name="confirmPassword"
                  className="auth-input"
                  placeholder="••••••••"
                  value={confirmPassword}
                  onChange={(e) => { setConfirmPassword(e.target.value); setErrorMessage(''); }}
                  autoComplete="new-password"
                  required
                />
                <button
                  type="button"
                  className="auth-eye-btn"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                >
                  {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              className="auth-submit-btn"
              disabled={loading}
            >
              {loading ? (
                <>
                  <Loader2 size={18} className="spinning" />
                  <span>Updating Password...</span>
                </>
              ) : (
                <>
                  <span>Reset Password</span>
                  <ArrowRight size={18} />
                </>
              )}
            </button>

            <div className="auth-footer" style={{ marginTop: '1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="auth-back-link"
                onClick={handleBackToEmail}
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0 }}
              >
                <ArrowLeft size={16} />
                <span>Request New OTP</span>
              </button>
              <Link to="/auth" className="auth-back-link">
                <span>Return to Sign In</span>
              </Link>
            </div>
          </form>
        )}

        {step === 'done' && (
          <div className="auth-success-card">
            <div className="auth-success-icon-wrapper">
              <CheckCircle2 size={36} color="#10b981" />
            </div>
            <h2 className="auth-success-title">Password Reset Complete</h2>
            <p className="auth-success-text">
              Your password has been successfully updated. All previous sessions have been securely revoked.
            </p>
            <p className="auth-success-subtext">
              You can now sign in with your new credentials.
            </p>

            <Link to="/auth" className="auth-submit-btn" style={{ textDecoration: 'none', marginTop: '1.5rem' }}>
              <span>Sign In Now</span>
              <ArrowRight size={18} />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
