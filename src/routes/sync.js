const express = require('express');
const router = express.Router({ mergeParams: true });
const { getMainPool } = require('../config/db');

// POST /api/:branchId/sync
router.post('/', async (req, res) => {
  const { branchId } = req.params;

  const {
    deviceId = null,
    items = [],
    editItems = [],
    deleteItems = [],
    sales = [],
    history = [],
  } = req.body;

  const pool = getMainPool();
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    // 1. Upsert items
    for (const item of items) {
      await conn.execute(
        `
        INSERT INTO items
          (branch_id, barcode, name, quantity, priceUnit, trackStock, saleEffect)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          name       = VALUES(name),
          quantity   = VALUES(quantity),
          priceUnit  = VALUES(priceUnit),
          trackStock = VALUES(trackStock),
          saleEffect = VALUES(saleEffect)
        `,
        [
          branchId,
          item.barcode ?? '',
          item.name ?? 'Unknown Item',
          item.quantity ?? 0,
          item.priceUnit ?? 0,
          item.trackStock ?? 1,
          item.saleEffect ?? 1,
        ]
      );
    }

    // 2. Edit items
    for (const item of editItems) {
      await conn.execute(
        `
        UPDATE items SET
          name       = ?,
          quantity   = ?,
          priceUnit  = ?,
          trackStock = ?,
          saleEffect = ?
        WHERE branch_id = ? AND barcode = ?
        `,
        [
          item.name ?? 'Unknown Item',
          item.quantity ?? 0,
          item.priceUnit ?? 0,
          item.trackStock ?? 1,
          item.saleEffect ?? 1,
          branchId,
          item.barcode ?? '',
        ]
      );
    }

    // 3. Delete items
    for (const barcode of deleteItems) {
      if (barcode) {
        await conn.execute(
          'DELETE FROM items WHERE branch_id = ? AND barcode = ?',
          [branchId, barcode]
        );
      }
    }

    // 4. Upsert sales by clientId
    for (const sale of sales) {
      const cleanClientId =
        sale.clientId && sale.clientId.toString().trim() !== ''
          ? sale.clientId.toString().trim()
          : null;

      await conn.execute(
        `
        INSERT INTO sales
          (branch_id, clientId, type, price, saleDate)
        VALUES (?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          type = VALUES(type),
          price = VALUES(price),
          saleDate = VALUES(saleDate)
        `,
        [
          branchId,
          cleanClientId,
          sale.type ?? 'sale',
          sale.price ?? 0,
          sale.saleDate ?? new Date().toISOString(),
        ]
      );
    }

    // 5. Upsert history by clientId
    for (const h of history) {
      const cleanClientId =
        h.clientId && h.clientId.toString().trim() !== ''
          ? h.clientId.toString().trim()
          : null;

      await conn.execute(
        `
        INSERT INTO item_history
          (branch_id, clientId, itemName, barcode, action, qty, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          itemName = VALUES(itemName),
          barcode = VALUES(barcode),
          action = VALUES(action),
          qty = VALUES(qty),
          createdAt = VALUES(createdAt)
        `,
        [
          branchId,
          cleanClientId,
          h.itemName ?? 'Unknown Item',
          h.barcode ?? 'UNKNOWN',
          h.action ?? 'sale',
          h.qty ?? 0,
          h.createdAt ?? new Date().toISOString(),
        ]
      );
    }

    await conn.execute(
      `
      INSERT INTO sync_log
        (branch_id, deviceId, tableName, operation, recordId, payload, syncedAt, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        branchId,
        deviceId,
        'sync',
        'bulk_sync',
        null,
        JSON.stringify({
          items: items.length,
          editItems: editItems.length,
          deleteItems: deleteItems.length,
          sales: sales.length,
          history: history.length,
        }),
        new Date().toISOString(),
        'done',
      ]
    );

    await conn.commit();

    res.json({
      success: true,
      message: 'Sync completed.',
    });
  } catch (err) {
    await conn.rollback();
    console.error('Sync error:', err);
    res.status(500).json({
      success: false,
      error: err.message,
    });
  } finally {
    conn.release();
  }
});

module.exports = router;