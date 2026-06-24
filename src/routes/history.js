const express = require('express');
const router = express.Router({ mergeParams: true });
const { getMainPool } = require('../config/db');

// GET all item history
router.get('/', async (req, res) => {
  try {
    const pool = getMainPool();
    const [rows] = await pool.execute(
      'SELECT * FROM item_history WHERE branch_id = ? ORDER BY createdAt DESC',
      [req.params.branchId]
    );
    res.json({ success: true, data: rows });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST insert history manually
router.post('/', async (req, res) => {
  try {
    const pool = getMainPool();
    const { itemName, barcode, action, qty } = req.body;
    if (!itemName || !barcode || !action) {
      return res.status(400).json({ success: false, error: 'itemName, barcode, action required.' });
    }
    await pool.execute(
      'INSERT INTO item_history (branch_id, itemName, barcode, action, qty, createdAt) VALUES (?,?,?,?,?,?)',
      [req.params.branchId, itemName, barcode, action, qty || 0, new Date().toISOString()]
    );
    res.json({ success: true, message: 'History inserted.' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;