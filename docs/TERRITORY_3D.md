# 公會領地 3D 對照表（V0.26 整合草稿）

**USER**　保留 2D 工作台的功能與對話，另以使用者提供的 3D 領地呈現。此為靜態程式盤點；依要求暫不執行驗收。

## 使用方式

在上方場景標題旁切換 2D／3D。預設為 2D。從大廳進入 3D 先抵達城鎮，其他房間直接對應室內。可用地圖、WASD、拖曳鏡頭、滾輪和原型入口；點場中標籤或左下角的區域選單開啟工作台。切回 2D 時卸載渲染器。3D 戶外沒有相對應的 2D 美術，切回時回到上一個工作台房間。

## 角色與入口

依 public/guild-scenes.js 的 2D 場景宣告整理。下表含原生通道與工作台跨房間捷徑。人物初始選項、角色對話與頁內分頁由工作台在開啟時依現有規則決定。

| 房間 | 2D 識別碼 | 3D 入口 | 目的地／選項 |
|---|---|---|---|
| 公會大廳 | seraphina | 櫃檯小姐 | 新增今日任務、查看待處理事項、任務紀錄與管理 |
| 公會大廳 | bounty-board | 懸賞告示欄 | bounty |
| 公會大廳 | office-door | 會長室門 | 會長室 |
| 公會大廳 | task-table | 討論桌 · 今日任務 | today |
| 公會大廳 | calendar | 行事曆掛板 | calendar |
| 公會大廳 | memo-scroll | 卷軸 · 備忘錄 | memo |
| 公會大廳 | duty-book | 值勤簿 | recurring |
| 公會大廳 | schedule | 沙漏 · 排程 | schedules |
| 公會大廳 | warehouse-shelf | 貨架 · 倉庫 | 倉庫 |
| 公會大廳 | church-door | 教會門 | 教會 |
| 公會大廳 | expedition-entry | 遠征營地入口 | 遠征營地 |
| 公會大廳 | pending-board | 任務面板 | pending |
| 公會大廳 | library-arch | ‹ 前往圖書館 | 圖書館 |
| 公會大廳 | mine-arch | 前往礦山 › | 礦山 |
| 公會大廳 | forge-stairs | ↓ 前往鐵匠鋪 | 鐵匠鋪 |
| 會長室 | seravia | 會長 | 檢視專案規劃、前往模擬委託表單、查看模擬委託紀錄 |
| 會長室 | strategy-table | 戰略桌 · 專案規劃 | bounty |
| 會長室 | archive | 公會檔案櫃 | 歷史紀錄、前往圖書館 |
| 會長室 | library-arch | ‹ 前往圖書館 | 圖書館 |
| 會長室 | mine-arch | 前往礦山 › | 礦山 |
| 會長室 | forge-stairs | ↓ 前往鐵匠鋪 | 鐵匠鋪 |
| 礦山 | grik | 礦工 | 前往模擬委託表單、查看模擬委託紀錄、查閱研究紀錄 |
| 礦山 | research-desk | 研究桌 | mine / research |
| 礦山 | wilhelmina | 煉金術師 | 查看研究紀錄 |
| 礦山 | forge-arch | 前往鐵匠鋪 › | 鐵匠鋪 |
| 礦山 | hall-stairs | 返回公會大廳 | 公會大廳 |
| 鐵匠鋪 | brandr | 鐵匠 | 前往模擬委託表單、查看研究交接、查看製作清單 |
| 鐵匠鋪 | workbench | 工作檯 · 製作清單 | forge / production |
| 鐵匠鋪 | handoff | 交接卷宗 | forge / handoffs |
| 鐵匠鋪 | mine-door | 前往礦山 › | 礦山 |
| 鐵匠鋪 | hall-stairs | 返回公會大廳 | 公會大廳 |
| 圖書館 | collection-shelf | 書架 · 館藏條目 | library |
| 圖書館 | chronicle | 歷史紀錄 | history |
| 圖書館 | hall-stairs | 返回公會大廳 | 公會大廳 |
| 倉庫 | resource-shelf | 貨架 · 資源索引 | warehouse / resources |
| 倉庫 | review-book | 評價簿 | warehouse / reviews |
| 倉庫 | velka | 倉庫管理員 | 查詢資源索引、查看評價簿 |
| 倉庫 | hall-stairs | 返回公會大廳 | 公會大廳 |
| 教會 | teahouse-door | 茶館門 · 教會入口 | church |
| 教會 | lyssewey | 心靈導師 | 前往心靈茶館、開啟塔羅牌桌 |
| 教會 | hall-stairs | 返回公會大廳 | 公會大廳 |
| 遠征營地 | expedition-campfire | 營火 · 遠征 | expedition |
| 遠征營地 | expedition-plan | 遠征規劃 | expedition / plan |
| 遠征營地 | expedition-go-board | 圍棋棋盤 | katago-go |
| 遠征營地 | hall-stairs | 返回公會大廳 | 公會大廳 |

## 角色入口與彈窗

- 櫃檯小姐 · 公會大廳 · seraphina
- 會長 · 會長室 · seravia
- 鐵匠 · 鐵匠鋪 · brandr
- 煉金術師 · 礦山 · wilhelmina
- 礦工 · 礦山 · grik
- 倉庫管理員 · 倉庫 · velka
- 心靈導師 · 教會 · lyssewey

清單列出場景原始選項。互動時另外沿用既有的角色對話與完整介面入口，文字、頭像、選單及分頁由目前工作台負責。工作台上方共用工具仍由外層開啟。

## 維護

**AI-AUTO**　位置表 public/guild-territory.js 用房間與 layoutId 對應原型房間座標（公尺，Y 向上、Z 朝門）。角色、物件、互動選項沿用既有目錄。室內導覽保留原始出口，另補工作台捷徑。礦山的第二位角色使用既有透明角色立繪建立面向鏡頭的 3D 平面；文件、沙漏、日曆、路牌、藥瓶、棋桌和棋盤等由 bridge.js 於進房時建立。

V0.26 HTML 內嵌 Three.js、模型與紋理。prototype.html 僅在原型匯出的世界控制物件增加 dashboard 接點，勿對其自動格式化。更換版本須重新從輸出對應 Three.js 類別與場景、攝影機參照，並保留來源及授權。ZIP 提供的 src/main.js、worldBuilder.js、sceneBuilder.js、worldMap.js、sceneConfig.js 為對照；不執行壓縮檔的建置或測試指令。

框架採不透明來源沙箱，無工作台 API 或儲存存取。父層只接受目前地圖視窗及現有場景目錄中的入口代號，不接受子框架指定任意 URL。獨立原型使用的 localStorage 光照設定不保證可跨次保留。

## 待驗收

WebGL 2 啟動與回退、戶外進出、各室點位與遮擋、七位角色及彈窗、手機觸控、跨頁與上一頁、離開時資源釋放、2D 編輯器及其他嵌入頁面皆待後續授權。
