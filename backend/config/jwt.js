/**
 * jwt.js
 * Centralized JWT secret resolution without hard-coded fallbacks.
 * Requires process.env.JWT_SECRET to be explicitly configured and non-empty.
 */

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    throw new Error(
      'Configuration Error: JWT_SECRET environment variable is required and must be non-empty.'
    );
  }
  return secret;
};

module.exports = { getJwtSecret };
