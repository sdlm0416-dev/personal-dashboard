# 架構

## 3D 地圖（開發中）

**AI-AUTO**　src/territory-frame.js 只在請求專屬地圖時組合本機 HTML、橋接與樣式，限制兩份指令碼雜湊及沙箱權限。public/guild-territory.js 管理輸入圖像、路由同步和彈窗暫停，public/territory/bridge.js 負責三維場景物件及投影。沿用原始 URL、工作視窗及 Node 資料入口。

## 跨角色平行執行與成果交接（rc.35）

**AI-AUTO**　沿用 runs.id 作 task_id。每次在同一 Node 服務以 SQLite UPDATE RETURNING 原子挑選最早可執行項，略過忙碌角色與滿載平台。active Map 保存各分支的角色、平台和 AbortController，取消後等工作真正結束才釋放。共用 SSE 送狀態通知及任務識別碼，角色分流，可用 run 聚焦；私人文字與部分回覆經帶授權的對話歷史回讀。

完成回合由既有 runs、desk_files、desk_images 投影 Artifact，免新建副本或資料遷移。src/desk-artifacts.js 依來源及擁有權查核，核准票綁定本次任務、模型、角色設定與成果摘要，限五分鐘一次。排隊只在記憶體保存來源授權，取件時重驗，持久化只存引用關係與摘要值。引用回合不帶入一般歷史或後續自動改寫、匯出。

## 共用 Skill 庫（rc.34）

**AI-AUTO**　src/agent-registry.js 將 guild-catalog 與 chat-agents 既有專長合併為同一內建目錄。各角色的原短代號經 chat:角色:代號 避免同名碰撞。src/chat-skills.js 以 SQLite desk_skill_sets 保存 roleId、version、selection，無需改寫舊對話表。與工作台 JSON 備份分開保存。更新用於裝備設定的版本及整份有效目錄摘要檢查衝突。駕駛艙顯示角色裝備關係。既有模擬任務環境和權限仍分離。

GET reception-adk 的 desk.skillLibrary 提供當前角色配置及有效項目。POST desk.skills 只接受角色路由與本機目錄的代號，拒絕重複、失效與過量。desk.chat 以伺服器設定組合角色、語氣與選定指引並保存快照。自訂提示只接受已啟用且 approved 的版本。草稿預覽不入列、不呼叫搜尋或模型；同意票是程序內隨機 UUID，限五分鐘、最多 64 筆，核對角色、同輪要求、對話、授權、模型、附件、指引及版本。附件另行逐段確認，最終任務入列後消耗票券。目錄異動令預覽失效，執行前及模型要求前再次檢查狀態與版本，沿用單一 active 鎖與既有防重送。


## 角色共用對話（rc.33）

**AI-AUTO**　public/chat-agents.js 定義身分、場景人物、角色職責與 Skill。沿用 reception 頁面，以 action=chat 和 tab 指定角色。共用 setupDesk 表單，只掛載當前角色；模型、選擇、授權與草稿按角色隔離。通用程式不向教會服務讀取任何對話或資料。每次要求由伺服器產生角色快照，沿用模型允許清單、工具判斷、額度與取消流程。

角色、對話、存取授權及供應商共同限定歷史資料。沿用 SQLite desk_threads 記錄與原櫃檯憑證，其他角色的 client 摘要加入角色命名空間。新增角色的 desk 訊息從共用任務查詢與 SSE 中排除，前端收到佇列通知後從授權 history 讀取最新回覆。附件、成果下載、圖片及取消依角色核驗。沒有新增資料表欄位、私密知識管道或跨角色自動轉交。


## 遠征結算及營地休整（rc.32）

`src/expedition.js` 的原序列化 finish 交易保存可選 `mode`、`goalId`、`earnedXp`；`src/gamification.js` 將遠征紀錄獎勵加入角色總 XP，日任務獎勵維持原契約。舊資料缺少欄位可讀取，按舊休息名稱識別模式，舊完成紀錄無追溯 XP。新備份含上述欄位時，回退舊版需使用相應舊版備份。計時中的目標 ID 與名稱於備份驗證和刪除時核對。

`public/expedition.js` 休息時停止向原戰鬥繪圖提供取樣，使用獨立營地覆蓋層與相同倒數。`public/expedition/rest-assets.json` 的 `rest.scene`、`rest.character` 預設 null，分別可指定 `/expedition/rest-scene.webp`、`/expedition/rest-character.png`（放置在 `public/expedition/`）。配置缺少或素材載入失敗時保留內建營地底色與月亮，不變更現有精靈和戰場比例。

## 工作台歷史、值勤簿與待處理（rc.31）

**AI-AUTO**　`src/tasks.js` 使用同一 V1 儲存交易處理歷史與今日任務、週期生成及改期；固定任務以既有 `recurringId`／`settings.generated` 保留範本和日期關聯，延續來源沿用既有索引。`src/validation.js` 驗證可選 `schedule`。新增 `GET /api/pending/tasks`，回傳當日狀態及未完成項目所需欄位。`src/guild.js` 對符合條件的本機普通模擬委託新增 `retryOf` 唯一來源，保留原紀錄、拒絕外部模型轉送。

`public/task-actions.js` 提供列級鎖定及樂觀介面回復；`public/app.js` 管理路由、寫入版本、歷史列表及範本編輯；`public/planner.js` 共用活動與任務列表及詳情；`public/pending.js` 統一未完成任務及 Agent 排程入口。背景場景透出方式沿用 rc.30。V1 舊資料可直接讀取，新週期或重試欄位的備份回退到舊程式前需採用舊版相應備份。

## 行事曆行程表（rc.30）

**AI-AUTO**　`public/planner.js` 月曆固定 42 格及視窗容器自適應，右側直接使用選取日資料。活動沿用 event create/edit/delete，任務使用既有 plan create/edit/delete 與新增的 `task.plan.check`、`task.plan.progress`。伺服器仍核對實際工作台日與任務所屬日期，完成保存實際時間並清除該日已完成任務的優先索引。刪除延續來源保留副本，固定來源轉接既有生成索引避免重複生成。

資料格式維持 V1，新增完成後仍保有延續紀錄的合法狀態。舊版資料可由本版讀取，含已完成延續來源的資料可能無法由 rc.29 及更早版本讀回，回退需使用相應版本備份。

## 櫃檯對話管理（2026-12-23）

**AI-AUTO**　`src/reception-threads.js` 在原 SQLite 增加對話登錄表，透過瀏覽器授權與原 thread/access 核對清單、搜尋、歷史與封存。原 runs、附件表及工作台 JSON 契約維持相容。同機任務管理快照仍可查看近期紀錄，對話管理的授權不等同系統登入。

## 櫃檯 V2（2026-12-23）

**AI-AUTO**　4317 與 4319 共用 modelKeys、chatModels，分開資料。desk.chat 先做本機意圖與權限判斷。requestId 對應同一要求，SSE 只訂閱快照。文字由 ADK 單次呼叫，Google 以 generateContentStream、其他平台以 OpenAI 相容串流介接。圖片服務獨立注入，預設關閉。舊 desk.preview／confirm 與合成任務保留各自確認規則。

單檔透過 /attachments 傳入本機 Worker，記憶體保留解析內容，閒置 30 分鐘失效。摘錄授權綁定分頁、附件、模型、要求及摘錄，5 分鐘內使用一次。Worker 使用獨立暫存目錄、空環境及時間上限，七種輸出重讀後由 desk_files 管理。/artifacts/{id} 驗證分頁、存取值、角色、完成狀態與期限。詳見 [V2 邊界](RECEPTION_V2.md)。

## 公會櫃檯單一對話（2026-12-23）

**AI-AUTO**　前端只送出 `desk.chat`、模型 ID、分頁對話 ID 和要求。伺服器以 `src/reception-chat.js` 檢查模型清單、判斷本輪工具和外送範圍，沿用櫃檯單一佇列、SSE 與審查流程。生圖額外確認前不建單。使用既有 SQLite 的 source 記錄模型、工具與分頁識別碼，舊紀錄不參與新對話。最近四輪只取同一分頁及供應商的已完成非圖片文字，網頁閱讀和圖片不帶對話歷史。

`adk/reception-web.mjs` 僅向固定的 DuckDuckGo HTML 端點送出本次短查詢，限制 7 秒、750 KB、5 筆結果。只使用回傳摘要及公開 HTTPS 連結，不跟隨重新導向，不抓取查詢結果頁、不執行 HTML。搜尋不可用時標明未查證，模型失敗時若已取得搜尋結果則保留原始摘要。使用者指定網頁只由 Gemini URL Context 讀取。新對話不使用 Gemini 內建 Google 搜尋。

`adk/reception-runner.mjs` 共用 ADK 工作流程，Gemini 和 Gemma 走 Google，`adk/reception-open.mjs` 提供 Groq、OpenRouter 串流介面。只傳給選定供應商，不以額外模型呼叫分類，不自動改用其他模型。金鑰只在 Node.js 端讀取。

## 櫃檯 Agent（2026-12-23）

**AI-AUTO**　`src/agent-dashboard.js` 在主服務成功取得連接埠後載入櫃檯佇列，避免重複啟動中斷現有工作。主服務 4317 沿用 `src/adk-task-service.js` 的單任務執行、暫停、取消、逾時、用量、恢復與審查。4319 保留獨立候選資料。主服務不開放其他內建角色的 ADK 或館藏自動讀取。

櫃檯透過 `POST /api/guild/reception-adk` 的 `desk.preview` 取得單次預覽識別碼，五分鐘內以 `desk.confirm` 確認，伺服器核對同源、停收、角色、設定版本與授權。只有預覽內容可進入佇列，生圖另核對 `confirmImage`。任務與來源存入 ADK SQLite，圖片分表，僅完成的工作可由同源 `/api/guild/reception-adk/image?run=…` 取圖。瀏覽器以文字節點呈現回覆並提供 Markdown 下載，不執行模型提供的 HTML。已送往供應商的內容無法藉由本機取消收回。

ADK 以單一 LlmAgent、一次模型呼叫及授權的內建工具執行，SDK 不自動重試。搜尋查驗 groundingChunks，網頁核對 urlContextMetadata。SSE 沿用 `/api/guild/reception-adk/events`。逾時、未取得來源、工具越權、截斷或憑證錯誤均不採用該份成果。

## 公會管理操作（2026-12-23）

倉庫資源的自訂類型以選填 `resourceTypes` 陣列保存，每筆有 UUID 與名稱，資源的 `type` 可指向該 UUID。讀取清單與全域搜尋保留原契約，另由 `GET /api/warehouse/resources/types` 提供自訂類型。舊資料可直接讀取。含自訂類型的新備份須用支援此欄位的版本還原。刪除資源檢查更新時間，使用中的類型不可移除。

專案刪除在同一筆交易內解除待辦、對話及委託歸屬。固定任務刪除會清除該範本及生成索引，保留實例、延續關係及 XP。遠征刪除最新完成紀錄時同步退出完成畫面。行事曆及備忘錄沿用原有活動、計畫任務與歷史唯讀規則。

工作台的 `GET /api/church/status` 只檢查固定本機茶館公開登入頁的服務標頭並傳回可用狀態。啟動、密語、對話及資料仍由獨立服務處理。

## 公會物件與彈窗（2026-12-23）

`guild-art.js` 的 `objectGroups` 按功能識別碼選擇物件。共用工作窗在切換功能時更新，角色對話及個別編輯窗在原生 `beforetoggle` 開啟時更新。館藏沿用自己的讀書與翻頁介面。歷史紀錄共用同一張書本素材。七位角色共用對話物件，各自沿用場景立繪與動作選單。塔羅與圍棋只改工作台外緣。

素材由 `guild-art-index.js` 註冊。先確認樣式表可用，圖片解碼後才切換至 `data-object`。延遲回應須符合目前的物件，失敗時保留原樣式並允許下次重試。`guild-objects.css` 依不同物件指定九宮格切片與內容邊距，避免角飾、封蠟與文字重疊。次級窗保留原表單及事件，標題後的操作內容在 `.object-scroll` 中捲動。

## 功能彈窗外框（原有樣式與載入備援）

五組素材的透明輪廓就是可見外框。原生 `dialog` 保留焦點、模態與 Esc 行為，僅在有 `data-dialog-art` 時清除矩形底色、邊框、陰影與標題底板。`guild-art.css` 以獨立圖層繪製外緣，讓操作內容在紙面內捲動。標題與右上角的返回按鈕留在框上。行事曆以月份標題和圖上箭頭導覽，保留七欄日期格。

`public/guild-art-index.js` 登錄五張原始背景。Node.js 既有的素材清單會在啟動時建立路徑。新增素材後須重新啟動工作台服務。`public/guild-art.js` 的 `dialogBackground` 依畫面與來源房間選圖，`applyGuildTheme` 在切換時更新或清除 `data-dialog-art` 與 `--art-dialog`。共用彈窗和小程式各自保留原有功能與資料。

| 素材資料夾 | 套用位置 |
| --- | --- |
| 佈告欄 | 公會大廳開啟的懸賞告示欄 |
| 告示板 | 倉庫、備忘錄、待處理事項、會長室開啟的懸賞告示欄、教會心靈茶館入口 |
| 書 | 固定任務、排程、會長室的歷史紀錄，亦為館藏書冊的備用素材 |
| 圖書館專用書冊 | 館藏目錄與閱覽，使用 `dialog/library-book.png` |
| 羊皮紙 | 今日任務、圖書館的歷史紀錄、礦山、鐵匠鋪、遠征 |
| 行事曆 | 行事曆，保留可操作的七欄日期格與月份按鈕 |

館藏沿用共用彈窗的路由、字型與關閉流程。進入館藏時載入 1536 × 1024 的書冊，左頁目錄、右頁標題與正文分別捲動，頁尾操作保留在外。窄版僅顯示同一張書冊的半頁。若執行中的服務尚未登記新素材，顯示重啟提示並暫用原書圖。條目詳情與編輯仍由既有的 `library-dialog` 處理。

## 塔羅牌桌

教會的心靈導師對話以 `/?view=tarot&from=church` 開啟工作台共用彈窗，首次進入才載入同源 iframe。牌桌程式與樣式集中於 `mini-apps/tarot/public/tarot_free_table.html`，可離線執行。工作台只放行這個 iframe 路徑，牌桌的內容安全政策以雜湊放行內嵌腳本。修改牌桌腳本時須同步更新 `src/server.js` 中的雜湊。

背景與卡背沿用 `tarot_custom_bgs_v1`、`tarot_custom_backs_v1`、`tarot_active_bg_v1` 與 `tarot_active_back_v1`。這組瀏覽器資料依網址來源保存。牌局和解牌紀錄保存在目前開啟的牌桌記憶體，重新載入頁面會開始新牌局。

## KataGo 圍棋

遠征營地棋盤透過工作台共用彈窗掛載 `mini-apps/katago-go/public/app.js`。同源 API 沿用獨立棋譜檔、版本檢核與本機 Eigen 引擎。棋譜維持 schemaVersion 1，選填 `mode` 指示雙人對戰或擺譜，舊棋譜預設沿用 AI 對戰。選填 `handicap` 與既有起始棋子、先手欄位共同表示讓子。SGF 保存棋局與讓子資料，棋局模式隨 JSON 保存。擺譜建議以約 300 毫秒的輸入延遲安排省資源分析，換局面、暫停或離開時取消過時請求。

終局判定在 `public/modules/core.js` 共用面積計分的空區與邊界遍歷，並以 Benson 式的迭代檢查辨認有兩個要害空區的無條件活棋。單色活棋圍住且每個點均接觸活棋的封閉空間內，異色殘子無法形成眼位，結算時標為死子。雙色活棋共同包圍且每個空點均直接接觸兩方活棋的區域視為中立，地界仍可能變動的落點保留提醒。未確定死活、雙活或地界的局面保留人工確認。結果與死子沿用棋譜既有欄位。終局判定可離線執行，無須載入 KataGo。 [Life in the Game of Go](https://www.sciencedirect.com/science/article/pii/0020025576900591)

## 公會沉浸式介面 V1.2

場景控制項的原始矩形與絕對位置標籤共用同一原生連結或按鈕，標籤即使越出矩形也保有指標事件。靜態景物、V3.1 Sprite、可遮擋家具的裁罩層與輸入熱區共用原畫座標。新版底圖與歷史 JPG 分開存放。工作台摘要是 HUD 內的按需展開區，月曆以固定六週框架渲染動態內容，懸賞仍沿用原業務服務和捲動紙張區。[V1.2 驗收交接](GUILD_IMMERSIVE_V1_2.md)

## 公會沉浸式介面 V1.1

八個場景使用寬高比投影面。原畫、人物、透明熱區採同一對百分比座標，周邊延展是無互動的場景氛圍層。Scene 路由始終可見。View URL 在原場景上開啟共用原生 `dialog`，保留既有功能模組與子編輯器；同一模組沒有第二份表單或保存邏輯。彈窗關閉以場景歷史索引、焦點捕捉與草稿核對返回。內容透過共用樣式採用不同載體，用圖的比例與文字安全區由素材索引管理。

## 公會美術整合 V1.0

瀏覽器保留場景、功能路由與既有表單。 `public/guild-scenes.js` 管理互動座標、腳底錨點及對話入口，`public/guild-art.js` 根據房間、主題與元件選擇 Manifest 素材。畫面樣式以 CSS 變數取得圖片、原比例和文字安全區，以獨立的 DOM 顯示即時資料。場景照片與人物圖片分層。原本嵌入 NPC 的四張圖維持原構圖，待補無人物底圖。靜態服務只開放 Manifest 列出的檔案，更新新版素材時同步修改素材版本路徑與索引。詳細對應見 [美術整合交接](GUILD_ART_HANDOFF.md)。

## 櫃檯 ADK 候選

公會儀器沿用 AI 儀表板路由和七格快捷設定。駕駛艙透過本機 ADK 端點讀取四角色狀態與數量，四角色設定在同一份 ADK SQLite 依角色 ID 存放。升級時在交易中複製既有櫃檯設定與逐筆快照，保留舊成果和審查紀錄。設定更新以版本檢核阻擋舊表單覆寫。安排任務時保存完整設定，排程重試與櫃檯追問沿用原快照。Gemini 的確認摘要綁定角色的固定合成資料、已確認設定和實際模型參數。Skills 以各角色的指引進入系統提示詞，工具權限維持原任務範圍。

自訂 Agent 及共用 Skills 存於同一份 ADK SQLite。自訂角色依所選內建模板從駕駛艙手動啟動離線任務，快照保留角色與使用的自訂 Skill 文字。停用會拒收與停止尚未開始的任務，封存須先處理未完成及待審查項目。封存後的紀錄可分頁查閱。停用或移除 Skill 後，新任務不再載入，引用已失效 Skill 的追問與重試須重新安排。自訂 Skill 不會加入 Gemini 請求。

獨立啟動入口占用本機 4319，使用隔離工作台目錄。正式服務不載入 ADK。驗證版使用官方 Google ADK TypeScript 的 Runner，預設離線替身，亦可逐筆選真實 Gemini。兩種模式使用同一份內建會議。雲端模式安排前須確認，執行前再次比對送出內容的雜湊。ADK Gemini 只連 Google 官方端點並拒絕重新導向。金鑰由本機程序取得。任務服務在 Node.js 內逐筆背景執行，SQLite 儲存排程、狀態、模式和回覆，舊紀錄預設離線。瀏覽器以 HTTP 安排或啟動，以 SSE 接收持久化快照。頁面重新連線時可直接回讀，關頁不會取消執行。若服務本身停止，執行中紀錄下次啟動時標示中斷。

每筆新摘要依安排當時已儲存的會議偏好排序，並以唯讀檢索取得固定的合成規範。畫面從本機檢索結果顯示引用來源。每份已完成摘要可接續一則內建追問，Runner 從 SQLite 上則摘要重建 ADK 對話。追問不接受自由輸入或私人文件，沿用原對話所選模式與排序。Gemini 追問須另行確認，舊版確認內容不符時須重新安排新對話。SDK 以外另有限制摘要與串流結果最多 8,000 字元。

## 櫃檯離線會議整理

瀏覽器只保留目前已整理的合成會議，追問與開啟新對話皆在頁面內完成。服務端按固定案例編號檢索內建合成來源。工作台僅在使用者儲存偏好時寫入 `guild.meetingPendingLast`，該欄位缺少時使用已確認的預設排序。含此欄位的備份須使用支援會議偏好的版本。

## 櫃檯 Agent 管理首批

Node.js 維持業務寫入入口。櫃檯角色沿用既有 `role.save` 操作，可選填 `acceptingCommissions`。一般 V1 資料的櫃檯設定缺少此欄位時視為接收新委託，停收時保存 `false`。停收檢查和加入佇列位於同一筆儲存交易。新櫃檯委託另保存送出當時的 `roleSettings` 快照，包含已儲存的指引與 Skills，供歷史查閱。

候選版可讀取缺少這兩個欄位的舊資料。含這些欄位的主檔與備份應使用支援本批櫃檯管理的版本，回退至 rc.27 時以更新前的備份另行驗證。既有模擬結果契約及教會私密備份各自沿用原有流程。

櫃檯模擬委託透過 `commission.preview` 取得伺服器預覽。預覽只讀取已儲存的角色設定與專案資料，暫存在記憶體，最長保留五分鐘。收到 `commission.confirm` 時，在儲存交易內重新核對接收狀態、角色設定與專案名稱，並使用預覽識別碼作為委託 ID。同一個已確認識別碼可安全重送。未確認預覽在服務重啟或還原時失效。

`commission.cancel` 只接受櫃檯的排隊或執行中委託，重送已取消的識別碼可安全回應。取消先在 Node.js 儲存交易內確認並寫入狀態，再由 AbortController 通知正在執行的替身停止。櫃檯替身取得執行位置後有 60 秒，排隊時間不列入。競態由儲存交易決定，已寫入的終態不會再被變更。執行結果寫入前核對委託 ID、還原世代和執行狀態。替身停止後才開始下一筆。

V1 備份沿用既有格式，新增櫃檯終態 `cancelled`、`timed-out` 及對應事件。此候選版可讀取舊備份。含新終態的主檔與備份需使用支援這些終態的版本，回退程式時請使用更新前的備份驗證。

重啟時沿用 `failed` 終態與 `interrupted` 事件記錄中斷，歷史標題顯示「模擬中斷」。排隊資料維持順序、識別碼及原始設定。啟動與備份還原時若有待處理佇列，服務等待使用者按「繼續模擬佇列」，期間新委託依序排在後方。繼續時只領取 `queued`，已中斷紀錄保留且沒有成果。

櫃檯執行歷史顯示既有事件及時間。替身例外及成果格式不符各使用固定訊息，避免把例外內容寫入歷史。成功的模擬摘要可唯讀預覽。所有沒有 `reviewedAt` 的櫃檯成功紀錄視為待人工確認，含舊版委託。`commission.review` 在 Node.js 儲存交易內核對角色、執行狀態和預覽成果文字，僅保存確認時間，重送沿用原時間。確認沒有正式資料目的地。含 `reviewedAt` 的備份需使用支援本批審查的版本。

網頁預設離線。Gemini 預覽只接受內建合成文書 ID，由服務端選定模型及固定指引，沿用既有預覽識別碼及同一條佇列。確認時保存模型與實際請求的雜湊。服務端執行前核對雜湊，內容有變時要求重新預覽和確認。金鑰由程序環境取得，送出的請求只包含內建文書及固定指引。成功後將摘要、分類、來源對應的待辦及回報模型版本存在同一筆委託。審查比對預覽摘要及結構化成果，只記錄確認時間。含 Gemini 紀錄的 V1 備份需使用支援本批的版本。匯入備份中的雲端排隊項目取消並保留歷史，須重新預覽和確認。一般服務重啟沿用既有手動續跑。

## 公會場景

`public/guild-scenes.js` 配置場所、圖像、人物、出口與功能目的地。靜態圖像和可操作的 HTML 控制項分層。場景使用 `?scene=`，完整頁保留 `?view=` 及原有 `pending-item` 參數，另外保存場景回程和礦山、鐵匠鋪、倉庫的分頁選擇。瀏覽器歷史由共用導覽處理。人物外觀透過角色 ID 指到原角色介面和模擬佇列。

`GET /api/scene-summary` 透過已驗證的唯讀資料快照提供任務、七日摘要、AI 專案進度及通知計數。場景導覽和人物預覽只呼叫這個資料端點。進入原完整頁面後，固定任務生成、提醒到期紀錄、遠征計時及角色模擬依各頁既有行為運作。共用和私密服務維持不同的本機來源及備份格式。

## AI 待辦工具交接

`public/ai-dashboard.js` 在 ChatGPT 和 Claude 待辦卡片讀取 `public/ai-catalog.js` 的官網網址，沿用既有另開分頁連結。複製操作使用瀏覽器剪貼簿，失敗時在該卡片顯示唯讀名稱欄位。來源對話沿用 `task.save` 的 `link` 欄位、網址驗證及備份格式。

## 排程提醒

`src/schedules.js` 用 `Asia/Taipei` 將日期與時間換算為 UTC 時間戳記，與名稱、識別碼及啟用狀態一起儲存於一般資料的選填 `schedules` 欄位。舊資料缺少此欄位時視為空清單。變更沿用序列化儲存交易，還原沿用欄位驗證和原檔保護。讀取時依同一伺服器時鐘計算是否到期。

`public/schedules.js` 提供表單、提醒清單和到期歷史。`public/pending.js` 只列出啟用且到期的提醒，連結以識別碼定位原項目。兩頁共用檢查流程，可見時約每兩秒讀取，由 `GET /api/schedules/check` 取得伺服器檢查時間、清單和歷史。偵測到尚未記錄的排定時間時，另以 `POST /api/schedules/check` 提交該次觀察的名稱、識別碼及兩種時間。

寫入交易重新核對提醒仍啟用、原定時間相符且時間已到。選填的 `scheduleHistory` 依提醒識別碼與原定時間去重。備份驗證紀錄所屬提醒、時間及唯一性，現行提醒改名、改期或停用時原歷史仍保留。讀寫故障各有重試入口。儲存失敗時保留已讀取的提醒與目前分頁觀察到的時間，並等待重新檢查。若寫入成功但回應中斷，重新讀取即可確認已保存。

## 全域搜尋

`public/global-search.js` 平行呼叫 `GET /api/library`、`GET /api/warehouse/resources`、`GET /api/mine/research`，重用三個場所的標題或名稱篩選。每區各自呈現結果和錯誤，新的查詢取消舊查詢。選擇結果時才讀取原項目詳情，關閉後焦點回到原結果。搜尋直接開啟時不須讀取今日任務。

## 待處理事項

`public/pending.js` 分別讀取一般工作台 `GET /api/today` 和 `GET /api/guild`，由今日任務的 `completed` 以及公會的 `paused`、委託的 `queued` 狀態產生清單。沿用 `GET /api/day` 偵測跨日。來源連結聚焦大廳任務控制項，或展開對應的公會委託紀錄，所有操作沿用原頁。資料保留在來源，備份維持既有格式。

## 教會私密服務候選

`src/church-server.js` 提供獨立 `127.0.0.1:4318` 服務。私密操作採 POST JSON，伺服器核對 `Host`、`Origin`、瀏覽器傳入的請求來源與私密工作階段。工作階段只授予此服務的單一擁有者，登入後的權杖由分頁保存在記憶體，在請求標頭傳遞。15 分鐘閒置或 8 小時到期，登出、重啟及成功還原也會撤銷相應工作階段。匯出和還原均重新核對目前密語。

`src/church-data.js` 管理獨立的加密 JSON。正式路徑設計在 `%LOCALAPPDATA%\PersonalDashboardChurch`，本次驗收只用獨立暫存目錄。密語經 scrypt 衍生驗證與加密用金鑰，快照以 AES-256-GCM 驗證加密。匯出、主檔與還原前副本都用可辨識的私密信封，與一般工作台備份互不相容。匯入預檢綁定工作階段、正規化資料摘要及儲存版本，確認前不寫入。撤回索引保留識別碼及語意鍵，重新匯入或透過 API 還原歷史快照仍排除已撤回種子。

服務分離可隔開一般工作台及其他瀏覽器來源。同一已解鎖 Windows 帳戶中具有相同檔案權限的程式仍可存取加密檔、干預服務或瀏覽器，具足夠權限時也可能擷取密語與已解密資料。加密不提供同帳戶程序隔離。舊備份取回當時狀態的能力由持有備份及其密語者控制，應依資料保留政策管理。私密服務未接入共用佇列、Codex 同步或模型。

`src/church-conversations.js` 管理登入期間的對話及已保存的加密對話。新對話預設未保存，成功的使用者訊息與回覆以一輪提交，失敗保留分頁草稿，使用同一輪識別碼重試不會重複寫入。保存開關切換的是該對話完整原文。既有備份缺少 `conversations` 時視同空清單。較早候選讀寫器會拒絕新對話欄位，回退程式應搭配保留的較早備份。從已下載快照還原可能帶回先前已保存、之後才刪除的對話。

`src/church-dialogue.js` 是去識別的合成角色替身，以繁中文句回應近況、情緒與選擇，以近期對話及最多兩筆符合文字線索的已批准記憶作為資料。它不載入原角色或模型設定。記憶文字不會成為指令，回覆會標明使用狀態。記憶選取出錯或回覆完成前資格變更，改以當前對話回覆。手動候選與修訂都回到待審閱。記憶專用匯出採獨立認證加密格式，不含對話，完整還原只接受教會完整備份。

## 茶館來源盤點

`08-02` 已確認規劃名稱為「知遠・心靈茶館」。工作台的 `docs/planning/guild-workbench-v1/PROJECT_OVERVIEW.md` 與 `DEVELOPMENT_BACKLOG.md`、相鄰 `guild_business_setup/guild_business` 的對應文件都只提供規劃與任務名稱。唯讀查閱「個人工作台｜公會總體開發規劃與需求整合」及「確認開發進度」的相關交接，後者指出來源位於另一個個人工作區。

查找範圍包括目前可見的 Codex 與 ChatGPT 專案、活動和封存對話標題及摘要、工作台 Git 提交訊息，以及 `Desktop/AI學習/Projects`、`Documents/ChatGPT` 內可辨識的專案名稱及路徑。未找到可讀取的原始專案入口。原版版本、功能與入口、資料類別與格式、Agent 設定和外部依賴仍待查核。

最小缺件為該工作區中可供唯讀查核的原始專案連結或資料夾位置。若原工作區不可分享，可提供去識別的版本、功能入口、資料結構及依賴清單。盤點未讀取私密對話或憑證。

## 工作台模組

| 位置 | 責任 |
| --- | --- |
| `public/` | 原生 HTML、CSS、ES Modules，透過同源 API 更新畫面 |
| `public/index.html`、`public/app.js` | 場所導覽及教會靜態頁面，支援 `?view=church` |
| `src/server.js` | 迴路位址 HTTP、靜態白名單、Host/Origin 檢查、請求大小與 UTF-8 JSON |
| `src/tasks.js` | 當日檢視、建立與調整任務、固定生成、延續、日期與優先規則 |
| `src/planner.js`、`public/planner.js` | 活動寫入、月份與單筆查詢，及月曆、備忘錄和詳情畫面 |
| `src/warehouse.js`、`public/warehouse.js` | 倉庫驗證、分類及評價寫入，及半星輸入、清單排序和篩選 |
| `src/resources.js`、`public/resources.js` | 倉庫資源驗證、新增及更新，以及清單、交集查詢與純文字詳情 |
| `src/research.js`、`public/research.js`、`public/research-fields.js` | 礦山研究驗證、版本比對與交易式寫入，以及清單、組合篩選、純文字詳情和 Game DNA、實驗室構想預覽。前後端共用文字長度及網址規則。收錄表單可向研究清單讀取來源說明及網址以提供重複提示。 |
| `src/production.js`、`public/production.js`、`public/game-dna-picker.js` | 製作項目驗證、交接查重、Game DNA 候選資格與版本檢查，以及清單、表單、研究選擇及來源導覽 |
| `public/production-record.js` | 機制設計規格與原型、程式成果的表單、詳情、錯誤與返回焦點 |
| `public/production-verification.js` | 測試及人工驗收紀錄的清單、說明展開、手動新增與保留草稿重新載入 |
| `public/production-versions.js` | 作品版本清單、成果預覽與歷史快照、驗證紀錄關聯及保留草稿重新載入 |
| `public/version-transfer.js` | 依歷史成果提供倉庫轉存選項及表單預填 |
| `public/production-commissions.js` | 製作項目的鐵匠委託預覽、狀態、輸入快照與手動帶入規格 |
| `src/expedition.js`、`public/expedition.js`、`public/expedition.css` | 遠征資料驗證、計時與狀態更新，以及倒數、路線及紀錄畫面 |
| `src/library.js`、`public/library.js` | 館藏資料驗證、交易式新增與更新、修訂紀錄，以及圖書館清單、篩選和彈窗 |
| `src/ai-dashboard.js`、`public/ai-dashboard.js` | AI 專案、待辦、來源關聯及工具快捷欄 |
| `src/codex-rpc.js`、`src/codex-sync.js` | Windows Codex 唯讀查詢、顯示欄位、查詢間隔及快取 |
| `src/gamification.js`、`src/review.js` | 完成狀態與 XP、排序，以及從原始紀錄計算統計 |
| `src/validation.js` | 驗證備份結構、實體識別碼、關聯、數量及業務一致性 |
| `src/storage.js` | 資料存取佇列、暫存檔同步及替換、還原前備份 |
| `src/config.js`、`src/launch.js`、`start.cmd` | 常數與本機日曆日期、服務辨識、Windows 啟動 |
| `tests/` | 使用可控日期和隔離資料目錄測試儲存、規則與 HTTP |
| `data/` | 執行時按需建立，包含主檔與還原前備份 |

## V1 資料格式

- `meta` 格式版本、初次保存前建立的時間及最後修改時間。
- `recurringTasks` 固定任務設定，保存 UUID、啟用狀態、生效日期與任務內容。
- `tasks` 任務實例，保存 UUID、本機日期、名稱、備註、重要程度、類型、來源、完成狀態、時間戳與取得的 XP。數量型多保存目標、目前值和單位。
- `dailyReviews` 依日期保存選填的三項評分。
- 可選的 `warehouse` 保存分類與評價。分類保存 UUID 及名稱。評價保存 UUID、分類 UUID、名稱、星等、文字及 ISO 新增時間。分類刪除後以 `null` 代表「未分類」。
- 可選的 `resources` 保存倉庫資源陣列。每筆包含 UUID、名稱、類型、資源分類、來源、授權、來源版本和 ISO 建立及更新時間。素材連結保存 HTTP(S) 網址和選填描述，提示詞及模板保存純文字。資源分類隨單筆紀錄保存，與評價分類 UUID 獨立。
- 可選的 `expedition` 保存目標清單、單一進行中狀態、完成畫面狀態及紀錄。進行中的遠征保存開始時的目標名稱、原訂及有效專注毫秒數、計時段起點、狀態與操作版本。紀錄保存名稱、開始時間、兩種時長及結果。
- 可選的 `library` 保存館藏條目陣列。每筆包含 UUID、標題、類型、全文、分類、標籤、來源文字及網址、ISO 建立及更新時間，以及依時間排列的 `revisions`。每筆修訂含 `at` 與變更欄位陣列 `changed`。畫面以 Asia/Taipei 顯示時間。
- 可選的 `forgeResearchHandoffs` 保存每筆交接的來源 `researchId`、當時的 `name` 和 `summary`，以及 ISO 時間 `handedOffAt`。同一來源 ID 只能出現一次。備份容許來源缺少，以保留仍可閱讀的交接快照。舊備份缺少此集合時顯示空清單。
- 可選的 `forgeProduction` 使用交接的 `researchId` 作為唯一識別，另保存編輯版本 `revision`、名稱 `name`、說明 `description` 及狀態 `status`。建立時查核交接存在。備份可保留暫缺來源的項目，舊備份缺少此集合時顯示空製作清單。
- 每筆製作項目可選填 `gameDna`，內含引用的研究識別碼 `researchId` 與引用時的研究名稱 `name`。選擇清單由 `GET /api/forge/production/game-dna` 提供符合資格的研究名稱、摘要及來源。更新時由既有交易一併檢查製作版本及新增或更換的研究資格。資料驗證容許已存參考的來源缺失。
- 每筆製作項目可保存一個 `specification` 物件，含名稱 `name`、玩家目標 `goal`、核心規則 `rules` 及待驗證條件 `verification`。由 `POST /api/forge/production/specification` 單獨更新規格，以製作項目的 `researchId` 定位，與製作項目編輯共用 `revision` 及交易。舊項目缺少此物件時顯示空狀態。
- 每筆製作項目可保存一個 `outcome` 物件，含原型網址 `prototypeUrl`、程式碼網址 `codeUrl` 及成果說明 `notes`。以 `POST /api/forge/production/outcome` 單獨更新，共用項目的 `researchId`、`revision` 及交易。成果網址僅供詳情中的使用者連結，儲存及顯示時不請求網址。舊項目缺少此物件時顯示空狀態。
- 製作項目的選填陣列 `verificationRecords` 保留每筆紀錄的 UUID、伺服器儲存時間 `recordedAt`、類型 `kind`、驗證項目 `title`、受測版本或成果 `subject`、結果 `result` 及說明 `notes`。以 `POST /api/forge/production/verification` 經既有交易和版本檢查追加。畫面依時間倒序，同一時間以後寫入的紀錄優先顯示。舊項目缺少此陣列時顯示空狀態。
- 製作項目的選填陣列 `versions` 保留各版本的 UUID、伺服器登錄時間 `recordedAt`、名稱 `name` 及改良說明 `notes`，可另存登錄時的 `outcome` 快照和同項目紀錄的 `verificationId`。以 `POST /api/forge/production/versions` 經同一交易檢查製作版本及重複名稱，再由伺服器複製當前成果。舊項目缺少此陣列時顯示空狀態。
- 選定作品版本的成果可透過既有 `POST /api/warehouse/resources` 的 `version.transfer` 操作建立獨立資源。首次送出會驗證版本歸屬、選項及資源欄位。可選的 `transferId` 保存預覽識別碼，同一筆交易用它查重。可讀來源與來源版本使用既有資源欄位。
- `settings` 保存固定生成、昨日延續和手動優先的日期索引。刪除實例後，生成及延續索引仍能防止重複。
- 日期是使用者本機日曆上的 `YYYY-MM-DD`，活動時間戳使用 ISO 8601。等級、累積 XP 與完成率由實際任務重新計算。

## 請求與持久化

使用 `GET /api/today` 讀取工作台並補齊當日固定任務，`GET /api/day` 用於跨日偵測。`POST /api/actions` 與 `POST /api/restore` 在寫入佇列內檢查來源畫面的日期。歷史和備份由各自的 GET 端點提供。

新操作應在任務模組實作與驗證，前端只提交操作內容。若資料格式需要演進，應增加明確的版本遷移和測試。佇列以單服務程序為範圍，請以同一個本機程序存取主資料。

倉庫透過 `GET /api/warehouse` 讀取，使用 `POST /api/warehouse` 新增分類、刪除分類、新增或編輯評價。編輯沿用評價 UUID 及 ISO 新增時間。分類刪除與受影響評價轉移使用同一次交易。排序與篩選在瀏覽器執行。

資源索引透過 `GET /api/warehouse/resources` 取清單，瀏覽器依名稱、類型及資源分類取交集。詳情透過 `GET /api/warehouse/resources/item?id=…` 讀取已保存欄位，網址由使用者操作另開分頁。新增與更新使用 `POST /api/warehouse/resources` 和既有儲存交易，編輯核對前次更新時間並保留 UUID 與建立時間。每筆提示詞或模板最多 20,000 字元。主檔及備份沿用 V1 驗證、5 MiB 上限及還原前備份。缺少 `resources` 的既有資料可直接讀取，含資源的備份由支援資源索引的版本讀取。

遠征透過 `GET /api/expedition` 恢復狀態，使用同路徑的 POST 更新目標或計時狀態。更新計時時需提供遠征 ID 及操作版本。到期在狀態查詢、更新或匯出備份時於同一儲存交易結算。儲存容量會預留進行中狀態所需的位元組。前端倒數與路線共用 `public/expedition.js` 的 `clock(now)`，僅在執行中補上收到伺服器狀態後經過的時間，分頁回到前景時重新查詢。

**AI-AUTO 遠征路線**　`public/expedition/battle.js` 透過 `mountBattle(root, sample)` 取得本趟 ID、啟動及執行狀態、經過與總秒數。Canvas 依絕對秒數取樣動作和視差，階段以 35%、75%、100% 分界。魔王血量為剩餘秒數除以全程的四分之一。到期立即歸零，終結特效用獨立短暫的繪圖時間，不參與結算。已完成的紀錄重載時直接呈現完成畫面。減少動態效果模式停用捲動、跳動、閃白、震動和粒子。`public/expedition.html` 使用獨立記憶體計時器及同一繪圖模組，不呼叫業務 API。

**精靈設定**　`public/expedition/spriteConfig.json` 的 `sheets` 指定檔案及欄列數，由實際寬高換算格子。現有主角圖 224 × 224、7 × 7 格，怪物圖 384 × 416、12 × 13 格。每格 32 × 32 像素。`hero`、`forest[]`、`mountain[]`、`boss` 的 `col,row` 從左上角 0,0 起算。選填 `crop: [dx, dy, width, height]` 以格子左上為原點，`foot: [x, y]` 以裁切後的左上為原點，皆為原圖像素。`scale` 控制倍率，`flip` 水平翻轉，`lift` 讓飛行角色離地，`color` 是缺圖時的色塊。設定修改後重載頁面。

圖書館透過 `GET /api/library` 載入清單欄位，正文、來源與修訂由 `GET /api/library/item?id=…` 取得。分類、標籤及標題查詢在瀏覽器使用清單資料。新增及編輯透過 `POST /api/library` 進入原有的儲存交易，每筆正文上限 20,000 字元。編輯核對前次更新時間，在同一交易儲存正文、來源、修訂及最新時間。主資料及備份一併驗證圖書館結構，沿用 5 MiB 與原有還原流程。

鐵匠鋪使用 `GET /api/forge/research-handoffs` 載入清單，帶 `researchId` 時查詢單筆既有交接。同路徑 POST 在同一寫入交易內先查重，再由現有研究重讀來源、檢查「已整理」及確認畫面的版本。讀取原研究沿用 `GET /api/mine/research/item`。交接與模擬委託各自保存在原工作台 JSON 中。

## v0.2.0 行事曆與備忘錄

- 資料格式保留版號 1，支援選填的 `events` 陣列。每筆保存 UUID、本機日期、開始與結束時間、活動名稱、類別和詳細內容。既有主檔與備份直接通過驗證，首次新增活動時才寫入活動集合。
- 計畫中的每日任務使用原有 `tasks`，日期到達時會顯示於今日工作台。固定任務仍在當日生成，過去任務受唯讀規則保護。活動和任務在兩個新頁面使用各自同一組識別碼。
- `GET /api/planner?month=YYYY-MM` 回傳該月項目摘要，`GET /api/planner/item?kind=event|task&id=UUID` 回傳項目全文。寫入沿用 `POST /api/actions` 的工作台日期檢查。

## v0.3.0-rc.1 AI 儀表板

- 版號 1 增加選填的 `aiDashboard`，包含七格快捷欄、專案、待辦、來源關聯與同步開關。使用既有資料交易、驗證、容量上限及備份流程。舊檔在首次修改 AI 儀表板時新增該欄位。
- `GET /api/ai-dashboard` 讀本機狀態，同一路徑的 POST 保存個別操作。`POST /api/ai-dashboard/sync` 遵循既有 Host 和 Origin 檢查。服務共用同一批查詢，狀態每分鐘、帳戶指標每五分鐘檢查。偵測到帳戶切換時重新查詢。
- 使用 Codex 官方 stdio 介面的 `account/read`、`account/usage/read`、`account/rateLimits/read`、`thread/read` 與 `thread/turns/list`。回合查詢省略項目，範圍由待辦的對話或回合 ID 決定。
- 顯示快取使用本機隨機值將官方識別資訊轉為帳戶分區代碼。優先使用官方使用者與工作區 ID，缺少時使用帳戶信箱與工作區名稱做為轉換輸入。快取保存分區代碼、顯示數值、時間與狀態，保留最近使用的六個帳戶，各最多 366 日 Token、500 筆額度快照及 500 筆狀態。整份快取上限 12 MiB。

## 公會第一階段

- `public/guild-catalog.js` 定義四個角色的穩定 ID、預設指引、Skills 與保留的執行設定。`public/guild.js` 提供公會畫面。告示欄透過現有 AI 儀表板資料端點讀寫專案，並由待辦的手動狀態計算完成數。公會畫面的請求走本機資料和模擬服務兩條路徑。
- 主檔格式仍為版本 1，選填的 `guild` 區塊以 `roles` 保存角色指引和 Skill ID，`commissions` 保存委託內容、狀態、結果或錯誤及時間紀錄。相依任務保留空陣列，一般鐵匠委託可引用一筆較早完成的礦山委託。
- 製作項目送出的鐵匠委託另有選填 `productionInput`，保存項目識別碼、確認時的編輯版本、名稱、說明及選填的規格與 Game DNA 參考名稱。`POST /api/forge/production/commissions` 在既有寫入交易中比對編輯版本，再用預覽 UUID 作為委託識別碼。`GET` 同一路徑可依項目查閱。執行、失敗、重啟中斷和容量預留沿用原佇列。
- `GET /api/guild` 讀取公會設定、委託與佇列暫停狀態，`POST /api/guild` 負責設定、送出及繼續。單一本機服務共用一個模擬執行器，使用現有儲存交易取得下一筆及寫入狀態。啟動時記錄中斷，成功還原會使舊執行失效並保留排隊資料供手動繼續。還原前的備份保留原始位元。
- 5 MiB 上限包含進行中委託的紀錄預留。排隊預留 1,280 位元組，執行中預留 1,152 位元組，完成或失敗釋出預留。角色指引上限 2,000 個 UTF-16 單位，委託各文字欄位上限 500，結果上限 160，錯誤上限 100，每筆委託最多三筆時間紀錄。無 `guild` 的舊資料可直接讀取。

## ChatGPT 對話索引（開發版）

- `public/chatgpt-export.js` 從瀏覽器選取的對話 JSON 讀出標題、日期與原始連結。連結限 ChatGPT 對話路徑，移除查詢參數與片段。匯出含標準對話 ID 時可以組出原對話網址。解析結果只保留預覽所需欄位。
- `public/conversation-index.js` 提供勾選、標題搜尋與專案分類。只有勾選的索引欄位經同源 `POST /api/ai-dashboard/conversations/import` 寫入。重複來源依網址中的對話 ID 判定，無連結時比較標題與日期。
- `aiDashboard.conversations` 是選填集合，每筆只保存索引欄位、工作台識別碼及專案關聯。沿用現有序列化寫入與備份驗證，舊資料與舊備份缺少此欄位仍可讀取。
