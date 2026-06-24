const express = require('express');
const router = express.Router();
const mysql = require('mysql2/promise');
require('dotenv').config();

// GET all branches (lists all pos_ databases)
router.get('/', async (req, res) => {
  try {
    const conn = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
    });
    const prefix = process.env.DB_NAME_PREFIX || 'pos';
    const [rows] = await conn.execute(
      `SELECT schema_name AS dbName FROM information_schema.schemata WHERE schema_name LIKE ?`,
      [`${prefix}_%`]
    );
    await conn.end();
    const branches = rows.map(r => ({
      id: r.dbName.replace(`${prefix}_`, ''),
      name: r.dbName.replace(`${prefix}_`, '').replace(/_/g, ' '),
      database: r.dbName
    }));
    res.json({ success: true, data: branches });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
