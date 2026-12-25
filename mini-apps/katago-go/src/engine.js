import {spawn} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {replay,toGtp,fromGtp,pickHuman,pickStrong,LEVELS,validateGame} from '../public/modules/core.js';
export const ROOT=fileURLToPath(new URL('../',import.meta.url));
export const VISITS={fast:8,standard:32,deep:96};
export class Engine {
 constructor(root=ROOT,config){this.root=root;this.cfg=config||JSON.parse(readFileSync(resolve(root,'config/engine.json'),'utf8'));this.proc=null;this.pending=null;this.serial=0;this.human=false;this.log='';this.timer=null;}
 paths(){const c=this.cfg;return {exe:resolve(this.root,process.platform==='win32'?c.windowsExecutable:c.linuxExecutable),main:resolve(this.root,c.mainModel),human:resolve(this.root,c.humanModel),cfg:resolve(this.root,c.analysisConfig)};}
 status(){const p=this.paths();return {backend:'Eigen / CPU',platform:process.platform,ready:existsSync(p.exe)&&existsSync(p.main)&&existsSync(p.cfg),humanReady:existsSync(p.human),running:!!this.proc,busy:!!this.pending,files:Object.fromEntries(Object.entries(p).map(([k,v])=>[k,{path:v,exists:existsSync(v)}])),visits:VISITS};}
 stop(reason='引擎已停止'){clearTimeout(this.timer);this.timer=null;const p=this.proc;this.proc=null;this.human=false;if(this.pending)this.finish(this.pending,Error(reason));if(p){p.kill();}}
 close(){this.stop();}
 finish(q,error,result){if(this.pending!==q)return;this.pending=null;clearTimeout(q.timer);q.signal?.removeEventListener('abort',q.abort);if(error)q.reject(error);else q.resolve(result);if(this.proc){this.timer=setTimeout(()=>this.stop(),this.cfg.idleMs||120000);this.timer.unref?.();}}
 start(human){
  if(this.proc&&(!human||this.human))return;this.stop();const p=this.paths();
  for(const k of ['exe','main','cfg',...(human?['human']:[])])if(!existsSync(p[k]))throw Error('KataGo 必要檔案不存在：'+p[k]);
  const args=['analysis','-config',p.cfg,'-model',p.main,...(human?['-human-model',p.human]:[])];
  const proc=spawn(p.exe,args,{cwd:this.root,windowsHide:true,stdio:['pipe','pipe','pipe']});this.proc=proc;this.human=human;let buf='';this.log='';
  const fail=e=>{if(this.proc!==proc)return;const q=this.pending;this.proc=null;this.human=false;if(q)this.finish(q,Error('KataGo 啟動或執行失敗：'+e+' '+this.log.slice(-1000)));};
  proc.on('error',e=>fail(e.message));proc.on('exit',(c,s)=>fail(c??s));proc.stdin.on('error',e=>fail(e.message));
  proc.stderr.on('data',d=>{this.log=(this.log+d).slice(-12000);});
  proc.stdout.setEncoding('utf8');proc.stdout.on('data',chunk=>{if(this.proc!==proc)return;buf+=chunk;if(buf.length>10e6){this.stop('引擎輸出過大');return;}let k;while((k=buf.indexOf('\n'))>=0){const line=buf.slice(0,k);buf=buf.slice(k+1);let r;try{r=JSON.parse(line);}catch{continue;}const q=this.pending;if(!q||r.id!==q.id)continue;if(r.error){this.finish(q,Error('KataGo：'+r.error));continue;}if(r.rootInfo&&!r.isDuringSearch)this.finish(q,null,r);}});
 }
 query(data,{human=false,signal}={}){
  if(signal?.aborted)return Promise.reject(Error('已取消'));if(this.pending)return Promise.reject(Error('引擎忙碌，請稍後重試'));
  try{this.start(human);}catch(e){return Promise.reject(e);}clearTimeout(this.timer);
  return new Promise((resolve,reject)=>{let q={id:'kg-'+(++this.serial),resolve,reject,signal};this.pending=q;q.abort=()=>this.stop('已取消');signal?.addEventListener('abort',q.abort,{once:true});q.timer=setTimeout(()=>this.stop('引擎分析逾時'),this.cfg.timeoutMs||180000);try{this.proc.stdin.write(JSON.stringify({...data,id:q.id})+'\n');}catch(e){this.stop(e.message);}});
 }
 async analyze({game,turn=game?.moves?.length,kind='analysis',quality='fast',level=game?.level},signal){
  validateGame(game);if(!Number.isInteger(turn)||turn<0||turn>game.moves.length||!['analysis','opponent'].includes(kind)||!Object.hasOwn(VISITS,quality)||!LEVELS.includes(level))throw Error('分析參數無效');
  if(kind==='opponent'&&game.mode&&game.mode!=='ai')throw Error('此棋局模式不使用 AI 代為落子');
  const s=replay(game,turn);if(s.passes>=2)throw Error('終局已雙方虛手，請分析前一手');
  const human=kind==='opponent'&&level!=='strong';
  const r=await this.query({rules:'chinese',komi:game.komi,boardXSize:game.size,boardYSize:game.size,initialStones:game.setup.map(([c,p])=>[c,toGtp(p,game.size)]),initialPlayer:game.first,moves:game.moves.slice(0,turn).map(([c,p])=>[c,toGtp(p,game.size)]),maxVisits:human?1:VISITS[quality],includePolicy:human,includeOwnership:kind==='analysis',...human&&{overrideSettings:{humanSLProfile:level}}},{human,signal});
  if(kind==='opponent')return {point:human?pickHuman(r.humanPolicy,s):pickStrong(r.moveInfos||[],s),source:human?'Human SL':'main'};
  return {winrate:r.rootInfo.winrate,scoreLead:r.rootInfo.scoreLead,visits:r.rootInfo.visits,candidates:(r.moveInfos||[]).filter(x=>{try{fromGtp(x.move,game.size);return true;}catch{return false;}}).sort((a,b)=>a.order-b.order).slice(0,5).map(x=>({move:x.move,order:x.order,winrate:x.winrate,scoreLead:x.scoreLead,visits:x.visits,pv:(x.pv||[]).filter(x=>{try{fromGtp(x,game.size);return true;}catch{return false;}}).slice(0,12)})),ownership:r.ownership,quality};
 }
}
