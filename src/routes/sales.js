const express = require('express');
const router = express.Router({ mergeParams: true });
const { getMainPool } = require('../config/db');

// GET all sales
router.get('/', async (req, res) => {
  try {
    const pool = getMainPool();
    const [rows] = await pool.execute(
      'SELECT * FROM sales WHERE branch_id = ? ORDER BY saleDate DESC',
      [req.params.branchId]
    );
    res.json({ success: true, data: rows });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST single sale
router.post('/', async (req, res) => {
  try {
    const pool = getMainPool();
    const { type, price, saleDate } = req.body;
    if (!price) return res.status(400).json({ success: false, error: 'Price is required.' });
    const [result] = await pool.execute(
      'INSERT INTO sales (branch_id, type, price, saleDate) VALUES (?, ?, ?, ?)',
      [req.params.branchId, type || 'sale', price, saleDate || new Date().toISOString()]
    );
    res.json({ success: true, data: { id: result.insertId } });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST bulk sales
router.post('/bulk', async (req, res) => {
  const pool = getMainPool();
  const conn = await pool.getConnection();
  try {
    const { sales } = req.body;
    if (!Array.isArray(sales) || !sales.length) {
      return res.status(400).json({ success: false, error: 'sales array is required.' });
    }
    await conn.beginTransaction();
    for (const s of sales) {
      await conn.execute(
        'INSERT INTO sales (branch_id, type, price, saleDate) VALUES (?,?,?,?)',
        [req.params.branchId, s.type || 'sale', s.price, s.saleDate || new Date().toISOString()]
      );
    }
    await conn.commit();
    res.json({ success: true, message: `${sales.length} sales synced.` });
  } catch (e) {
    await conn.rollback();
    res.status(500).json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

// DELETE sale
router.delete('/:id', async (req, res) => {
  try {
    const pool = getMainPool();
    await pool.execute(
      'DELETE FROM sales WHERE id = ? AND branch_id = ?', 
      [parseInt(req.params.id), req.params.branchId]
    );
    res.json({ success: true, message: 'Sale deleted.' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;