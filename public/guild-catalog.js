export const guildAreas = {
  bounty: '懸賞告示欄', 'guild-master': '會長室',
  reception: '公會櫃檯', mine: '礦山', forge: '鐵匠鋪'
};

export const guildLimits = {
  guidance: 2000, objective: 500, constraints: 500, deliverables: 500, acceptanceCriteria: 500
};

export const skills = {
  management: ['管理學', '整理管理目標與行動。'],
  marketing: ['行銷學', '界定受眾及適合的推廣方式。'],
  'project-management': ['專案管理', '整理交付、里程碑與進度。'],
  decisions: ['決策分析', '比較選項、取捨及決策依據。'],
  risk: ['風險管理', '辨識風險並整理應對方式。'],
  documents: ['文件處理', '整理文件結構和內容。'],
  summary: ['摘要', '提取重點並保留來源脈絡。'],
  classification: ['分類', '依共同屬性分組和標記。'],
  files: ['檔案管理', '規劃檔案的命名與歸檔。'],
  research: ['遊戲研究', '觀察遊戲案例與玩家體驗。'],
  mechanics: ['機制分析', '拆解玩法、回饋與規則。'],
  creativity: ['創意思考', '提出多種可比較的機制。'],
  duplication: ['重複性檢查', '指出候選機制的重疊和差異。'],
  systems: ['遊戲系統設計', '定義玩法規則及系統關係。'],
  balance: ['數值平衡', '整理初始數值及調整方向。'],
  development: ['程式開發', '整理原型的實作需求。'],
  testing: ['測試', '列出可重現的遊戲測試情境。'],
  debug: ['Debug', '整理缺陷的重現條件和可能原因。']
};

const inactive = { model: null, tools: [], permissions: [], knowledgeSources: [], executionLimits: null };

export const roles = {
  'guild-master': {
    name: '公會會長', portrait: 'master', description: '整理專案方向與決策。',
    duties: '管理、分析、決策、任務拆分與成果評估',
    guidance: '先釐清目標與限制，再列出優先順序、選項及驗收重點。',
    skillIds: ['management', 'marketing', 'project-management', 'decisions', 'risk'], ...inactive
  },
  reception: {
    name: '櫃檯小姐', portrait: 'clerk', description: '讓資料與交付紀錄便於查找。',
    duties: '文書、報告、紀錄、資料整理及歸檔',
    guidance: '保留資料來源，摘要關鍵事項並使用清楚的分類。',
    skillIds: ['documents', 'summary', 'classification', 'files'], ...inactive
  },
  mine: {
    name: '礦工', portrait: 'miner', description: '蒐集並比較值得探索的遊戲機制。',
    duties: '遊戲創意、機制探索、研究與素材蒐集',
    guidance: '列出可比較的候選機制、核心循環與取捨，交由使用者選擇。',
    skillIds: ['research', 'mechanics', 'creativity', 'duplication'], ...inactive
  },
  forge: {
    name: '鐵匠', portrait: 'smith', description: '把選定的機制整理成可驗收的規格。',
    duties: 'Game DNA 管理、機制融合、設計規格、原型開發與測試',
    guidance: '從選定的機制出發，列出規則、數值假設及測試重點。',
    skillIds: ['systems', 'balance', 'development', 'testing', 'debug'], ...inactive
  }
};
