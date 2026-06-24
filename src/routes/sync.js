const express = require('express');
const router = express.Router({ mergeParams: true });
const { getMainPool } = require('../config/db');

// POST /api/:branchId/sync
router.post('/', async (req, res) => {
  const { branchId } = req.params;
  const {
    items = [],
    editItems = [],
    deleteItems = [],
    sales = [],
    history = [],
  } = req.body;

  const pool = getMainPool(); // Use shared pool

  try {
    // 1. Upsert items (INCLUDE branch_id with fallbacks to prevent 'undefined' crash)
    for (const item of items) {
      await pool.execute(`
        INSERT INTO items (branch_id, barcode, name, quantity, priceUnit, trackStock, saleEffect)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          name       = VALUES(name),
          quantity   = VALUES(quantity),
          priceUnit  = VALUES(priceUnit),
          trackStock = VALUES(trackStock),
          saleEffect = VALUES(saleEffect)
      `, [
        branchId, 
        item.barcode ?? '', 
        item.name ?? 'Unknown Item', 
        item.quantity ?? 0, 
        item.priceUnit ?? 0, 
        item.trackStock ?? 1, 
        item.saleEffect ?? 1
      ]);
    }

    // 2. Edit items (FILTER by branch_id with fallbacks)
    for (const item of editItems) {
      await pool.execute(`
        UPDATE items SET
          name       = ?,
          quantity   = ?,
          priceUnit  = ?,
          trackStock = ?,
          saleEffect = ?
        WHERE branch_id = ? AND barcode = ?
      `, [
        item.name ?? 'Unknown Item', 
        item.quantity ?? 0, 
        item.priceUnit ?? 0, 
        item.trackStock ?? 1, 
        item.saleEffect ?? 1, 
        branchId, 
        item.barcode ?? ''
      ]);
    }

    // 3. Delete items (FILTER by branch_id)
    for (const barcode of deleteItems) {
      if (barcode) {
        await pool.execute('DELETE FROM items WHERE branch_id = ? AND barcode = ?', [branchId, barcode]);
      }
    }

    // 4. Insert sales (INCLUDE branch_id with fallbacks)
    for (const sale of sales) {
      await pool.execute(`
        INSERT INTO sales (branch_id, type, price, saleDate)
        VALUES (?, ?, ?, ?)
      `, [
        branchId, 
        sale.type ?? 'sale', 
        sale.price ?? 0, 
        sale.saleDate ?? new Date().toISOString()
      ]);
    }

    // 5. Insert history (INCLUDE branch_id with fallbacks)
    for (const h of history) {
      await pool.execute(`
        INSERT INTO item_history (branch_id, itemName, barcode, action, qty, createdAt)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [
        branchId, 
        h.itemName ?? 'Unknown Item', 
        h.barcode ?? 'UNKNOWN', 
        h.action ?? 'sale', 
        h.qty ?? 0, 
        h.createdAt ?? new Date().toISOString()
      ]);
    }

    res.json({ success: true });

  } catch (err) {
    console.error('Sync error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;