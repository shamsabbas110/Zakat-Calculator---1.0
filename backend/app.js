const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const zakatRoutes = require('./routes/zakatRoutes');
const authRoutes = require('./routes/authRoutes');

const app = express();

// Trust single proxy hop (Render reverse proxy) for accurate rate-limiting IP via req.ip
app.set('trust proxy', 1);

// Disable X-Powered-By at Express level and apply Helmet headers
app.disable('x-powered-by');
app.use(helmet({
  xPoweredBy: false,
  contentSecurityPolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

const LOCAL_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3000'
];

const normalizeOrigin = (rawOrigin) => {
  if (!rawOrigin || typeof rawOrigin !== 'string') return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
};

const getAllowedOrigins = () => {
  const allowlist = new Set(LOCAL_DEV_ORIGINS);
  const envCandidates = [
    process.env.FRONTEND_URL,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : [])
  ];
  for (const candidate of envCandidates) {
    const normalized = normalizeOrigin(candidate);
    if (normalized) {
      allowlist.add(normalized);
    }
  }
  return allowlist;
};

app.locals.getAllowedOrigins = getAllowedOrigins;

app.use(cors({
  origin: (origin, callback) => {
    // Allow non-browser / server-to-server / health-check requests that send no Origin header
    if (!origin) {
      return callback(null, true);
    }

    const normalizedOrigin = normalizeOrigin(origin);
    const allowedOrigins = getAllowedOrigins();

    if (normalizedOrigin && allowedOrigins.has(normalizedOrigin)) {
      return callback(null, true);
    }

    const corsErr = new Error('Not allowed by CORS');
    corsErr.status = 403;
    return callback(corsErr);
  },
  methods: ['GET', 'POST', 'DELETE', 'PUT', 'PATCH', 'OPTIONS'],
  credentials: true
}));

// express.json() with body size limit to prevent payload flooding attacks
app.use(express.json({ limit: '5mb' }));

// Authentication Routes
app.use('/api/auth', authRoutes);

// Core Zakat & Rates Routes
app.use('/api/zakat', zakatRoutes);

// Production Health Check routes (used by Render, uptime monitors, and load balancers)
app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    message: 'Zakat Calculator API is running'
  });
});

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    service: 'Zakat Calculator API',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error("Global Error Caught:", err.message);
  
  const statusCode = err.status || 500;
  res.status(statusCode).json({
    success: false,
    message: err.message || 'Internal Server Error'
  });
});

module.exports = app;
