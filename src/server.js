require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { initBranch, initMainDb } = require('./config/db');

initMainDb().catch(console.error);
const itemsRouter    = require('./routes/items');
const salesRouter    = require('./routes/sales');
const historyRouter  = require('./routes/history');
const syncRouter     = require('./routes/sync');
const branchesRouter = require('./routes/branches');
const authRouter     = require('./routes/auth');

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || 'pos-secret-key-change-me';

// Middleware
app.use(helmet());
app.use(cors({ origin: process.env.ALLOWED_ORIGINS || '*' }));
app.use(express.json({ limit: '10mb' }));
// app.use(morgan('combined'));

// Health check (no auth, no branchId — must be first)
app.get('/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

// Auth route (no API key, no branchId — must be before all middleware below)
app.use('/api/auth', authRouter);

// API Key Auth (skip /health and /api/auth)
app.use((req, res, next) => {
  const key = req.headers['x-api-key'] || req.query.apiKey;
  if (key !== API_KEY) {
    return res.status(401).json({ success: false, error: 'Unauthorized. Invalid API key.' });
  }
  next();
});

// Auto-init branch DB tables when branchId is in URL
app.use('/api/:branchId', async (req, res, next) => {
  try {
    await initBranch(req.params.branchId);
    next();
  } catch (e) {
    res.status(500).json({ success: false, error: `DB init failed for branch "${req.params.branchId}": ${e.message}` });
  }
});

// Routes
app.use('/api/branches',           branchesRouter);
app.use('/api/:branchId/items',    itemsRouter);
app.use('/api/:branchId/sales',    salesRouter);
app.use('/api/:branchId/history',  historyRouter);
app.use('/api/:branchId/sync',     syncRouter);

// 404
app.use((req, res) => res.status(404).json({ success: false, error: 'Route not found' }));

// Error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ success: false, error: 'Internal server error' });
});

const server = app.listen(PORT, () => {
  console.log(`POS Backend (MySQL) running on port ${PORT}`);
});

// Now Node knows what 'server' is and can set the timeouts
server.timeout = 180000; 
server.keepAliveTimeout = 180000; 
server.headersTimeout = 181000;

module.exports = app;