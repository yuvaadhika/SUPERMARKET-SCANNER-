const express = require('express');
const os = require('node:os');
const path = require('node:path');
const config = require('./src/config');
const { getDb, closeDb } = require('./src/db');
const { startBackupScheduler, stopBackupScheduler } = require('./src/backup');
const apiRoutes = require('./src/routes');

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const addrs = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addrs.push(net.address);
      }
    }
  }
  return addrs;
}

function createApp() {
  // Ensure database schema and seed data initialize immediately
  getDb();

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  // Serve static uploaded staff photos (owner app & scanner display)
  app.use('/uploads', express.static(config.UPLOADS_DIR));

  // Serve bundled local html5-qrcode library offline without needing internet
  app.get('/vendor/html5-qrcode.min.js', (_req, res) => {
    res.sendFile(
      path.join(config.ROOT_DIR, 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js')
    );
  });

  // API Routes
  app.use('/api', apiRoutes);

  // Clean friendly page routes
  app.get('/scanner', (_req, res) => {
    res.sendFile(path.join(config.ROOT_DIR, 'public', 'scanner.html'));
  });
  app.get('/idcard-print', (_req, res) => {
    res.sendFile(path.join(config.ROOT_DIR, 'public', 'idcard-print.html'));
  });

  // Static PWA & Web App UI
  app.use(express.static(path.join(config.ROOT_DIR, 'public')));

  // Fallback to SPA shell
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(config.ROOT_DIR, 'public', 'index.html'));
  });

  return app;
}

if (require.main === module) {
  const app = createApp();
  startBackupScheduler();

  const server = app.listen(config.PORT, config.HOST, () => {
    const lanIps = getLanAddresses();
    console.log('===========================================================');
    console.log('  SmartMart Supermarket — Attendance & Payroll App Running');
    console.log('===========================================================');
    console.log(`  Owner App (Local):   http://localhost:${config.PORT}`);
    console.log(`  Scanner Kiosk:       http://localhost:${config.PORT}/scanner`);
    for (const ip of lanIps) {
      console.log(`  LAN / Mobile URL:    http://${ip}:${config.PORT}`);
      console.log(`  Counter Scanner LAN: http://${ip}:${config.PORT}/scanner`);
    }
    console.log('  Default Owner Login: username = owner | password = admin123');
    console.log('===========================================================');
  });

  server.on('error', (err) => {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  });

  const shutdown = () => {
    stopBackupScheduler();
    server.close(() => {
      closeDb();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
