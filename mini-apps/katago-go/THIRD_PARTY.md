# 第三方來源及授權

- BesoGo 原始碼：https://github.com/yewang/besogo ，固定 commit 4f03a3a04bc632c49ca9b494cbcad5c7cfb3f6b2。MIT License；完整上游 LICENSE 與 README 保留於 public/vendor/besogo/。繪圖相關 JS 原檔同目錄 js/，另在 besogo-module.js 將必要 5 個元件合併為局部 `const besogo` 與 ES Module export，沒有建立 window 全域；未重新散布上游棋子圖檔或其他混合授權美術。程式使用平面 SVG 棋盤與自訂樣式。
- KataGo v1.19.0 官方 release：https://github.com/lightvector/KataGo/releases/tag/v1.19.0 。引擎原始碼及 MIT 與附帶授權來源：https://github.com/lightvector/KataGo/blob/v1.19.0/LICENSE 。此交付不重新散布 executable、DLL 或 AppImage；安裝者從上游完整發行取得。
- Analysis Engine 協定：https://github.com/lightvector/KataGo/blob/v1.19.0/docs/Analysis_Engine.md ；Human SL：https://github.com/lightvector/KataGo/releases/tag/v1.15.0 。
- KataGo 官方網路授權：https://katagotraining.org/network_license/ 。g170 舊主模型為 CC0；Human SL 官方權重為 KataGo Neural Network License（MIT 式許可、作者 David J Wu）。完整權重不重新散布，以免將外部授權檔及二進位封裝混入本產品。
- 主模型測試取自公開 Pachi 鏡像 https://github.com/pasky/pachi/releases/tag/katago_models ，SHA-256 詳 runtime/README.md。未引入 Pachi 程式或其 UI。
- Chrome CDP 腳本僅測試用途，未引入第三方 npm 套件或瀏覽器發行檔。實際執行環境缺少可執行 Chromium，本次真實瀏覽器測試未完成。

所有第三方原始碼及權重仍受原授權規範。新寫之小程式原始碼交付使用者以供工作台整合及修改。
