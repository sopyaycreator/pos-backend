const express = require('express');
const router = express.Router({ mergeParams: true });
const { getMainPool } = require('../config/db');

/**
 * POST /api/:branchId/sync
 *
 * THE RULE:
 *   The server never accepts an absolute `quantity` from a device.
 *   Devices report what HAPPENED (delta: -2, +5). The server adds up.
 *
 *     Device A: -2 ─┐
 *                   ├─→ 10 - 2 - 1 = 7   both sales survive
 *     Device B: -1 ─┘
 *
 *   Old behaviour: A wrote 8, B wrote 9, last one won = 9.
 *
 * IDEMPOTENCY:
 *   Every movement carries a device-generated `clientId`. INSERT IGNORE
 *   plus the UNIQUE key means a retried push is skipped, not re-applied.
 *   This matters because the Flutter client falls back to individual
 *   re-sends after a timeout — and a timeout often means the batch
 *   actually succeeded.
 *
 * COMPATIBILITY:
 *   Devices that haven't been updated send no `syncVersion`. They are
 *   handled by the legacy path so a half-migrated fleet keeps working.
 */
router.post('/', async (req, res) => {
  const startedAt = Date.now();
  const { branchId } = req.params;

  const {
    syncVersion = 1,
    deviceId = null,
    items = [],
    editItems = [],
    deleteItems = [],
    sales = [],
    history = [],
    stockTake = [],
  } = req.body;

  const isV2 = parseInt(syncVersion) >= 2;

  let pool;
  let conn;
  try {
    pool = getMainPool();
    conn = await pool.getConnection();
  } catch (e) {
    console.error('[SYNC] connection unavailable:', e.message);
    return res.status(503).json({ success: false, error: 'Database busy, retry.' });
  }

  try {
    console.log(
      `[SYNC START] branch=${branchId} device=${deviceId} v=${syncVersion} ` +
      `items=${items.length} edit=${editItems.length} del=${deleteItems.length} ` +
      `sales=${sales.length} history=${history.length} stockTake=${stockTake.length}`
    );

    await conn.beginTransaction();

    let applied = 0;
    let skippedDuplicates = 0;
    let unapplied = 0;

    // ------------------------------------------------------------------
    // 1. Item master data
    //    v2: quantity is set only when the row is brand new. On an
    //        existing row it is deliberately left alone.
    //    v1: legacy absolute overwrite, so old devices still function.
    // ------------------------------------------------------------------
    for (const item of items) {
      const barcode = (item.barcode ?? '').toString().trim();
      if (!barcode) continue;

      const params = [
        branchId,
        barcode,
        item.name ?? 'Unknown Item',
        parseInt(item.quantity) || 0,
        item.priceUnit ?? 0,
        item.trackStock ?? 1,
        item.saleEffect ?? 1,
        item.isDeleted ?? 0,
      ];

      if (isV2) {
        await conn.execute(
          `INSERT INTO items
             (branch_id, barcode, name, quantity, priceUnit, trackStock, saleEffect, isDeleted)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             name       = VALUES(name),
             priceUnit  = VALUES(priceUnit),
             trackStock = VALUES(trackStock),
             saleEffect = VALUES(saleEffect),
             isDeleted  = VALUES(isDeleted)`,
          //   quantity is absent from this list. That omission is the fix.
          params
        );
      } else {
        await conn.execute(
          `INSERT INTO items
             (branch_id, barcode, name, quantity, priceUnit, trackStock, saleEffect, isDeleted)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             name       = VALUES(name),
             quantity   = VALUES(quantity),
             priceUnit  = VALUES(priceUnit),
             trackStock = VALUES(trackStock),
             saleEffect = VALUES(saleEffect),
             isDeleted  = VALUES(isDeleted)`,
          params
        );
      }
    }

    // ------------------------------------------------------------------
    // 2. Edits — v2 never touches quantity
    // ------------------------------------------------------------------
    for (const item of editItems) {
      const barcode = (item.barcode ?? '').toString().trim();
      if (!barcode) continue;

      if (isV2) {
        await conn.execute(
          `UPDATE items SET name = ?, priceUnit = ?, trackStock = ?, saleEffect = ?
            WHERE branch_id = ? AND barcode = ?`,
          [
            item.name ?? 'Unknown Item',
            item.priceUnit ?? 0,
            item.trackStock ?? 1,
            item.saleEffect ?? 1,
            branchId,
            barcode,
          ]
        );
      } else {
        await conn.execute(
          `UPDATE items SET name = ?, quantity = ?, priceUnit = ?, trackStock = ?, saleEffect = ?
            WHERE branch_id = ? AND barcode = ?`,
          [
            item.name ?? 'Unknown Item',
            parseInt(item.quantity) || 0,
            item.priceUnit ?? 0,
            item.trackStock ?? 1,
            item.saleEffect ?? 1,
            branchId,
            barcode,
          ]
        );
      }
    }

    // ------------------------------------------------------------------
    // 3. Soft delete — log the stock removal so the ledger balances
    // ------------------------------------------------------------------
    for (const item of deleteItems) {
      const barcode = (typeof item === 'string' ? item : item?.barcode || '')
        .toString().trim();
      if (!barcode) continue;

      const [rows] = await conn.execute(
        'SELECT name, quantity FROM items WHERE branch_id = ? AND barcode = ?',
        [branchId, barcode]
      );

      if (rows.length && rows[0].quantity) {
        await conn.execute(
          `INSERT IGNORE INTO item_history
             (branch_id, deviceId, clientId, itemName, barcode, action, qty, delta, createdAt)
           VALUES (?, ?, ?, ?, ?, 'Deleted Item', ?, ?, ?)`,
          [
            branchId,
            deviceId,
            `srv-del-${branchId}-${barcode}-${Date.now()}`,
            rows[0].name,
            barcode,
            rows[0].quantity,
            -rows[0].quantity,
            new Date().toISOString(),
          ]
        );
      }

      await conn.execute(
        'UPDATE items SET isDeleted = 1, quantity = 0 WHERE branch_id = ? AND barcode = ?',
        [branchId, barcode]
      );
    }

    // ------------------------------------------------------------------
    // 4. Sales receipts — already idempotent on clientId
    // ------------------------------------------------------------------
    for (const sale of sales) {
      const cleanClientId =
        sale.clientId && sale.clientId.toString().trim() !== ''
          ? sale.clientId.toString().trim()
          : null;

      await conn.execute(
        `INSERT INTO sales (branch_id, clientId, type, price, saleDate)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           type = VALUES(type), price = VALUES(price), saleDate = VALUES(saleDate)`,
        [
          branchId,
          cleanClientId,
          sale.type ?? 'sale',
          sale.price ?? 0,
          sale.saleDate ?? new Date().toISOString(),
        ]
      );
    }

    // ==================================================================
    // 5. STOCK MOVEMENTS — the heart of the fix
    // ==================================================================
    for (const h of history) {
      const barcode = (h.barcode ?? '').toString().trim();
      const clientId =
        h.clientId && h.clientId.toString().trim() !== ''
          ? h.clientId.toString().trim()
          : null;

      if (!barcode || !clientId) {
        // Without a clientId a retry would subtract twice. Refuse instead.
        console.warn('[SYNC] history row missing clientId/barcode — skipped');
        continue;
      }

      const delta = resolveDelta(h, isV2);

      // INSERT IGNORE: already-stored clientId → affectedRows 0 → skip.
      const [ins] = await conn.execute(
        `INSERT IGNORE INTO item_history
           (branch_id, deviceId, clientId, itemName, barcode, action, qty, delta, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          branchId,
          h.deviceId ?? deviceId,
          clientId,
          h.itemName ?? 'Unknown Item',
          barcode,
          h.action ?? 'Sale',
          Math.abs(parseInt(h.qty) || 0),
          delta,
          h.createdAt ?? new Date().toISOString(),
        ]
      );

      if (ins.affectedRows === 0) {
        skippedDuplicates++;
        continue;
      }

      if (delta !== 0) {
        // MySQL computes quantity + delta inside the row lock.
        // Two devices cannot clobber each other.
        const [upd] = await conn.execute(
          `UPDATE items SET quantity = quantity + ?
            WHERE branch_id = ? AND barcode = ? AND trackStock = 1`,
          [delta, branchId, barcode]
        );

        if (upd.affectedRows === 0) {
          // Item missing or untracked. The history row IS stored, so a
          // retry is treated as a duplicate — this delta is gone.
          unapplied++;
          console.warn(
            `[SYNC] delta ${delta} NOT applied — no tracked item ` +
            `(branch=${branchId} barcode=${barcode} clientId=${clientId})`
          );
        } else {
          applied++;
        }
      }
    }

    // ------------------------------------------------------------------
    // 6. Stock take — the one legitimate absolute write.
    //    Someone counted the shelf; their count wins by definition.
    // ------------------------------------------------------------------
    for (const st of stockTake) {
      const barcode = (st.barcode ?? '').toString().trim();
      const countedQty = parseInt(st.countedQty ?? st.qty);
      if (!barcode || Number.isNaN(countedQty)) continue;

      const [rows] = await conn.execute(
        'SELECT name, quantity FROM items WHERE branch_id = ? AND barcode = ?',
        [branchId, barcode]
      );
      if (!rows.length) continue;

      await conn.execute(
        `INSERT IGNORE INTO item_history
           (branch_id, deviceId, clientId, itemName, barcode, action, qty, delta, createdAt)
         VALUES (?, ?, ?, ?, ?, 'Stock Take', ?, ?, ?)`,
        [
          branchId,
          deviceId,
          st.clientId ?? `srv-stk-${branchId}-${barcode}-${Date.now()}`,
          rows[0].name,
          barcode,
          countedQty,
          countedQty - (rows[0].quantity || 0),
          st.createdAt ?? new Date().toISOString(),
        ]
      );

      await conn.execute(
        'UPDATE items SET quantity = ? WHERE branch_id = ? AND barcode = ? AND trackStock = 1',
        [countedQty, branchId, barcode]
      );
    }

    await conn.commit();

    // ------------------------------------------------------------------
    // 7. Return authoritative stock so the device can replace its numbers.
    //    The server is the only party that has seen every device.
    // ------------------------------------------------------------------
    const [currentItems] = await conn.execute(
      `SELECT barcode, name, quantity, priceUnit, trackStock, saleEffect, isDeleted
         FROM items WHERE branch_id = ?`,
      [branchId]
    );

    // Sync log after commit, so a logging failure can't roll back real work
    try {
      await conn.execute(
        `INSERT INTO sync_log
           (branch_id, deviceId, tableName, operation, recordId, payload, syncedAt, status)
         VALUES (?, ?, 'sync', 'bulk_sync', NULL, ?, ?, ?)`,
        [
          branchId,
          deviceId,
          JSON.stringify({
            syncVersion,
            items: items.length,
            editItems: editItems.length,
            deleteItems: deleteItems.length,
            sales: sales.length,
            history: history.length,
            stockTake: stockTake.length,
            movementsApplied: applied,
            duplicatesSkipped: skippedDuplicates,
            deltasUnapplied: unapplied,
          }),
          new Date().toISOString(),
          unapplied > 0 ? 'warn' : 'done',
        ]
      );
    } catch (logErr) {
      console.error('[SYNC LOG ERROR]', logErr.message);
    }

    console.log(
      `[SYNC OK] branch=${branchId} applied=${applied} dup=${skippedDuplicates} ` +
      `unapplied=${unapplied} ms=${Date.now() - startedAt}`
    );

    return res.json({
      success: true,
      message: 'Sync completed.',
      movementsApplied: applied,
      duplicatesSkipped: skippedDuplicates,
      deltasUnapplied: unapplied,
      items: currentItems,
      durationMs: Date.now() - startedAt,
    });

  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    console.error('[SYNC ERROR]', err);
    return res.status(500).json({ success: false, error: err.message });
  } finally {
    conn.release();
  }
});


/**
 * Turn a history row into a signed delta.
 *
 * Real action values in this database:
 *   Added Item     649   qty = opening stock      → +qty  (already a delta)
 *   Updated Item  1088   qty = amount added       → +qty  (already a delta)
 *   Deleted Item   283   qty = stock at deletion  → -qty  (already a delta)
 *   Edited Item   1821   qty = new ABSOLUTE total → NOT a delta
 *
 * There was no 'Sale' action at all — sales never reached this table,
 * which is the root cause. v2 clients send them with a negative delta.
 */
function resolveDelta(h, isV2) {
  // Preferred: the app sent an explicit signed delta.
  if (h.delta !== undefined && h.delta !== null && h.delta !== '') {
    return parseInt(h.delta) || 0;
  }

  const qty = Math.abs(parseInt(h.qty) || 0);
  const action = (h.action ?? '').toString().trim().toLowerCase();

  switch (action) {
    case 'added item':
    case 'updated item':
      return qty;

    case 'deleted item':
      return -qty;

    case 'edited item':
      // qty is an ABSOLUTE total. Applying it as a delta would inflate
      // stock by the whole shelf count. v2 clients send a computed delta.
      if (isV2) {
        console.warn(
          `[SYNC] v2 'Edited Item' arrived with no delta (barcode=${h.barcode}) — ignored`
        );
      }
      return 0;

    default:
      if (action.includes('sale') || action.includes('sold')) return -qty;
      if (action.includes('return') || action.includes('void')) return qty;
      console.warn(`[SYNC] unknown action "${h.action}" — stock unchanged`);
      return 0;
  }
}

module.exports = router;