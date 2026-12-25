# KataGo runtime 安裝（一次性準備）

本 ZIP 不重新散布外部 KataGo 二進位、Microsoft DLL 或模型權重，以保持上游發行檔及其授權完整；完整小程式原始碼及 BesoGo 元件已在本 ZIP。需要先取得以下三個檔案。這是初次安裝需求，應用執行不連外網。

1. Windows x64 CPU：在 https://github.com/lightvector/KataGo/releases/tag/v1.19.0 的 Assets 選 Eigen **無 avx2 字樣** 的 Windows x64 ZIP（不是 OpenCL/CUDA 等）。本次下載檔 SHA-256：`8569413978595f8d5f4fa9b87fc279e9dd41a498d382dca6b38535a04d7d8`。完整解壓至 `runtime/windows/`，使 `runtime/windows/katago.exe` 及同包 DLL 在同一目錄。
2. 主模型：`g170e-b10c128-s1141046784-d204142634.bin.gz`；官方目錄 https://katagotraining.org/networks/ （搜尋檔名）；本次因官方權重下載逾時，使用可取得的公開鏡像 https://github.com/pasky/pachi/releases/tag/katago_models 。本次實測鏡像檔 SHA-256：`1a8e05a4ea3fca20dab79410cbb566c760767fcdd2fa0b701cfe259a84cc8b04`，未與官方下載檔逐位元比對。
3. Human SL 模型：`b18c384nbt-humanv0.bin.gz`，https://github.com/lightvector/KataGo/releases/tag/v1.15.0 的 Assets；本次實測 SHA-256：`637746e44f0efe00ad1245a50aa9bbf0716efe364c43965ead97bd6835d84ab5`。放入 `runtime/models/`，**保留 .bin.gz，不解壓模型**。主模型同樣放在這個資料夾。

PowerShell 驗證下載檔：`Get-FileHash -Algorithm SHA256 "實際檔案路徑"`。取自 KataGo 官方 release，模型來源和授權可參閱 THIRD_PARTY.md。安裝後執行 `node scripts/verify-runtime.js`，再 `npm run test:engine`。同模型 SHA 不符時先確認上游與下載完整性；若刻意更換模型則記錄不同 hash 並重新測試。

Linux x86_64（開發環境實測）：同一 v1.19.0 release 選 Eigen 無 avx2 字樣 Linux archive（SHA-256 `1331e745240542a830fedcb41e84380c3cbb62a777baac7cae18c3f1e3ebf3e9`），解壓至 runtime/linux/。本環境 FUSE 不可用，執行 `cd runtime/linux && chmod +x katago && ./katago --appimage-extract`，之後 `squashfs-root/AppRun` 正常使用，config/engine.json 已設此路徑。其他架構/作業系統須自行取得或編譯對應原生 executable，修改 config/engine.json 並重新驗證，不宣稱此次已相容所有架構。

引擎二進位、模型檔未包含在 ZIP，安裝時請自行建立 windows、linux、models 子目錄。
