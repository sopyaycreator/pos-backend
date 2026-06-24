const express = require('express');
const router = express.Router({ mergeParams: true });
const { getMainPool } = require('../config/db'); // ⬅ Changed to getMainPool

// GET all items (Filtered by branchId)
router.get('/', async (req, res) => {
  try {
    const pool = getMainPool();
    const [rows] = await pool.execute(
      'SELECT * FROM items WHERE branch_id = ? ORDER BY name ASC',
      [req.params.branchId]
    );
    res.json({ success: true, data: rows });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// GET item by barcode (Filtered by branchId)
router.get('/:barcode', async (req, res) => {
  try {
    const pool = getMainPool();
    const [rows] = await pool.execute(
      'SELECT * FROM items WHERE branch_id = ? AND barcode = ?', 
      [req.params.branchId, req.params.barcode]
    );
    if (!rows.length) return res.status(404).json({ success: false, error: 'Item not found' });
    res.json({ success: true, data: rows[0] });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST insert or update item
router.post('/', async (req, res) => {
  const { branchId } = req.params;
  const pool = getMainPool();
  const conn = await pool.getConnection();
  try {
    const { barcode, name, quantity = 0, priceUnit = 0, trackStock = 1, saleEffect = 1 } = req.body;
    if (!barcode?.trim() || !name?.trim()) {
      return res.status(400).json({ success: false, error: 'Barcode and name are required.' });
    }
    await conn.beginTransaction();
    const [existing] = await conn.execute(
      'SELECT * FROM items WHERE branch_id = ? AND barcode = ?', 
      [branchId, barcode.trim()]
    );
    const now = new Date().toISOString();
    let action, historyQty;
    
    if (existing.length > 0) {
      const currentQty = existing[0].quantity || 0;
      const updatedQty = trackStock == 1 ? currentQty + (parseInt(quantity) || 0) : 0;
      await conn.execute(
        'UPDATE items SET name=?, quantity=?, priceUnit=?, trackStock=?, saleEffect=? WHERE branch_id=? AND barcode=?',
        [name.trim(), updatedQty, priceUnit, trackStock, saleEffect, branchId, barcode.trim()]
      );
      action = 'Updated Item';
      historyQty = parseInt(quantity) || 0;
    } else {
      await conn.execute(
        'INSERT INTO items (branch_id, barcode, name, quantity, priceUnit, trackStock, saleEffect) VALUES (?,?,?,?,?,?,?)',
        [branchId, barcode.trim(), name.trim(), trackStock == 1 ? (parseInt(quantity) || 0) : 0, priceUnit, trackStock, saleEffect]
      );
      action = 'Added Item';
      historyQty = parseInt(quantity) || 0;
    }
    
    await conn.execute(
      'INSERT INTO item_history (branch_id, itemName, barcode, action, qty, createdAt) VALUES (?,?,?,?,?,?)',
      [branchId, name.trim(), barcode.trim(), action, historyQty, now]
    );
    await conn.commit();
    
    const [result] = await pool.execute(
      'SELECT * FROM items WHERE branch_id = ? AND barcode = ?', 
      [branchId, barcode.trim()]
    );
    res.json({ success: true, data: result[0] });
  } catch (e) {
    await conn.rollback();
    res.status(500).json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

// PUT edit item only
router.put('/:barcode', async (req, res) => {
  const { branchId } = req.params;
  const pool = getMainPool();
  const conn = await pool.getConnection();
  try {
    const { barcode } = req.params;
    const { name, quantity = 0, priceUnit = 0, trackStock = 1, saleEffect = 1 } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Name is required.' });
    
    await conn.beginTransaction();
    const [result] = await conn.execute(
      'UPDATE items SET name=?, quantity=?, priceUnit=?, trackStock=?, saleEffect=? WHERE branch_id=? AND barcode=?',
      [name.trim(), trackStock == 1 ? parseInt(quantity) : 0, priceUnit, trackStock, trackStock == 1 ? 1 : saleEffect, branchId, barcode.trim()]
    );
    if (result.affectedRows === 0) throw new Error('Item not found. Update failed.');
    
    await conn.execute(
      'INSERT INTO item_history (branch_id, itemName, barcode, action, qty, createdAt) VALUES (?,?,?,?,?,?)',
      [branchId, name.trim(), barcode.trim(), 'Edited Item', trackStock == 1 ? parseInt(quantity) : 0, new Date().toISOString()]
    );
    await conn.commit();
    res.json({ success: true, message: 'Item updated.' });
  } catch (e) {
    await conn.rollback();
    res.status(e.message.includes('not found') ? 404 : 500).json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

// PATCH quantity only
router.patch('/:barcode/quantity', async (req, res) => {
  const { branchId } = req.params;
  try {
    const pool = getMainPool();
    const [rows] = await pool.execute(
      'SELECT * FROM items WHERE branch_id = ? AND barcode = ?', 
      [branchId, req.params.barcode]
    );
    if (!rows.length) return res.status(404).json({ success: false, error: 'Item not found' });
    if (rows[0].trackStock === 0) return res.json({ success: true, message: 'trackStock is off, skipped.' });
    
    await pool.execute(
      'UPDATE items SET quantity=? WHERE branch_id=? AND barcode=?', 
      [parseInt(req.body.newQty), branchId, req.params.barcode]
    );
    res.json({ success: true, message: 'Quantity updated.' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// DELETE item
router.delete('/:barcode', async (req, res) => {
  const { branchId } = req.params;
  const pool = getMainPool();
  const conn = await pool.getConnection();
  try {
    const [rows] = await conn.execute(
      'SELECT * FROM items WHERE branch_id = ? AND barcode = ?', 
      [branchId, req.params.barcode]
    );
    if (!rows.length) return res.status(404).json({ success: false, error: 'Item not found' });
    
    await conn.beginTransaction();
    await conn.execute(
      'DELETE FROM items WHERE branch_id = ? AND barcode = ?', 
      [branchId, req.params.barcode]
    );
    await conn.execute(
      'INSERT INTO item_history (branch_id, itemName, barcode, action, qty, createdAt) VALUES (?,?,?,?,?,?)',
      [branchId, rows[0].name, req.params.barcode, 'Deleted Item', rows[0].quantity, new Date().toISOString()]
    );
    await conn.commit();
    res.json({ success: true, message: 'Item deleted.' });
  } catch (e) {
    await conn.rollback();
    res.status(500).json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

module.exports = router;