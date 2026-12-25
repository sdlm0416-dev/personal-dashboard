import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Engine,ROOT} from './engine.js';
import {FileStore} from './store.js';
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.txt':'text/plain; charset=utf-8','.md':'text/plain; charset=utf-8'};
const reply=(res,status,data)=>{if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));}};
async function body(req){if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){const e=Error('需要 JSON');e.status=415;throw e;}let chunks=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>32*1024*1024){const e=Error('資料超過 32 MB');e.status=413;throw e;}chunks.push(chunk);}try{return JSON.parse(Buffer.concat(chunks));}catch{throw Error('JSON 解析失敗');}}
export function createService({engine=new Engine(),store=new FileStore(resolve(ROOT,'data/library.json'))}={}){
 const handler=async(req,res)=>{const u=new URL(req.url,'http://localhost');const path=u.pathname;if(!path.startsWith('/api/katago-go/'))return false;
  try{
   const origin='http://'+req.headers.host;
   const suppliedOrigin=req.headers.origin;
   const fetchSite=req.headers['sec-fetch-site'];
   const mutating=['POST','PUT'].includes(req.method);
   if((suppliedOrigin!==undefined&&suppliedOrigin!==origin)||(mutating&&suppliedOrigin!==origin)||
      fetchSite==='cross-site'||fetchSite==='same-site'){
    reply(res,403,{error:'不允許跨來源請求'});return true;
   }
   if(path==='/api/katago-go/status'&&req.method==='GET')reply(res,200,engine.status());
   else if(path==='/api/katago-go/library'&&req.method==='GET')reply(res,200,await store.load());
   else if(path==='/api/katago-go/library'&&req.method==='PUT')reply(res,200,await store.save(await body(req)));
   else if(path==='/api/katago-go/analyze'&&req.method==='POST'){const c=new AbortController();res.once('close',()=>{if(!res.writableEnded)c.abort();});const b=await body(req);reply(res,200,await engine.analyze(b,c.signal));}
   else reply(res,404,{error:'API 不存在'});
  }catch(e){reply(res,e.status||400,{error:e.message});}return true;};
 return {handler,close:()=>engine.close(),engine,store};
}
export function createServer(options={}){
 const service=createService(options),dir=resolve(ROOT,'public');
 const server=http.createServer(async(req,res)=>{try{const host=req.headers.host||'';if(!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)){reply(res,403,{error:'僅接受本機 Host'});return;}if(await service.handler(req,res))return;if(!['GET','HEAD'].includes(req.method)){reply(res,405,{error:'不支援的方法'});return;}const p=decodeURIComponent(new URL(req.url,'http://localhost').pathname);const file=resolve(dir,'.'+(p==='/'?'/index.html':p));if(!file.startsWith(dir+sep)||!types[extname(file)]){reply(res,404,{error:'不存在'});return;}const bytes=await readFile(file);res.writeHead(200,{'Content-Type':types[extname(file)],'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});res.end(req.method==='HEAD'?undefined:bytes);}catch{reply(res,404,{error:'不存在'});}});
 server.on('close',service.close);return {server,service};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const {server}=createServer();const port=Number(process.env.PORT||0);server.listen(port,'127.0.0.1',()=>console.log('KataGo 圍棋：http://127.0.0.1:'+server.address().port));
 for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>{server.close();process.exit(0);});
}
