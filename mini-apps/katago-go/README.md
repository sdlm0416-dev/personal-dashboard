# KataGo 圍棋小程式 v1.0.0（待人工驗收）

appId: `katago-go` ｜ 類別 C（進階功能工具）｜ schemaVersion: 1

本機獨立 Web App；原生 HTML/CSS/JavaScript ES Modules，Node.js HTTP 與檔案層，BesoGo MIT 開源棋盤子元件，KataGo Eigen CPU 透過 Analysis Engine NDJSON。沒有 npm 第三方套件、CDN、雲端 API 或線上棋譜服務。**初次安裝需取得上游執行檔與模型；完成後可斷網執行。**

## 1. Windows 本機安裝（目標 Node.js 26.x）

1. 安裝 Windows x64 的 Node.js 26.x（https://nodejs.org/），在 PowerShell 輸入 `node -v` 確認版本。
2. 解壓本交付 ZIP。進入含 package.json 的 katago-go 目錄。
3. 按 [runtime/README.md](runtime/README.md) 放入官方 KataGo v1.19.0 Eigen（非 AVX2）Windows x64 發行檔及兩個模型，檔名與目錄對應 `config/engine.json`。不需要獨立顯示卡。
4. 在該目錄執行：

```powershell
node scripts/verify-runtime.js
npm run test:engine
npm start
```

5. 複製終端顯示的 http://127.0.0.1:隨機埠號 至瀏覽器（或雙擊 start.cmd，再複製網址）。不必 npm install。若希望固定獨立預覽埠，可在該 PowerShell session 設定 `$env:PORT="8787"`，不是工作台的正式整合要求。以 Ctrl+C 停止服務。

如僅需要預覽棋盤／棋譜管理，缺少引擎仍可啟動，介面提示缺檔；AI 對弈與分析需要引擎。Windows x64、Node.js 26.x 尚未實際執行測試；本次實測 Linux x86_64、Node.js v24.24.0。

## 2. 功能

從工作台的「遠征營地」點擊棋盤物件，進入同一個圍棋彈窗。

- AI 對戰：9、13、19 路；中國式面積計分、貼目、執黑／白／隨機、提子／禁入點／全局同形、悔棋、虛手、認輸。雙方虛手後標記死子，確認計分或悔棋返回。棋力 20 級至 1 級、1 段至 9 段，以及最強主模型，共 30 檔。
- 讓子：AI 對戰及雙人對戰可選 2 至 9 子。黑子預放星位，第 1 手由白方下，白貼 0.5 目可調整，終局沿用現有中國式面積計分。匯出 SGF 保留 `HA`、起始棋子與先手。
- 雙人對戰：兩人在同機輪流下黑白子，可單手悔棋、虛手、由當前方認輸、計分與續局。對弈時不需要 KataGo 執行檔或模型。
- 判定勝負：AI 或雙人對局可點「判定勝負」。已確定無法做活的殘子會自動標為死子，雙方活棋之間已確定不形成地盤的中立空點不阻擋結算。官子已收完時，依中國式面積與貼目直接結算並保存結果。若仍有可能改變地盤的官子，會跳出提醒及座標。死活、雙活或地界無法確認時，可返回對局，或於雙方虛手後標記死子，再確認是否結算。
- 擺譜：先自由放黑子、放白子或移除棋子並指定先手，再切「交替記譜」。局面改變後 KataGo 自動更新編號選點、黑方勝率與目差，可暫停建議。點「儲存棋譜」後，可從棋譜庫「繼續擺譜」、覆盤或匯出 SGF。
- 建議選點：KataGo 黑方視角勝率、目差、最多 5 個已搜尋候選、PV 預覽、地盤估計；低造訪量可能只有 1–2 個候選，不補假資料。
- 覆盤：前後／首末、滑桿跳手、單局面／全局分析、進度取消、黑方勝率圖、目差損失排序、另存自由試走變化。兩次虛手後的終局局面不再交由引擎分析，畫面仍可重放與手動計分。
- 棋譜庫：自動保存、續局、日期／名稱／棋力搜尋、改名、刪除確認、SGF 匯入匯出、JSON 全量備份／還原確認。
- 引擎設定：省資源（8 visits）／平衡（32）／深入（96）、檔案檢查、實際分析測試、失敗重試。
- 棋盤可用滑鼠、方向鍵和 Enter。窄容器樣式設計已實作，尚待真實瀏覽器畫面測試。

## 3. 資源基線

不要求 GPU、OpenCL、CUDA 或 AVX2。提供 x86-64 非 AVX2 發行版；高性能 CPU 可自行更換 AVX2 版，並維持同一個 JSON 協定。主模型選用歷史小型 b10c128（約 11 MB），Human SL 約 99 MB（壓縮檔）。單分析程序、單搜尋執行緒、單 Eigen 執行緒、batch=1、縮小快取、預設 8 visits；主模型按需載入，首次使用棋力模式時重啟並載入 Human SL，閒置 120 秒停止。引擎忙碌時不並行搶資源。實際記憶體、CPU 和延遲因棋盤與機型而異，無跨硬體最低 RAM 或速度的實測保證；建議先用 9 路與省資源模式。

「最強」指本程式主模型的搜尋模式，不是最新全球最強模型；Human SL 模擬該棋力分布而非正式段級認證。本次測試確認全部檔位都能合法落子，未進行長期棋力校準。勝率、目差和地盤均為模型估值，不是確定的終局資訊。

## 4. 本機資料

獨立資料位於 `data/library.json`，首次保存才建立；不使用工作台檔案。請定期匯出 JSON 備份，該格式完整保留變化、分析及設定；SGF 為交換棋譜格式，非完整備份。日期 UTC ISO 8601、資料 revision 防並行覆寫、原子暫存替換。損壞或不支援版本不自動覆蓋。保存失敗時顯示錯誤，需先下載 JSON 備份再確認資料衝突或修復原檔。單次請求限 32 MB、500 棋譜、每棋譜 1000 手及 100 條變化；SGF 限 2 MB、100 層／10000 節點。建議一個使用者同時只開一個可寫實例。

SGF 支援單局、FF4 常見之 GM/SZ/KM/RU/GN/PB/PW/PL/HA/AB/AW/B/W/RE 與變化樹；允許未標註規則並使用中國規則，其他明示規則拒絕。保留落子與分支路徑，非支援之注釋、標記、完整棋手資訊／原始日期、途中擺子、SGF 集合及非 UTF-8 不完整相容。JSON 備份才是無損資料保存。自由變化是主線之外的合法試走，不覆寫原局；此版不對每個自由變化另外執行引擎分析。

## 5. 測試命令

- `npm test`：核心／SGF／BesoGo 元件 DOM double／檔案／HTTP（不需模型）
- `npm run test:engine`：真正本機 KataGo（需放齊執行檔及兩模型）
- `npm run test:browser`：獨立 Chromium CDP 自動測試；需本機可執行 Chromium，透過 CHROMIUM 環境變數指定可執行檔。例 Windows PowerShell：`$env:CHROMIUM="C:\Program Files\Google\Chrome\Application\chrome.exe"`。非 npm 執行依賴，僅測試。
- `npm run test:all`：單元與真實引擎測試。

實際結果與人工驗收步驟見 [TEST_REPORT.md](TEST_REPORT.md)。正式工作台整合見 [INTEGRATION.md](INTEGRATION.md)。上游來源與授權見 [THIRD_PARTY.md](THIRD_PARTY.md)。

## 6. 目錄

- public/app.js：唯一掛接入口；public/modules/core.js：純圍棋核心；board.js：BesoGo 轉接；sgf.js：SGF。
- public/styles.css：專屬根容器 CSS；public/vendor/besogo：未修改原始 JS 與經局部模組化的繪圖子集（不載入圖片）。
- src/engine.js：引擎生命週期及結果轉換；src/store.js：可替換檔案資料；src/server.js：HTTP 服務及獨立入口。
- config/analysis.cfg、engine.json：本機配置；tests、docs：測試與證據；runtime：安裝說明。

`examples/sample.sgf` 與 `examples/sample.json` 為明確標記的合成測試資料（含分支）。不會自動載入，人工驗收可用棋譜庫的匯入或還原功能測試。還原會覆寫本小程式棋譜；請在空測試資料庫或備份後使用。
