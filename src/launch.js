import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_ID, HOST, PORT } from './config.js';
import { dashboardServer, dataDirectoryId, defaultDataDirectory, listen } from './server.js';

const address = 'http://' + HOST + ':' + PORT;

export async function isDashboard(url, dataDir = defaultDataDirectory) {
  try {
    const response = await fetch(url + '/api/health', { signal: AbortSignal.timeout(1500), redirect: 'error' });
    if (!response.ok || response.headers.get('x-dashboard-app') !== APP_ID) return false;
    const { app, instance } = await response.json();
    return app === APP_ID && instance === dataDirectoryId(dataDir);
  } catch {
    return false;
  }
}

export async function startOrReuse({ port = PORT, dataDir = defaultDataDirectory, makeServer = dashboardServer } = {}) {
  try {
    return await listen(await makeServer({ dataDir }), port);
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    if (await isDashboard('http://' + HOST + ':' + port, dataDir)) return null;
    throw new Error('連接埠 ' + port + ' 由其他服務占用，可能是另一份工作台。請處理連接埠衝突後再啟動。');
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { agentDashboard } = await import('./agent-dashboard.js');
    const server = await startOrReuse({ makeServer: agentDashboard });
    console.log(server ? '工作台已啟動  ' + address + '（關閉此視窗會停止這次啟動的服務）' : '工作台已在執行  ' + address);
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', address], { stdio: 'ignore', windowsHide: true });
    browser.on('error', () => console.error('無法開啟瀏覽器，請手動前往 ' + address));
    browser.on('exit', code => {
      if (code !== 0) console.error('未能確認瀏覽器已開啟，請手動前往 ' + address);
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
