const mysql = require('mysql2/promise');
require('dotenv').config();

const pools = {};


function getPool(branchId) {
  return getMainPool(); // ignore branchId for DB selection
}

function getMainPool() {
  const dbName = process.env.DB_NAME_MAIN; // zwupszwh_zwupszwh_pos_nguwar_1
  if (pools[dbName]) return pools[dbName];

  pools[dbName] = mysql.createPool({
    host:               process.env.DB_HOST || 'localhost',
    port:               parseInt(process.env.DB_PORT) || 3306,
    user:               process.env.DB_USER,
    password:           process.env.DB_PASSWORD,
    database:           dbName,
    waitForConnections: true,
    connectionLimit:    3,
    queueLimit:         0,
    timezone:           '+00:00',
  });

  return pools[dbName];
}

// ✅ No new DB created — just ensure tables exist
async function initBranch(branchId) {
  console.log(`[DB] Branch "${branchId}" ready (shared DB).`);
}

async function initMainDb() {
  const pool = getMainPool();

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS users (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      username   VARCHAR(50) UNIQUE NOT NULL,
      password   VARCHAR(255) NOT NULL,
      branch_id  VARCHAR(50) NOT NULL,
      shop_name  VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS items (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      branch_id  VARCHAR(50) NOT NULL,
      barcode    VARCHAR(100) NOT NULL,
      name       VARCHAR(255) NOT NULL,
      quantity   INT        DEFAULT 0,
      priceUnit  DOUBLE     DEFAULT 0,
      trackStock TINYINT(1) DEFAULT 1,
      saleEffect TINYINT(1) DEFAULT 1,
      UNIQUE KEY uq_branch_barcode (branch_id, barcode)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.execute(`
  CREATE TABLE IF NOT EXISTS sales (
    id        INT AUTO_INCREMENT PRIMARY KEY,
    branch_id VARCHAR(50) NOT NULL,
    clientId  VARCHAR(100) NULL,
    type      VARCHAR(255),
    price     DOUBLE,
    saleDate  VARCHAR(50),
    UNIQUE KEY uq_sales_clientId (clientId)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`);
await pool.execute(`
  CREATE TABLE IF NOT EXISTS item_history (
    id        INT AUTO_INCREMENT PRIMARY KEY,
    branch_id VARCHAR(50) NOT NULL,
    clientId  VARCHAR(100) NULL,
    itemName  VARCHAR(255),
    barcode   VARCHAR(100),
    action    VARCHAR(100),
    qty       INT,
    createdAt VARCHAR(50),
    UNIQUE KEY uq_history_clientId (clientId)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS sync_log (
      id        INT AUTO_INCREMENT PRIMARY KEY,
      branch_id VARCHAR(50),
      deviceId  VARCHAR(100),
      tableName VARCHAR(50),
      operation VARCHAR(50),
      recordId  VARCHAR(100),
      payload   TEXT,
      syncedAt  VARCHAR(50),
      status    VARCHAR(20) DEFAULT 'done'
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  console.log('[DB] All tables ready.');
}

module.exports = { getPool, getMainPool, initBranch, initMainDb };