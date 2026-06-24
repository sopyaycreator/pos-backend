const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getMainPool, initBranch } = require('../config/db');

const JWT_SECRET = process.env.JWT_SECRET || 'nguwar-secret-key';

// POST /api/auth/register
router.post('/register', async (req, res) => {
  const { username, password, shopName } = req.body;

  if (!username || !password || !shopName) {
    return res.status(400).json({
      success: false,
      error: 'Username, password, and shop name are required.',
    });
  }

  const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (cleanUsername.length < 3) {
    return res.status(400).json({
      success: false,
      error: 'Username must be at least 3 characters (letters/numbers only).',
    });
  }

  if (password.length < 4) {
    return res.status(400).json({
      success: false,
      error: 'Password must be at least 4 characters.',
    });
  }

  try {
    const pool = getMainPool();

    const [existing] = await pool.execute(
      'SELECT id FROM users WHERE username = ?',
      [cleanUsername]
    );
    if (existing.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'Username already taken. Please choose another.',
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const branchId = cleanUsername;

    // ✅ use branch_id and shop_name to match DB columns
    await pool.execute(
      'INSERT INTO users (username, password, branch_id, shop_name) VALUES (?, ?, ?, ?)',
      [cleanUsername, hashedPassword, branchId, shopName.trim()]
    );

    await initBranch(branchId);

    const token = jwt.sign(
      { username: cleanUsername, branchId, shopName: shopName.trim() },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({
      success: true,
      token,
      username: cleanUsername,
      branchId,
      shopName: shopName.trim(),
    });

  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({
      success: false,
      error: 'Username and password are required.',
    });
  }

  try {
    const pool = getMainPool();
    const [rows] = await pool.execute(
      'SELECT * FROM users WHERE username = ?',
      [username.trim().toLowerCase()]
    );

    if (rows.length === 0) {
      return res.status(401).json({
        success: false,
        error: 'Invalid username or password.',
      });
    }

    const user = rows[0];
    const passwordMatch = await bcrypt.compare(password, user.password);

    if (!passwordMatch) {
      return res.status(401).json({
        success: false,
        error: 'Invalid username or password.',
      });
    }

    // ✅ use branch_id and shop_name to match DB columns
    await initBranch(user.branch_id);

    const token = jwt.sign(
      { username: user.username, branchId: user.branch_id, shopName: user.shop_name },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({
      success: true,
      token,
      username: user.username,
      branchId: user.branch_id,   // ✅ fixed
      shopName: user.shop_name,   // ✅ fixed
    });

  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;