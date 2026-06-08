const express = require('express');
const mysql = require('mysql2');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

// --- WHATSAPP BOT INTEGRATION ---
let waClient = null;
try {
  const { Client, LocalAuth } = require('whatsapp-web.js');
  const qrcode = require('qrcode-terminal');

  waClient = new Client({
    authStrategy: new LocalAuth()
  });

  waClient.on('qr', (qr) => {
    console.log('\n======================================================');
    console.log('🤖 SCAN QR CODE INI DENGAN WHATSAPP UNTUK MENGAKTIFKAN BOT:');
    qrcode.generate(qr, { small: true });
    console.log('======================================================\n');
  });

  waClient.on('ready', () => {
    console.log('✅ WhatsApp Bot Ready & Connected!');
  });

  waClient.initialize().catch(err => {
    console.warn('⚠️  WhatsApp Bot gagal start (Chrome tidak ditemukan):', err.message);
    console.warn('ℹ️  Server tetap berjalan normal. Jalankan: npx puppeteer browsers install chrome');
  });
} catch (err) {
  console.warn('⚠️  WhatsApp module tidak tersedia:', err.message);
}
// --------------------------------

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(path.join(__dirname)));

// ── UPLOAD FILE ──────────────────────────────────────────
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext  = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext).replace(/[^a-z0-9_\-]/gi, '_');
    cb(null, base + '_' + Date.now() + ext);
  }
});
const upload = multer({ storage, limits: {} });

app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({ success: true, url: '/uploads/' + req.file.filename, filename: req.file.filename });
});

// Serve uploaded files
app.use('/uploads', express.static(UPLOADS_DIR));

// ── MYSQL ─────────────────────────────────────────────────
const db = mysql.createConnection({
  host: 'localhost', user: 'root', password: '', database: 'dimsum'
});
db.connect((err) => {
  if (err) { console.error('MySQL connection error:', err.message); return; }
  console.log('Connected to MySQL database: dimsum');

  db.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS no_hp VARCHAR(20) AFTER nama', () => {});
  db.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS alamat TEXT AFTER no_hp', () => {});
  db.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS harga INT DEFAULT 0', () => {});
  db.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS total INT DEFAULT 0', () => {});
  db.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS bukti_bayar VARCHAR(255)', () => {});
  db.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS status_bayar ENUM('belum','lunas') DEFAULT 'belum'", () => {});
  db.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS no_antrean INT DEFAULT 0 AFTER id', () => {});

  db.query(`CREATE TABLE IF NOT EXISTS feedback (
    id INT AUTO_INCREMENT PRIMARY KEY,
    nama  VARCHAR(100) NOT NULL,
    email VARCHAR(100) NOT NULL,
    pesan TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`, (err) => {
    if (err) console.error('Error creating feedback table:', err.message);
    else console.log('Feedback table ready');
  });
});

// ── SSE CLIENTS ───────────────────────────────────────────
let sseClients = [];

function broadcastSSE(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  sseClients = sseClients.filter(client => {
    try { client.res.write(msg); return true; }
    catch (_) { return false; }
  });
}

// ── CONTENT / INDEX.HTML HELPERS ──────────────────────────
const INDEX_PATH = path.join(__dirname, 'index.html');
function readIndex() { return fs.readFileSync(INDEX_PATH, 'utf8'); }
function writeIndex(html) {
  fs.writeFileSync(INDEX_PATH + '.bak', fs.readFileSync(INDEX_PATH));
  fs.writeFileSync(INDEX_PATH, html, 'utf8');
}

// ── CONTENT.JSON (prices & rekening) ──────────────────────
const CONTENT_JSON_PATH = path.join(__dirname, 'content.json');
function readContentJson() {
  try { return JSON.parse(fs.readFileSync(CONTENT_JSON_PATH, 'utf8')); }
  catch (_) { return {}; }
}
function writeContentJson(data) {
  fs.writeFileSync(CONTENT_JSON_PATH, JSON.stringify(data, null, 2), 'utf8');
}

// ═══════════════════════════════════════════════════════════
// API — ORDERS
// ═══════════════════════════════════════════════════════════

// GET semua orders
app.get('/api/orders', (req, res) => {
  db.query('SELECT * FROM orders ORDER BY created_at ASC', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true, data: rows, orders: rows });
  });
});

// GET histori order by no_hp (untuk user)
app.get('/api/orders/user', (req, res) => {
  const { no_hp } = req.query;
  if (!no_hp) return res.status(400).json({ error: 'no_hp wajib diisi' });
  // Bersihkan karakter non-digit untuk fleksibilitas
  const cleaned = no_hp.replace(/\D/g, '');
  db.query(
    `SELECT id, nama, no_hp, produk, jumlah, total, harga, status_bayar, bukti_bayar, created_at
     FROM orders
     WHERE REPLACE(REPLACE(REPLACE(no_hp, ' ', ''), '-', ''), '+', '') LIKE ?
     ORDER BY created_at DESC
     LIMIT 20`,
    [`%${cleaned}%`],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true, orders: rows });
    }
  );
});


// POST order baru
app.post('/api/orders', (req, res) => {
  const { nama, no_hp, alamat, produk, jumlah, harga, total, bukti_bayar } = req.body;
  if (!nama || !produk) return res.status(400).json({ error: 'nama dan produk wajib diisi' });

  // Dapatkan no_antrean untuk hari ini
  db.query(
    'SELECT COALESCE(MAX(no_antrean), 0) AS max_antrean FROM orders WHERE DATE(created_at) = CURDATE()',
    (err, rows) => {
      let nextAntrean = 1;
      if (!err && rows && rows.length > 0) {
        nextAntrean = rows[0].max_antrean + 1;
      }

      // Periksa apakah ada manual reset dari admin panel
      const cj = readContentJson();
      if (cj && cj.next_queue_num !== undefined) {
        nextAntrean = cj.next_queue_num;
        delete cj.next_queue_num;
        writeContentJson(cj);
      }

      db.query(
        'INSERT INTO orders (nama, no_hp, alamat, produk, jumlah, harga, total, bukti_bayar, no_antrean) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [nama, no_hp || '', alamat || '', produk, jumlah || 1, harga || 0, total || harga || 0, bukti_bayar || '', nextAntrean],
        (err, result) => {
          if (err) return res.status(500).json({ error: err.message });

          const newOrder = {
            id: result.insertId, nama, no_hp, alamat, produk,
            jumlah: jumlah || 1, harga: harga || 0, total: total || harga || 0,
            bukti_bayar: bukti_bayar || '', status_bayar: 'belum',
            no_antrean: nextAntrean,
            created_at: new Date()
          };

          // Broadcast ke admin via SSE
          broadcastSSE('new_order', newOrder);

          // Kirim notif WhatsApp ke admin (jika bot aktif)
          if (waClient) {
            const adminNumber = '628xxxxxxxx@c.us'; // Ganti dengan nomor admin
            const msg = `🛎️ ORDER BARU (Antrean #${nextAntrean})!\nNama: ${nama}\nHP: ${no_hp}\nProduk: ${produk}\nTotal: Rp ${Number(total||harga||0).toLocaleString('id-ID')}\nAlamat: ${alamat}`;
            waClient.sendMessage(adminNumber, msg).catch(() => {});
          }

          res.json({ success: true, id: result.insertId, no_antrean: nextAntrean });
        }
      );
    }
  );
});

// DELETE order
app.delete('/api/orders/:id', (req, res) => {
  db.query('DELETE FROM orders WHERE id = ?', [req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    broadcastSSE('order_deleted', { id: Number(req.params.id) });
    res.json({ success: true });
  });
});

// POST reset/truncate orders
app.post('/api/orders/reset', (req, res) => {
  try {
    const cj = readContentJson();
    cj.next_queue_num = 1;
    writeContentJson(cj);
    broadcastSSE('orders_reset', {});
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH status pembayaran
app.patch('/api/orders/:id/status', (req, res) => {
  const { status_bayar } = req.body;
  db.query('UPDATE orders SET status_bayar = ? WHERE id = ?', [status_bayar, req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    broadcastSSE('order_update', { id: Number(req.params.id), status_bayar });
    res.json({ success: true });
  });
});

// PATCH harga/total order
app.patch('/api/orders/:id/harga', (req, res) => {
  const { harga, total } = req.body;
  db.query('UPDATE orders SET harga = ?, total = ? WHERE id = ?', [harga || 0, total || harga || 0, req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    broadcastSSE('order_update', { id: Number(req.params.id), harga, total: total || harga });
    res.json({ success: true });
  });
});

// ── SSE STREAM ────────────────────────────────────────────
app.get('/api/orders/stream', (req, res) => {
  res.set({
    'Content-Type':  'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection':    'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  res.write('event: connected\ndata: {"ok":true}\n\n');

  const client = { res };
  sseClients.push(client);

  // Kirim harga & rekening terkini saat client konek
  const cj = readContentJson();
  if (cj.prices)   res.write(`event: prices_update\ndata: ${JSON.stringify(cj.prices)}\n\n`);
  if (cj.rekening) res.write(`event: rekening_update\ndata: ${JSON.stringify(cj.rekening)}\n\n`);

  // Keep-alive ping
  const timer = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (_) {}
  }, 25000);

  req.on('close', () => {
    clearInterval(timer);
    sseClients = sseClients.filter(c => c !== client);
  });
});

// ═══════════════════════════════════════════════════════════
// API — FEEDBACK
// ═══════════════════════════════════════════════════════════

app.post('/api/feedback', (req, res) => {
  const { nama, email, pesan } = req.body;
  if (!nama || !email || !pesan) return res.status(400).json({ error: 'Semua field wajib diisi' });

  db.query('INSERT INTO feedback (nama, email, pesan) VALUES (?, ?, ?)', [nama, email, pesan], (err, result) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true, id: result.insertId });
  });
});

app.get('/api/feedback', (req, res) => {
  db.query('SELECT * FROM feedback ORDER BY created_at DESC', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    // Kirim dengan key 'data' agar kompatibel dengan admin panel
    res.json({ success: true, data: rows, feedback: rows });
  });
});

app.delete('/api/feedback/:id', (req, res) => {
  db.query('DELETE FROM feedback WHERE id = ?', [req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

// ═══════════════════════════════════════════════════════════
// API — PRICES (harga produk)
// ═══════════════════════════════════════════════════════════

app.get('/api/content/prices', (req, res) => {
  const cj = readContentJson();
  res.json({ success: true, prices: cj.prices || null });
});

app.post('/api/content/prices', (req, res) => {
  try {
    const { prices } = req.body;
    const cj = readContentJson();
    cj.prices = prices;
    writeContentJson(cj);
    broadcastSSE('prices_update', prices);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════
// API — REKENING
// ═══════════════════════════════════════════════════════════

app.get('/api/content/rekening', (req, res) => {
  const cj = readContentJson();
  res.json({ success: true, rekening: cj.rekening || [] });
});

app.post('/api/content/rekening', (req, res) => {
  try {
    const { rekening } = req.body;
    const cj = readContentJson();
    cj.rekening = rekening;
    writeContentJson(cj);
    broadcastSSE('rekening_update', rekening);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════
// API — CONTENT (index.html editor)
// ═══════════════════════════════════════════════════════════

// GET hero video URL
app.get('/api/content/hero-video', (req, res) => {
  try {
    const html = readIndex();
    const match = html.match(/<video class="hero-video-bg"[\s\S]*?<source src="([^"]*)" type="video\/mp4">/);
    res.json({
      success: true,
      data: { url: match ? match[1] : '' },
      url: match ? match[1] : ''
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Alias endpoint hero-video-only (dipanggil admin panel saat upload video)
app.post('/api/content/hero-video-only', (req, res) => {
  try {
    const { video } = req.body;
    let html = readIndex();
    html = html.replace(
      /(<video class="hero-video-bg"[\s\S]*?<source src=")[^"]*(") type="video\/mp4">/,
      `$1${video}$2 type="video/mp4">`
    );
    writeIndex(html);
    broadcastSSE('content_update', { section: 'hero-video', data: { video } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET semua konten sekaligus — juga kirim sebagai `data` untuk kompatibilitas
app.get('/api/content/all', (req, res) => {
  try {
    const html = readIndex();

    // HERO
    const badge      = (html.match(/<div class="hero-badge">([^<]*)/) || [])[1] || '';
    const title1     = (html.match(/<span class="hero-title-line1">([^<]*)/) || [])[1] || '';
    const title2     = (html.match(/<span class="hero-title-line2">([^<]*)/) || [])[1] || '';
    const subtitle   = (html.match(/<p class="hero-subtitle">([^<]*)/) || [])[1] || '';
    const btnPrimary = (html.match(/<a href="#menu" class="btn-primary">([^<]*)/) || [])[1] || '';
    const btnOutline = (html.match(/<button class="btn-outline" onclick="openAboutPopup\(\)">([^<]*)/) || [])[1] || '';
    const tagline    = (html.match(/<div id="tagline">\s*<p>([^<]*)/) || [])[1] || '';
    const videoMatch = html.match(/<video class="hero-video-bg"[\s\S]*?<source src="([^"]*)" type="video\/mp4">/);
    const video      = videoMatch ? videoMatch[1] : '';

    // ABOUT
    const aboutHeroTitle    = (html.match(/<h1 class="about-hero-title">([\s\S]*?)<\/h1>/) || [])[1]
                               ?.replace(/<[^>]*>/g, '').replace('Dimbacksoww', '').trim() || '';
    const aboutHeroSubtitle = (html.match(/<p class="about-hero-subtitle">([^<]*)/) || [])[1] || '';
    const statNums  = [...html.matchAll(/<div class="about-stat-num">([^<]*)<\/div>/g)].map(m => m[1]);
    const statLbls  = [...html.matchAll(/<div class="about-stat-label">([^<]*)<\/div>/g)].map(m => m[1]);
    const aboutParas = [...html.matchAll(/<p class="about-text">\s*([\s\S]*?)\s*<\/p>/g)].map(m => m[1].trim());
    const visiMatch = html.match(/Visi Kami<\/h2>[\s\S]*?<p class="about-text">\s*([\s\S]*?)\s*<\/p>/);
    const visi = visiMatch ? visiMatch[1].trim() : '';
    const misiMatch = html.match(/<ul class="about-mission-list">([\s\S]*?)<\/ul>/);
    const misi = misiMatch
      ? [...misiMatch[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => m[1].trim()).join('\n')
      : '';
    const keunggulanImgs = [...html.matchAll(/<div class="keunggulan-item">[\s\S]*?<img src="([^"]*)"[^>]*>/g)].map(m => m[1]);

    // GALERI
    const galeriItems = [];
    const galeriMatch = html.match(/<div class="galeri-grid">([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/);
    if (galeriMatch) {
      const itemRegex = /<div class="galeri-item"\s*title="([^"]*)"[^>]*>([\s\S]*?)<\/div>/g;
      const matches = [...galeriMatch[1].matchAll(itemRegex)];
      matches.forEach(m => {
        const title = m[1];
        const inner = m[2];
        let type = 'image';
        let src = '';
        
        const videoMatch = inner.match(/<video[\s\S]*?<source src="([^"]*)"/);
        if (videoMatch) {
          type = 'video';
          src = videoMatch[1];
        } else {
          const imgMatch = inner.match(/<img src="([^"]*)"/);
          if (imgMatch) {
            src = imgMatch[1];
          }
        }
        
        if (src) {
          galeriItems.push({ src, type, title });
        }
      });
    }

    // MENU items (dari script)
    const menuMatch = html.match(/const menuItems\s*=\s*(\[[\s\S]*?\]);/);
    let menuItems = [];
    if (menuMatch) {
      try { menuItems = JSON.parse(menuMatch[1]); } catch (_) {}
    }

    // CONTACT
    const contactVals = [...html.matchAll(/<div class="contact-info-value">([^<]*)<\/div>/g)].map(m => m[1]);
    const waMatch  = html.match(/wa\.me\/(\d+)/);
    const mapMatch = html.match(/src="(https:\/\/www\.google\.com\/maps[^"]+)"/);
    const footerBrand  = (html.match(/<div class="footer-logo">([^<]*)/) || [])[1] || '';
    const footerSlogan = (html.match(/<footer[^>]*>[\s\S]*?<p>([^<]*)/) || [])[1] || '';

    // PROSPEK
    const prospekCards = [];
    const prospekMatch = html.match(/<div class="prospek-grid">([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/);
    if (prospekMatch) {
      [...prospekMatch[1].matchAll(/<div class="prospek-icon">([\s\S]*?)<\/div>[\s\S]*?<h3>([\s\S]*?)<\/h3>[\s\S]*?<p>([\s\S]*?)<\/p>/g)]
        .forEach(m => prospekCards.push({ icon: m[1].trim(), title: m[2].trim(), desc: m[3].trim() }));
    }

    const cj = readContentJson();
    res.json({
      success: true,
      data: {
        hero:    { badge, title1, title2, subtitle, btnPrimary, btnOutline, tagline, video },
        about:   { title: aboutHeroTitle, subtitle: aboutHeroSubtitle,
                   stats: statNums.map((n, i) => ({ num: n, label: statLbls[i] })),
                   paras: aboutParas, visi, misi, keunggulan: keunggulanImgs },
        galeri:  galeriItems,
        menu:    menuItems,
        contact: { email: contactVals[0] || '', lokasi: contactVals[1] || '',
                   wa: waMatch ? waMatch[1] : '', maps: mapMatch ? mapMatch[1] : '',
                   footerBrand, footerSlogan },
        prospek: prospekCards,
        rekening: cj.rekening || []
      }
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST update hero
app.post('/api/content/hero', (req, res) => {
  try {
    const { badge, title1, title2, subtitle, btnPrimary, btnOutline, tagline } = req.body;
    let html = readIndex();

    if (badge      !== undefined) html = html.replace(/(<div class="hero-badge">)[^<]*/, `$1${badge}`);
    if (title1     !== undefined) html = html.replace(/(<span class="hero-title-line1">)[^<]*/, `$1${title1}`);
    if (title2     !== undefined) html = html.replace(/(<span class="hero-title-line2">)[^<]*/, `$1${title2}`);
    if (subtitle   !== undefined) html = html.replace(/(<p class="hero-subtitle">)[^<]*/, `$1${subtitle}`);
    if (btnPrimary !== undefined) html = html.replace(/(<a href="#menu" class="btn-primary">)[^<]*/, `$1${btnPrimary}`);
    if (btnOutline !== undefined) html = html.replace(/(<button class="btn-outline" onclick="openAboutPopup\(\)">)[^<]*/, `$1${btnOutline}`);
    if (tagline    !== undefined) html = html.replace(/(<div id="tagline">\s*<p>)[^<]*/, `$1${tagline}`);

    writeIndex(html);
    broadcastSSE('content_update', { section: 'hero', data: req.body });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST update hero video
app.post('/api/content/hero-video', (req, res) => {
  try {
    const { url } = req.body;
    let html = readIndex();
    html = html.replace(
      /(<video class="hero-video-bg"[\s\S]*?<source src=")[^"]*(" type="video\/mp4">)/,
      `$1${url}$2`
    );
    writeIndex(html);
    broadcastSSE('content_update', { section: 'hero-video', data: { video: url } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST update about
app.post('/api/content/about', (req, res) => {
  try {
    const { heroTitle, heroSubtitle, stat1num, stat1lbl, stat2num, stat2lbl, stat3num, stat3lbl,
            para1, para2, visi, misi } = req.body;
    let html = readIndex();

    // stat nums
    const statNums = html.match(/<div class="about-stat-num">([^<]*)<\/div>/g) || [];
    if (stat1num && statNums[0]) html = html.replace(statNums[0], `<div class="about-stat-num">${stat1num}</div>`);
    if (stat2num && statNums[1]) html = html.replace(statNums[1], `<div class="about-stat-num">${stat2num}</div>`);
    if (stat3num && statNums[2]) html = html.replace(statNums[2], `<div class="about-stat-num">${stat3num}</div>`);

    // stat labels
    const statLbls = html.match(/<div class="about-stat-label">([^<]*)<\/div>/g) || [];
    if (stat1lbl && statLbls[0]) html = html.replace(statLbls[0], `<div class="about-stat-label">${stat1lbl}</div>`);
    if (stat2lbl && statLbls[1]) html = html.replace(statLbls[1], `<div class="about-stat-label">${stat2lbl}</div>`);
    if (stat3lbl && statLbls[2]) html = html.replace(statLbls[2], `<div class="about-stat-label">${stat3lbl}</div>`);

    // about-text paras
    const parasMatch = [...html.matchAll(/<p class="about-text">\s*([\s\S]*?)\s*<\/p>/g)];
    if (para1 && parasMatch[0]) html = html.replace(parasMatch[0][0], `<p class="about-text">${para1}</p>`);
    if (para2 && parasMatch[1]) html = html.replace(parasMatch[1][0], `<p class="about-text">${para2}</p>`);
    if (visi  && parasMatch[2]) html = html.replace(parasMatch[2][0], `<p class="about-text">${visi}</p>`);

    // misi list
    if (misi) {
      const misiItems = misi.split('\n').filter(l => l.trim()).map(l => `<li>${l.trim()}</li>`).join('\n              ');
      html = html.replace(
        /<ul class="about-mission-list">([\s\S]*?)<\/ul>/,
        `<ul class="about-mission-list">\n              ${misiItems}\n            </ul>`
      );
    }

    writeIndex(html);
    broadcastSSE('content_update', { section: 'about', data: req.body });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST update keunggulan images
app.post('/api/content/keunggulan', (req, res) => {
  try {
    const { img1, img2, img3 } = req.body;
    let html = readIndex();
    const matches = [...html.matchAll(/<div class="keunggulan-item">[\s\S]*?<img src="([^"]*)"[^>]*>/g)];
    if (img1 && matches[0]) html = html.replace(matches[0][0], matches[0][0].replace(/src="[^"]*"/, `src="${img1}"`));
    if (img2 && matches[1]) html = html.replace(matches[1][0], matches[1][0].replace(/src="[^"]*"/, `src="${img2}"`));
    if (img3 && matches[2]) html = html.replace(matches[2][0], matches[2][0].replace(/src="[^"]*"/, `src="${img3}"`));
    writeIndex(html);
    broadcastSSE('content_update', { section: 'keunggulan', data: req.body });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST update galeri
app.post('/api/content/galeri', (req, res) => {
  try {
    const { items } = req.body; // array of { src, type, title }
    let html = readIndex();
    const gridInner = items.map(item => {
      if (item.type === 'video') {
        return `<div class="galeri-item" title="${item.title || ''}" onclick="openImageModal('${item.src}')">
              <video style="width:100%;height:100%;object-fit:cover;" muted autoplay loop playsinline>
                <source src="${item.src}" type="video/mp4">
              </video>
            </div>`;
      }
      return `<div class="galeri-item" title="${item.title || ''}" onclick="openImageModal('${item.src}')">
              <img src="${item.src}" alt="${item.title || 'Galeri'}" style="width:100%;height:100%;object-fit:cover;" loading="lazy">
            </div>`;
    }).join('\n            ');
    html = html.replace(
      /(<div class="galeri-grid">)([\s\S]*?)(<\/div>\s*<\/div>\s*<\/section>)/,
      `$1\n            ${gridInner}\n          $3`
    );
    writeIndex(html);
    broadcastSSE('content_update', { section: 'galeri', data: { items } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST update menu items
app.post('/api/content/menu', (req, res) => {
  try {
    const { items } = req.body;
    let html = readIndex();
    html = html.replace(
      /const menuItems\s*=\s*\[[\s\S]*?\];/,
      `const menuItems = ${JSON.stringify(items, null, 2)};`
    );
    writeIndex(html);
    broadcastSSE('content_update', { section: 'menu', data: { items } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST update contact
app.post('/api/content/contact', (req, res) => {
  try {
    const { email, lokasi, wa, maps, footerBrand, footerSlogan } = req.body;
    let html = readIndex();

    const vals = html.match(/<div class="contact-info-value">[^<]*<\/div>/g) || [];
    if (email  && vals[0]) html = html.replace(vals[0], `<div class="contact-info-value">${email}</div>`);
    if (lokasi && vals[1]) html = html.replace(vals[1], `<div class="contact-info-value">${lokasi}</div>`);
    if (wa)     html = html.replace(/wa\.me\/\d+/g, `wa.me/${wa}`);
    if (maps)   html = html.replace(/(src=")(https:\/\/www\.google\.com\/maps[^"]+)(")/, `$1${maps}$3`);
    if (footerBrand)  html = html.replace(/(<div class="footer-logo">)[^<]*/, `$1${footerBrand}`);
    if (footerSlogan) {
      html = html.replace(/(<footer[^>]*>[\s\S]*?<p>)[^<]*/, `$1${footerSlogan}`);
    }

    writeIndex(html);
    broadcastSSE('content_update', { section: 'contact', data: req.body });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST update prospek cards
app.post('/api/content/prospek', (req, res) => {
  try {
    const { items } = req.body;
    let html = readIndex();
    const cardsHtml = items.map(c => `
          <div class="prospek-card section-reveal">
            <div class="prospek-icon">${c.icon}</div>
            <h3>${c.title}</h3>
            <p>${c.desc}</p>
          </div>`).join('');
    html = html.replace(
      /(<div class="prospek-grid">)([\s\S]*?)(<\/div>\s*<\/div>\s*<\/section>)/,
      `$1${cardsHtml}\n        $3`
    );
    writeIndex(html);
    broadcastSSE('content_update', { section: 'prospek', data: { items } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── ADMIN PASSWORD ─────────────────────────────────────────
const ADMIN_CRED_PATH = path.join(__dirname, '.admin_cred.json');
function getAdminCred() {
  try { return JSON.parse(fs.readFileSync(ADMIN_CRED_PATH, 'utf8')); }
  catch (_) { return { username: 'admin', password: 'admin123' }; }
}

app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  const cred = getAdminCred();
  if (username === cred.username && password === cred.password) {
    res.json({ success: true });
  } else {
    res.json({ success: false, error: 'Username atau password salah' });
  }
});

app.post('/api/admin/change-password', (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    const cred = getAdminCred();
    if (oldPassword !== cred.password) return res.json({ success: false, error: 'Password lama salah' });
    cred.password = newPassword;
    fs.writeFileSync(ADMIN_CRED_PATH, JSON.stringify(cred, null, 2));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── START SERVER ───────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🚀 Server is running on http://localhost:${PORT}`);
  console.log(`📋 Admin Panel  : http://localhost:${PORT}/admin_panel.html`);
  console.log(`🌐 Website      : http://localhost:${PORT}/index.html\n`);
});