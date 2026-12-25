# 個人工作台整合交付契約（提案，非宿主既有 API）

識別：`katago-go`；C 類；版本 1.0.0；資料 schemaVersion 1。未取得或修改個人工作台原始碼、API、資料、美術及 Git。建議 ES Module 掛接；也支援獨立頁面，iframe 只作次選。請宿主開發端決定實際 URL 與資料 adapter。

## 前端掛接

把 public 目錄放在宿主自己的靜態命名空間，例如 /mini-apps/katago-go/。保留 public 內相對路徑。宿主提供自己的容器、寬度、關閉按鈕。掛接例（示意，未在工作台執行）：

```js
import { mount } from './mini-apps/katago-go/app.js';
const instance = mount(container, { apiBase: '/api/katago-go' });
await instance.ready;
// 關閉時：
instance.unmount();
```

mount 同步回傳 {ready: Promise, unmount: function}。ready 等待首輪資料載入，失敗時介面回報錯誤並禁止開新局。狀態檢查非阻塞。卸載取消當前 AI/覆盤請求、移除 DOM、根容器事件及棋盤鍵盤事件。啟動前已提交的儲存快照佇列可能完成，不再由已卸載 UI 接受新操作。卸載後無介面更新。CSS 全部限制在 .mini-app-katago-go 之下，掛接入口自載入相對 stylesheet；不使用 window 全域變數或 document 級快捷鍵。

可選：options.storage = {async load(): Library, async save(data:Library): Library}；options.engine = {async status(): Status, async analyze(request, signal): Analysis | Opponent}，覆寫預設網頁 HTTP adapter。signal 必須在宿主實際支援 AbortSignal，否則 UI 雖忽略過期回覆，宿主端仍可能持續運算。save 必須原子提交並回傳更新 revision 的 Library；多寫者採 optimistic revision。

## 後端整合

保留 public/modules/core.js、src/engine.js、src/store.js、src/server.js、config 及已安裝的 runtime 相對結構。工作台 HTTP server 可以 import：

```js
import { createService } from './katago-go/src/server.js';
const kg = createService({ store: dashboardStorageAdapter });
// 在既有 HTTP request handler 中，其他路由之前：
if (await kg.handler(req, res)) return;
// 宿主關閉時：
kg.close();
```

createService 預設僅攔截 /api/katago-go/ 路由，回傳 boolean。整合時由 host mapping/adapter 配合正式路由；不要再開固定長駐第二個服務。Engine 只啟動受信任設定檔內的本機 executable，不由 HTTP client 傳入檔案路徑或任意指令；無 shell。獨立 createServer 預設 loopback、隨機 port、Host 檢查、同源 Origin 檢查。若 host 將服務暴露到其他來源／網路，必须另外制定授權、起源檢查、CSRF 及網路部署策略，本交付不授權遠端使用。

| Method / 路由 | 請求 | 回應 |
|---|---|---|
| GET /api/katago-go/status | 無 | backend, platform, ready, humanReady, running, busy, files, visits |
| GET /api/katago-go/library | 無 | Library（無檔回傳空 schema v1） |
| PUT /api/katago-go/library | 全量 Library、目前 revision | 驗證後回傳新 revision |
| POST /api/katago-go/analyze | game、turn 可選、kind(analysis/opponent)、quality(fast/standard/deep)、level 可選 | Analysis 或 {point,source} |

JSON UTF-8；400 錯誤輸入／缺檔／引擎忙碌或錯誤，403 跨來源／非 loopback Host（獨立伺服器），404 路由不存在，409 revision 衝突，413 超過 32 MB，415 非 JSON。瀏覽器關閉分析連線以 AbortController 中止工作；單引擎 single-flight。資料 adapter/engine 可直接以單元測試呼叫，不假設 host API。

## JSON schema 1

Library: {schemaVersion:1,revision:0+,games:Game[],settings:{quality,size,komi,level}}。Game: id（UUID）、name、size(9/13/19)、komi（半目粒度）、rules:'chinese'、player('B'/'W')、level、setup:[[color,point]]、first、moves:[[color,point|null]]、status('playing'/'scoring'/'finished')、result、dead:[point]、createdAt/updatedAt(UTC ISO)、analysis:{[turn]:Analysis}、branches:[{name,from,moves}]。point 為從左上 row-major 0-based 整數，null 虛手。Analysis: {winrate:0..1 黑方、scoreLead:黑方目差、visits、quality、candidates:[{move:GTP,order,winrate,scoreLead,visits,pv:[GTP]}]、ownership:數組黑正白負}。空資料由 emptyLibrary() 建立，不靜默覆寫錯誤資料。game 原始資料與分析分開欄位；SGF 不保證滿量轉換。

## 正式掛接與還原

1. 驗收獨立程式於 Windows／Node26、手動操作全部功能；執行 npm test、npm run test:engine、npm run test:browser。
2. 工作台開發端先唯讀核對其基準、工作樹、適用規範；另建單項整合分支（本次未取得 repo）。
3. 用工作台本機既有 HTTP 服務掛接、其資料服務實作上述 adapter、專屬 namespace，禁止直接寫工作台主 JSON。先使用隔離測試資料。
4. 正式容器驗證尺寸、樣式隔離、鍵盤操作、卸載／再次開啟、GPU 無關性、AI 取消、儲存版本衝突、宿主關閉清理及其他功能回歸。
5. 備份工作台與棋譜 JSON，驗收後由工作台開發端提交 Git。回滾只移除掛接入口及路由，再還原備份；原始小程式可繼續獨立執行。
