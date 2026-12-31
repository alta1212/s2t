# Chữ Chạy

Chuyển giọng nói thành văn bản ngay trong trình duyệt, dùng [tinyasr](https://github.com/dkaraush/tinyasr) (WebAssembly, Apache-2.0).

```sh
npm install
npm run assets   # tải engine WASM + mô hình vi, en-ru-uk vào public/ (~75 MB)
npm run dev
```

- Thêm mô hình chạy cục bộ: `npm run assets -- fr-de ja` (tên trong `src/languages.ts`). Mô hình chưa có trong `public/models` sẽ được tải từ `dkaraush.github.io` khi dùng.
- Ghi âm cần `localhost` hoặc HTTPS.
- Khi triển khai, máy chủ nên gửi `Cross-Origin-Opener-Policy: same-origin` và `Cross-Origin-Embedder-Policy: require-corp` để chạy đa luồng. Thiếu hai header này ứng dụng vẫn chạy, nhưng chỉ một luồng.
