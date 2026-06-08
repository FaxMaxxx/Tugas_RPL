CREATE DATABASE IF NOT EXISTS dimsum;

USE dimsum;

-- ══ ORDERS ══
CREATE TABLE IF NOT EXISTS orders (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  no_antrean    INT DEFAULT 0,
  nama          VARCHAR(100),
  no_hp         VARCHAR(20),
  alamat        TEXT,
  produk        VARCHAR(255),
  jumlah        INT,
  harga         INT DEFAULT 0,
  total         INT DEFAULT 0,
  bukti_bayar   VARCHAR(255),
  status_bayar  ENUM('belum','lunas') DEFAULT 'belum',
  created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Jalankan ini jika tabel orders sudah ada sebelumnya (tambah kolom yang belum ada)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS no_hp        VARCHAR(20)  AFTER nama;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS alamat       TEXT         AFTER no_hp;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS harga        INT          DEFAULT 0 AFTER jumlah;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS total        INT          DEFAULT 0 AFTER harga;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS bukti_bayar  VARCHAR(255) AFTER total;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS status_bayar ENUM('belum','lunas') DEFAULT 'belum' AFTER bukti_bayar;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS no_antrean    INT          DEFAULT 0 AFTER id;

-- ══ FEEDBACK ══
CREATE TABLE IF NOT EXISTS feedback (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  nama       VARCHAR(100) NOT NULL,
  email      VARCHAR(100) NOT NULL,
  pesan      TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ══ SITE CONTENT ══
CREATE TABLE IF NOT EXISTS site_content (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  section    VARCHAR(50) NOT NULL UNIQUE,
  data       JSON NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);