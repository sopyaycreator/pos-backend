const express = require('express');
const router = express.Router({ mergeParams: true });
const { getMainPool } = require('../config/db');

const { randomUUID } = require('crypto');

/**
 * Records a stock movement and applies it as an addition.
 * Every quantity change on the server goes through here.
 */
async function recordMovement(conn, {
  branchId, deviceId = 'server', clientId = null,
  barcode, itemName, action, delta,
}) {
  if (!delta) return false;

  await conn.execute(
    `INSERT IGNORE INTO item_history
       (branch_id, deviceId, clientId, itemName, barcode, action, qty, delta, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      branchId,
      deviceId,
      clientId || `srv-${randomUUID()}`,
      itemName,
      barcode,
      action,
      Math.abs(delta),
      delta,
      new Date().toISOString(),
    ]
  );

  const [upd] = await conn.execute(
    `UPDATE items SET quantity = quantity + ?
      WHERE branch_id = ? AND barcode = ? AND trackStock = 1`,
    [delta, branchId, barcode]
  );

  return upd.affectedRows > 0;
}

// ---------------------------------------------------------------------
// GET all items
// ---------------------------------------------------------------------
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

// ---------------------------------------------------------------------
// GET item by barcode
// ---------------------------------------------------------------------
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

// ---------------------------------------------------------------------
// POST — create item, or add stock to an existing one
//   `quantity` here means "the amount being ADDED", not the new total.
// ---------------------------------------------------------------------
router.post('/', async (req, res) => {
  const { branchId } = req.params;
  const pool = getMainPool();
  const conn = await pool.getConnection();

  try {
    const {
      barcode, name, quantity = 0, priceUnit = 0,
      trackStock = 1, saleEffect = 1, clientId = null,
    } = req.body;

    if (!barcode?.trim() || !name?.trim()) {
      return res.status(400).json({ success: false, error: 'Barcode and name are required.' });
    }

    const cleanBarcode = barcode.trim();
    const cleanName = name.trim();
    const addQty = parseInt(quantity) || 0;

    await conn.beginTransaction();

    const [existing] = await conn.execute(
      'SELECT id FROM items WHERE branch_id = ? AND barcode = ?',
      [branchId, cleanBarcode]
    );

    const isNew = existing.length === 0;

    if (isNew) {
      // Created empty. Stock arrives via the movement below, so there is
      // exactly one place that stock can come from.
      await conn.execute(
        `INSERT INTO items
           (branch_id, barcode, name, quantity, priceUnit, trackStock, saleEffect, isDeleted)
         VALUES (?, ?, ?, 0, ?, ?, ?, 0)`,
        [branchId, cleanBarcode, cleanName, priceUnit, trackStock, saleEffect]
      );
    } else {
      // Master data only — quantity untouched.
      await conn.execute(
        `UPDATE items SET name = ?, priceUnit = ?, trackStock = ?, saleEffect = ?, isDeleted = 0
          WHERE branch_id = ? AND barcode = ?`,
        [cleanName, priceUnit, trackStock, saleEffect, branchId, cleanBarcode]
      );
    }

    if (trackStock == 1 && addQty !== 0) {
      await recordMovement(conn, {
        branchId,
        clientId,
        barcode: cleanBarcode,
        itemName: cleanName,
        action: isNew ? 'Added Item' : 'Updated Item',
        delta: addQty,
      });
    }

    await conn.commit();

    const [result] = await conn.execute(
      'SELECT * FROM items WHERE branch_id = ? AND barcode = ?',
      [branchId, cleanBarcode]
    );
    res.json({ success: true, data: result[0] });

  } catch (e) {
    await conn.rollback();
    res.status(500).json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// PUT — edit item. `quantity` is the new TOTAL; converted to a delta so
//       a concurrent sale on another device isn't erased.
// ---------------------------------------------------------------------
router.put('/:barcode', async (req, res) => {
  const { branchId } = req.params;
  const pool = getMainPool();
  const conn = await pool.getConnection();

  try {
    const barcode = req.params.barcode.trim();
    const {
      name, quantity = 0, priceUnit = 0,
      trackStock = 1, saleEffect = 1, clientId = null,
    } = req.body;

    if (!name?.trim()) {
      return res.status(400).json({ success: false, error: 'Name is required.' });
    }

    await conn.beginTransaction();

    const [rows] = await conn.execute(
      'SELECT quantity FROM items WHERE branch_id = ? AND barcode = ?',
      [branchId, barcode]
    );
    if (!rows.length) throw new Error('Item not found. Update failed.');

    await conn.execute(
      `UPDATE items SET name = ?, priceUnit = ?, trackStock = ?, saleEffect = ?
        WHERE branch_id = ? AND barcode = ?`,
      [
        name.trim(), priceUnit, trackStock,
        trackStock == 1 ? 1 : saleEffect,
        branchId, barcode,
      ]
    );

    if (trackStock == 1) {
      const delta = (parseInt(quantity) || 0) - (rows[0].quantity || 0);
      if (delta !== 0) {
        await recordMovement(conn, {
          branchId, clientId, barcode,
          itemName: name.trim(),
          action: 'Edited Item',
          delta,
        });
      }
    }

    await conn.commit();
    res.json({ success: true, message: 'Item updated.' });

  } catch (e) {
    await conn.rollback();
    res.status(e.message.includes('not found') ? 404 : 500)
       .json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// PATCH quantity — DELTA ONLY.
//   Body: { "delta": -2 }        e.g. two sold
//   The old { "newQty": 8 } form is rejected: setting an absolute total
//   is what destroyed the other device's sales in the first place.
//   For a physical recount use POST /:barcode/stock-take.
// ---------------------------------------------------------------------
router.patch('/:barcode/quantity', async (req, res) => {
  const { branchId } = req.params;
  const barcode = req.params.barcode.trim();
  const pool = getMainPool();
  const conn = await pool.getConnection();

  try {
    if (req.body.newQty !== undefined && req.body.delta === undefined) {
      return res.status(400).json({
        success: false,
        error: 'newQty is no longer accepted. Send { "delta": -2 }, ' +
               'or use POST /:barcode/stock-take for a physical recount.',
      });
    }

    const delta = parseInt(req.body.delta);
    if (Number.isNaN(delta)) {
      return res.status(400).json({ success: false, error: 'delta is required.' });
    }

    await conn.beginTransaction();

    const [rows] = await conn.execute(
      'SELECT name, trackStock FROM items WHERE branch_id = ? AND barcode = ?',
      [branchId, barcode]
    );
    if (!rows.length) throw new Error('Item not found');

    if (rows[0].trackStock === 0) {
      await conn.rollback();
      return res.json({ success: true, message: 'trackStock is off, skipped.' });
    }

    await recordMovement(conn, {
      branchId,
      clientId: req.body.clientId ?? null,
      barcode,
      itemName: rows[0].name,
      action: req.body.action ?? (delta < 0 ? 'Sale' : 'Updated Item'),
      delta,
    });

    await conn.commit();

    const [after] = await conn.execute(
      'SELECT quantity FROM items WHERE branch_id = ? AND barcode = ?',
      [branchId, barcode]
    );
    res.json({ success: true, quantity: after[0]?.quantity ?? null });

  } catch (e) {
    await conn.rollback();
    res.status(e.message.includes('not found') ? 404 : 500)
       .json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// POST stock take — the one place an absolute number is legitimate.
//   Body: { "countedQty": 40 }
// ---------------------------------------------------------------------
router.post('/:barcode/stock-take', async (req, res) => {
  const { branchId } = req.params;
  const barcode = req.params.barcode.trim();
  const pool = getMainPool();
  const conn = await pool.getConnection();

  try {
    const countedQty = parseInt(req.body.countedQty);
    if (Number.isNaN(countedQty)) {
      return res.status(400).json({ success: false, error: 'countedQty is required.' });
    }

    await conn.beginTransaction();

    const [rows] = await conn.execute(
      'SELECT name, quantity FROM items WHERE branch_id = ? AND barcode = ?',
      [branchId, barcode]
    );
    if (!rows.length) throw new Error('Item not found');

    await conn.execute(
      `INSERT IGNORE INTO item_history
         (branch_id, deviceId, clientId, itemName, barcode, action, qty, delta, createdAt)
       VALUES (?, 'server', ?, ?, ?, 'Stock Take', ?, ?, ?)`,
      [
        branchId,
        req.body.clientId ?? `srv-stk-${randomUUID()}`,
        rows[0].name,
        barcode,
        countedQty,
        countedQty - (rows[0].quantity || 0),
        new Date().toISOString(),
      ]
    );

    await conn.execute(
      'UPDATE items SET quantity = ? WHERE branch_id = ? AND barcode = ? AND trackStock = 1',
      [countedQty, branchId, barcode]
    );

    await conn.commit();
    res.json({ success: true, quantity: countedQty });

  } catch (e) {
    await conn.rollback();
    res.status(e.message.includes('not found') ? 404 : 500)
       .json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// DELETE — soft delete, with the stock removal recorded
// ---------------------------------------------------------------------
router.delete('/:barcode', async (req, res) => {
  const { branchId } = req.params;
  const barcode = req.params.barcode.trim();
  const pool = getMainPool();
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      'SELECT name, quantity FROM items WHERE branch_id = ? AND barcode = ?',
      [branchId, barcode]
    );
    if (!rows.length) throw new Error('Item not found');

    if (rows[0].quantity) {
      await recordMovement(conn, {
        branchId, barcode,
        itemName: rows[0].name,
        action: 'Deleted Item',
        delta: -rows[0].quantity,
      });
    }

    await conn.execute(
      'UPDATE items SET isDeleted = 1, quantity = 0 WHERE branch_id = ? AND barcode = ?',
      [branchId, barcode]
    );

    await conn.commit();
    res.json({ success: true, message: 'Item deleted.' });

  } catch (e) {
    await conn.rollback();
    res.status(e.message.includes('not found') ? 404 : 500)
       .json({ success: false, error: e.message });
  } finally {
    conn.release();
  }
});

module.exports = router;