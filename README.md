# Chữ Chạy

Chuyển giọng nói thành văn bản ngay trong trình duyệt, dùng [tinyasr](https://github.com/dkaraush/tinyasr) (WebAssembly, Apache-2.0).

```sh
npm install
npm run assets   # tải engine WASM + mô hình vi, en-ru-uk vào public/ (~75 MB)
npm run dev
```

- Thêm mô hình chạy cục bộ: `npm run assets -- fr-de ja` (tên trong `src/languages.ts`). Mô hình chưa có trong `public/models` sẽ được tải từ `dkaraush.github.io` khi dùng.
- Ghi âm cần `localhost` hoặc HTTPS.
- Cloudflare: build command `npm run build`, thư mục xuất `dist`. `public/_headers` bật đa luồng. Engine nằm sẵn trong git; mô hình giọng nói (`*.tzf.gz`) vượt giới hạn 25 MiB mỗi tệp nên trang đã deploy tải chúng từ `dkaraush.github.io`.
