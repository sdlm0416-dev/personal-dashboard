# 公會櫃檯 V2｜操作與驗收

2026-12-23 · **AI-AUTO** · L3 離線候選。共同里程碑 `1d80f77`，承接 `b52e2cc` 與當時工作樹。此文件適用於櫃檯對話，其他角色沿用各自的授權。

## 平台與工具

以下為官方公開資料查核結果。實際供應、權限、資料政策與額度依帳戶及供應商為準。只用未開通付費的帳戶驗收。API 回傳 429 時按平台及模型提示，不自動改用其他服務。

|平台與金鑰|後端白名單|使用條件|
|---|---|---|
|Google · GEMINI_API_KEY|`gemini-3.8-flash`、`gemini-3.5-flash-lite`、`gemini-3.1-flash-lite`|[模型](https://aistudio.google.com/docs/models)、[文字免費層](https://aistudio.google.com/docs/pricing)、[URL Context](https://aistudio.google.com/docs/url-context)|
|Google · 同上|`gemma-4-26b-a4b-it`、`gemma-4-31b-it`|[Gemma API](https://ai.google.dev/gemma/docs/core/gemma_on_gemini_api)，本版只用文字|
|Groq · GROQ_API_KEY|`openai/gpt-oss-120b`、`openai/gpt-oss-20b`、`qwen/qwen3.8-27b`|[免費層速率及每日限制](https://console.groq.com/docs/rate-limits)|
|OpenRouter · OPENROUTER_API_KEY|`openrouter/free`、`openai/gpt-oss-120b:free`|[自動路由](https://openrouter.ai/docs/guides/routing/routers/free-router)會由平台選擇免費模型及上游，或選[固定免費 ID](https://openrouter.ai/openai/gpt-oss-120b:free)。同平台歷史可跨模型|
|NVIDIA NIM · NVIDIA_API_KEY|`nvidia/nemotron-3.5-bolt-e4b`|[託管模型](https://build.nvidia.com/nvidia/nemotron-3.5-bolt-e4b)，[開發者免費資格限原型](https://docs.api.nvidia.com/nim/docs/product)。HUMAN-QA 實際執行逾時，依 USER 指示本輪不再修正|

以上文字模型共用一般問答、摘錄摘要、文件草稿及搜尋摘要整理。只有三個 Gemini 文字模型可閱讀單一合規的公開 HTTPS 網址。查詢 DuckDuckGo 最多一次，7 秒、750 KB、5 筆。僅取得摘要時請開啟來源核實。查詢失敗標示未查證，模型失敗仍保留既有搜尋來源。

**本機模式**　選「僅本機檔案處理」可確定不呼叫外部工具。自然語言判斷有侷限，敏感內容請固定使用此選項。一般文字會保存於本機任務，請勿貼入金鑰。自動歷史不含附件回合、外部搜尋、網址、生圖與本機轉檔。匯出前一則回答可輸入「把上面的結果整理成一份文件」，不再次查詢。切換平台後請自行選取需要的內容。

**文件限制**　Windows、Node 26、adk 子目錄的 @google/adk 2.5.0。PDF 使用 Git for Windows 的 `C:/Program Files/Git/ucrt64/bin/pdftotext.exe` 與 Windows `kaiu.ttf`，不隨專案散布。僅處理文字層及支援的字形。Office 採有限的 OOXML 讀寫，不執行巨集、外部參照或輸入的試算表公式，讀取既有公式的快取值。僅依明確合計要求建立 SUM。複雜版面、圖表、OCR 與完整還原不在範圍內。

單檔 10 MiB、解壓 32 MiB、150 頁、50,000 格、擷取 500,000 字、單次處理 15 秒上限。文件外送前核對平台、範圍、實際文字，短文件摘錄可能等於全文。PDF／簡報可要求「摘要第 2 至 3 頁」。拒絕時可在取消前先下載擷取文字。下載授權限原分頁，成果 24 小時後失效，任務及回覆另保留。此期限不代表安全抹除磁碟或刪除對話。

**生圖待選**　[Google 定價](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-image)未提供此圖片模型的免費層，保留介面及原有歷史圖片。[Cloudflare Workers AI 的 FLUX.1 schnell](https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/)可評估，[免費方案](https://developers.cloudflare.com/workers-ai/platform/pricing/)每日共用 10,000 Neurons。需另設帳戶、權杖與確認外送，尚未接入。

## 對話管理

**HUMAN-QA，2026-12-23**　對話管理及 Word 文件排版複驗通過（`c144bdc`）。

**USER**　人工驗收後新增對話管理。本機永久保存，可新增、切換、重新命名、搜尋名稱及內容、封存和解除封存。永久刪除另行確認。

**AI-AUTO**　對話名稱及封存狀態保存在櫃檯 SQLite 的 `desk_threads`，既有 `runs` 保留原資料。每個對話以原分頁識別及存取授權隔離上下文；同一瀏覽器的本機授權保存在 localStorage。首次升級請在原本使用的瀏覽器分頁重新整理，讓原對話及附件存取授權承接。若清除瀏覽器本機資料，SQLite 紀錄仍保留，但新對話清單無法自行找回原授權，可在原管理入口查閱既有執行紀錄。管理入口沿用原本同機資料邊界。

點「對話紀錄」展開清單，第一則要求自動成為名稱，可手動改名。每次載入最多 50 筆，按「載入較早訊息」繼續。封存後只能查閱，解除封存即可繼續提問。封存不移除附件或任務紀錄，文件下載期限維持 24 小時。資料仍不包含於一般工作台 JSON 備份。

## 一次重啟與人工驗收

1. 在現有根目錄 `.env` 補齊需要的空白鍵，勿覆蓋原值。設定名稱見 [.env.example](../.env.example)。系統環境變數優先。儲存工作後自行關閉原工作台服務視窗一次，再執行 `start.cmd`。只開第二份啟動程式可能重用舊服務。
2. 開啟 [4317 櫃檯](http://127.0.0.1:4317/?view=reception)。核對平台分組及未設定平台隱藏。選「僅本機檔案處理」，拖入 UTF-8 CSV，首列「品項,金額」，次兩列「紙張,120」「墨水,80」。輸入「把 CSV 轉成 Excel 並合計金額」，下載核對合計 200。另檢查 Enter、Shift + Enter、中文選字與窄視窗。
3. 取得真實 API 驗收授權後才進行下表。僅用合成資料。失敗時核對原要求仍在，切換模型不自動送出。若要驗證停止請在已授權的回覆期間操作，已傳出的資料無法收回。
4. 開啟[管理入口](http://127.0.0.1:4317/?view=reception&action=history)，核對舊紀錄、取消狀態與草稿審查。回到原分頁檢查模型記憶。分別記錄日期、版本、平台與模型、結果、合成證據及異常。只複測失敗或受影響項目。

|編號|同一分頁驗收|預期與現況|
|---|---|---|
|B01|你好，請用一句話介紹自己。|Groq GPT-OSS 120B、OpenRouter 免費路由、Gemini 3.1 Flash-Lite 回覆通過。原 NVIDIA Llama 3.3 70B 失敗，官方端點已棄用。|
|B02|附合成 XLSX，分析支出並產出 Word|擷取、確認、占比 60%／40%、Word 下載及開啟通過。Markdown 格式待修正後複驗。|
|B03|請搜尋 Gemini 有哪些開放權重模型，附上來源。|搜尋及來源匯出由使用者回報通過；搜尋降級離線測試通過。指定網址 example.org 摘要及連結通過。|
|B04|畫一隻簡約風格的貓咪圖示。|無免費服務提示通過，實際圖片待接入。|
