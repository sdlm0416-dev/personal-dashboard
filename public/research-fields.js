export const researchTextFields = {
  name: [120, '主題名稱'],
  question: [2000, '研究問題'],
  observations: [20000, '觀察'],
  summary: [4000, '成果摘要'],
  source: [500, '來源說明'],
  url: [2048, '來源網址'],
  category: [40, '分類']
};

export const gameDnaCategory = 'Game DNA';
export const researchUrlError = '來源網址須為完整的 HTTP 或 HTTPS 網址，且不可包含帳號密碼。';

export function validResearchUrl(value) {
  if (!value) return true;
  const parsed = URL.parse(value);
  return /^https?:\/\/[^/]/i.test(value) && !/[\s\\\u0000-\u001f\u007f]/.test(value)
    && Boolean(parsed?.hostname) && !parsed.username && !parsed.password;
}
