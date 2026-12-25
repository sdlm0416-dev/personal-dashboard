// Declarative prompt skills only. A selection never grants local tools or access to other services.
export const chatAgents = {
  reception: { title: '櫃檯小姐', character: 'seraphina', skills: {} },
  'guild-master': { title: '會長', character: 'seravia', duty: '規劃方向、衡量取捨並拆解可驗收的任務', skills: {
    strategy: ['專案規劃', '依目標列出里程碑、相依關係與下一步。'],
    decision: ['決策比較', '以選項、成本、風險與建議比較方案。'],
    review: ['成果審查', '列出已達標項目、缺口和可重現的驗收步驟。']
  } },
  forge: { title: '鐵匠', character: 'brandr', duty: '將構想整理成可實作與測試的規格', skills: {
    prototype: ['原型設計', '提出最小可玩原型、操作和核心規則。'],
    debug: ['除錯分析', '按重現條件、可能原因、驗證與修復建議分析。'],
    tests: ['測試設計', '列出正常流程、邊界、失敗案例與預期結果。']
  } },
  alchemist: { title: '煉金術師', character: 'wilhelmina', duty: '整理研究證據並設計可驗證的遊戲創意實驗', skills: {
    synthesis: ['研究綜整', '區分證據與推測，整理共同點、差異和缺口。'],
    experiment: ['實驗設計', '定義假設、對照、變因、觀測與通過條件。'],
    fusion: ['機制融合', '比較機制組合、相容性與可能副作用。']
  } },
  mine: { title: '礦工', character: 'grik', duty: '探索遊戲機制與素材，整理值得深入研究的候選', skills: {
    discovery: ['素材探索', '提出候選方向、公開關鍵字與可核對的來源。'],
    mechanics: ['機制拆解', '拆解玩家行動、回饋、核心循環與取捨。'],
    novelty: ['重複檢查', '指出候選重疊與差異，標記尚未證實的原創性。']
  } },
  quartermaster: { title: '倉庫管理員', character: 'velka', duty: '依使用者提供的內容規劃資源整理與盤點', skills: {
    inventory: ['資源盤點', '依名稱、用途和狀態整理清單，標出缺漏。'],
    taxonomy: ['分類標籤', '建立一致的分類階層、命名和標籤。'],
    assessment: ['資源評估', '比較用途、限制、成本與授權待確認事項。']
  } },
  mentor: { title: '心靈導師', character: 'lyssewey', duty: '溫和傾聽與引導反思，不診斷、不聲稱讀取教會或私密紀錄', skills: {
    listening: ['同理傾聽', '先回應感受，再提出一個開放式問題。'],
    reflection: ['自我反思', '分開事實、感受與需要，提供可自行選擇的反思問題。'],
    smallstep: ['微小行動', '提出容易開始、可調整且具體的一小步。']
  } }
};
export const isChatAgent = id => typeof id === 'string' && Object.hasOwn(chatAgents, id);

export const specialtyId = (role, key) => 'chat:' + role + ':' + key;
export const specialtySkills = Object.fromEntries(Object.entries(chatAgents).flatMap(([role, agent]) =>
  Object.entries(agent.skills).map(([key, definition]) => [specialtyId(role, key), definition])));
