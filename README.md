# Royal 21 — Multiplayer Blackjack

Blackjack multiplayer player-vs-player, maksimal **7 pemain per room**, tanpa bandar, dengan poin virtual. Frontend statis + Cloudflare Worker + Durable Objects (WebSocket room) + D1 (akun, saldo, leaderboard, riwayat).

> **Poin virtual saja.** Tidak ada deposit, penarikan, pembelian poin, atau uang asli. Jangan gunakan sistem ini untuk taruhan uang asli.

## Fitur
- Register/login (password di-hash PBKDF2, token HMAC).
- 1.000 poin awal untuk akun baru.
- Room privat 6 karakter, maksimal 7 pemain.
- Host membuat room dan menentukan taruhan (50–1.000 poin pada UI; server membatasi 10–10.000).
- Ready check, realtime WebSocket, Hit / Stand / Double.
- Tidak ada dealer. Nilai tertinggi yang tidak Bust menang.
- Jika seri di nilai tertinggi, pemain seri berbagi **taruhan pemain yang kalah** secara rata. Sisa pembagian 1 poin dibagikan berurutan ke pemenang.
- Jika semua pemain Bust, taruhan dikembalikan.
- Leaderboard dan riwayat.

## Aturan ronde
1. Minimal 2 pemain dan maksimal 7.
2. Semua pemain harus Ready sebelum host memulai.
3. Setiap pemain membayar stake awal; kartu dibagikan server-side.
4. Giliran mengikuti urutan pemain yang masuk room. Pemain dapat Hit, Stand, atau Double (hanya pada dua kartu pertama; menambah taruhan sebesar stake awal).
5. Nilai A = 1 atau 11, J/Q/K = 10. Bust jika >21.
6. Semua yang tidak Bust dibandingkan. Nilai tertinggi menang; jika tie, pemain seri membagi stake para pemain yang kalah.
7. Jika semua Bust, stake dikembalikan.
8. Setelah ronde selesai, semua saldo dan hasil disimpan ke D1.

## Persyaratan
- Node.js 20+ (disarankan)
- Akun Cloudflare
- npm

## Jalankan lokal
```bash
npm install
npx wrangler login
```

Buat database D1:
```bash
npx wrangler d1 create blackjack-db
```
Salin `database_id` dari output ke `wrangler.jsonc`, menggantikan `REPLACE_WITH_YOUR_D1_DATABASE_ID`.

Buat secret token:
```bash
npx wrangler secret put JWT_SECRET
```
Masukkan string acak panjang (minimal 32 karakter). Jangan commit secret ke Git.

Migrasi database lokal:
```bash
npm run db:local
```

Jalankan:
```bash
npm run dev
```
Buka URL lokal yang ditampilkan Wrangler (biasanya `http://localhost:8787`).

Untuk menguji antar perangkat, gunakan URL publik setelah deploy. Local dev dapat menguji beberapa tab browser.

## Deploy Cloudflare
Pastikan `database_id` sudah diisi, lalu:
```bash
npm run db:remote
npx wrangler secret put JWT_SECRET
npm run deploy
```
Buka URL `*.workers.dev` yang diberikan Wrangler. Frontend di-serve melalui Workers Static Assets, jadi tidak perlu Pages terpisah.

## Konfigurasi & catatan operasional
- `wrangler.jsonc`: binding D1, Durable Object, aset statis.
- `src/index.js`: API, autentikasi, game engine, WebSocket room.
- `public/`: UI.
- `migrations/`: skema D1.
- `JWT_SECRET` wajib diatur melalui `wrangler secret put`.
- Cloudflare Free memiliki kuota dan batas layanan yang dapat berubah. WebSocket realtime menggunakan Durable Objects; pantau pemakaian dan limit akun.
- Room tidak memiliki tombol hapus otomatis; room yang tidak aktif dapat tetap memiliki state kecil pada storage. Untuk pemakaian publik, tambahkan expiry/cleanup dan rate limiting.
- UI mengharapkan koneksi HTTPS/WSS pada production.
- Ini starter project yang perlu diuji end-to-end sebelum dipakai bersama banyak pemain.

## Keamanan & batasan MVP
- Jangan masukkan data pribadi sensitif.
- Username bersifat publik di room dan leaderboard.
- Tambahkan rate limiting, CAPTCHA/anti-bot, validasi email atau mekanisme reset password sebelum membuka registrasi publik.
- Saldo awal dan saldo permainan disimpan di D1. Hindari mengubah saldo secara manual tanpa audit.
- Penggunaan poin virtual tidak menjamin layanan bebas biaya tanpa batas; tetap ikuti kuota Cloudflare Free.

## Troubleshooting
- **`wrangler` command not found**: Pastikan npm sudah terinstal dan tambahkan node_modules/.bin ke PATH, atau gunakan `npx wrangler`.
- **D1 Migration Error**: Pastikan database D1 sudah dibuat (`npx wrangler d1 create ...`) dan `wrangler.jsonc` sudah update ID database-nya.
- **WebSocket connection failed**: Pastikan URL di frontend diarahkan ke URL backend (WSS jika HTTPS).

commit 1
commit 2
commit 3
commit 4
