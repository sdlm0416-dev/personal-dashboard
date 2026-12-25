import {createGame,editSetup,appendMove,replay,initialState,move,undo,score,toggleDead,judgeEnd,resign,LEVELS,labelLevel,toGtp,fromGtp,lossAt,validateLibrary,emptyLibrary} from './modules/core.js';
import {importSgf,exportSgf} from './modules/sgf.js';
import {makeBoard} from './modules/board.js';
const E=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const color=c=>c==='B'?'黑':'白';
const modeOf=game=>game?.mode??'ai';
const battleTabs=['battle','pvp'];
const battleTab=game=>modeOf(game)==='pvp'?'pvp':'battle';
const inPlay=game=>game.status==='playing'||game.status==='scoring';
const recordMode=game=>({pvp:'雙人對戰',study:'擺譜'})[modeOf(game)]??('AI '+labelLevel(game.level));
const result=r=>!r?'未結束':r==='0'?'和棋':r.replace(/^B\+/,'黑勝 ').replace(/^W\+/,'白勝 ').replace(/R$/,'（認輸）');
const qualityName={fast:'省資源',standard:'平衡',deep:'深入'};
const opt=(a,b)=>a.map(([v,t])=>'<option value="'+E(v)+'" '+(String(v)===String(b)?'selected':'')+'>'+E(t)+'</option>').join('');
const btn=(act,label,disabled=false,cls='')=>'<button type="button" data-act="'+act+'" '+(disabled?'disabled ':'')+'class="'+cls+'">'+label+'</button>';
const apiAdapter=base=>{async function call(path,opts={}){const r=await fetch(base+'/'+path,{...opts,headers:{'Content-Type':'application/json',...opts.headers}});const j=await r.json();if(!r.ok)throw Error(j.error||'服務錯誤');return j;}return {load:()=>call('library'),save:d=>call('library',{method:'PUT',body:JSON.stringify(d)}),status:()=>call('status'),analyze:(d,signal)=>call('analyze',{method:'POST',body:JSON.stringify(d),signal})};};
export function mount(container,options={}){
 if(!container||typeof container.appendChild!=='function')throw Error('需要小程式容器');
 const api=apiAdapter(options.apiBase||'/api/katago-go'),storage=options.storage||api,engine=options.engine||api;
 const root=document.createElement('section');root.className='mini-app-katago-go';root.innerHTML=`
 <header class="kg-head"><div class="kg-brand"><span class="kg-logo">●</span><div><h1>KataGo 圍棋</h1><small>本機 AI・Eigen CPU</small></div></div><nav aria-label="功能"><button data-act="tab-battle">AI 對戰</button><button data-act="tab-pvp">雙人對戰</button><button data-act="tab-study">擺譜</button><button data-act="tab-review">棋局覆盤</button><button data-act="tab-records">棋譜庫</button><button data-act="tab-settings">設定</button></nav><span class="kg-engine-state" data-el="engine-state">檢查引擎中</span></header>
 <div class="kg-notice" data-el="notice" role="status" aria-live="polite"></div>
 <div class="kg-work"><section class="kg-play"><div class="kg-board-head" data-el="board-head"></div><div class="kg-board" data-el="board"></div><div class="kg-toolbar" data-el="toolbar"></div></section><aside class="kg-side" data-el="side"></aside></div>
 <div class="kg-wide" data-el="wide" hidden></div>
 <input type="file" data-el="sgf-file" accept=".sgf,text/plain" hidden><input type="file" data-el="backup-file" accept=".json,application/json" hidden>
 <footer><span data-el="storage-state">本機保存</span> · 中國規則 · AI 分析為估計值</footer>`;
 container.appendChild(root);
 const el=k=>root.querySelector('[data-el="'+k+'"]'),board=makeBoard(el('board'),onPoint);
 let lib=emptyLibrary(),game=null,tab='battle',turn=0,branch=null,pv=null,showOwnership=false,hint=null,busy='',progress='',controller=null,generation=0,closed=false,loaded=false,saveFailed=false,revision=0,saveQueue=Promise.resolve(),filter='',status=null,notice='啟動中…';
 let study=null,studyTool='B',studyDirty=false,liveSuggestions=true,studyHint=null,studyStatus='',studyTimer,studyController;
 let pendingEnd=null;
 const styleLink=document.createElement('link');styleLink.rel='stylesheet';styleLink.href=new URL('./styles.css',import.meta.url).href;root.prepend(styleLink);
 function message(s){notice=s;if(!closed){el('notice').textContent=s;if(saveFailed)el('storage-state').textContent='儲存失敗，請先備份 JSON';}}
 function persist(){if(!loaded){message('資料尚未載入，無法儲存');return;}const snapshot=structuredClone(lib);saveQueue=saveQueue.then(async()=>{if(saveFailed)return;try{const saved=await storage.save({...snapshot,revision});revision=saved.revision;lib.revision=revision;}catch(e){saveFailed=true;message('儲存失敗（目前變更未寫入磁碟）：'+e.message);}});}
 function storeGame(g){if(!loaded)throw Error('資料尚未載入');const i=lib.games.findIndex(x=>x.id===g.id);if(i<0&&lib.games.length>=500)throw Error('棋譜已達 500 局上限，請先備份或刪除');if(g.moves.length>1000||g.branches.length>100)throw Error('棋局已達手數或變化上限');g={...g,updatedAt:new Date().toISOString()};if(i<0)lib.games.unshift(g);else lib.games[i]=g;persist();return g;}
 function update(g){game=storeGame(g);}
 function cancel(s='已取消'){generation++;controller?.abort();controller=null;busy='';progress='';if(s)message(s);}
 function newJob(name){cancel('');controller=new AbortController();busy=name;message(name+'…');render();return {token:generation,signal:controller.signal};}
 function valid(j){return !closed&&generation===j.token&&!j.signal.aborted;}
 function done(j,msg=''){if(!valid(j))return;busy='';progress='';controller=null;message(msg);render();}
 async function checkStatus(){try{status=await engine.status();if(!closed){el('engine-state').textContent=status.ready?(status.humanReady?'CPU 引擎就緒':'主模型就緒／缺少棋力模型'):'尚未安裝引擎';if(tab==='settings')render();}}catch(e){if(!closed)el('engine-state').textContent='服務無法連線';}}
 function currentState(){const current=tab==='study'?study:game;if(!current)return initialState(lib.settings.size);let s=replay(current,tab==='review'?turn:current.moves.length);if(tab==='review'&&branch){for(const [,p] of branch.moves)s=move(s,p);}if(pv){for(const p of pv){try{s=move(s,p);}catch{break;}}}return s;}
 function currentAnalysis(){return tab==='study'?studyHint:tab==='review'&&!branch&&!pv?game?.analysis[turn]:tab==='battle'?hint:null;}
 function playerCanMove(s){return game?.status==='playing'&&(tab==='pvp'||s.turn===game.player);}
 function render(studyAnalysisOnly=false){
  if(closed)return;el('notice').textContent=notice;
  root.querySelectorAll('nav button').forEach(b=>{const active=b.dataset.act==='tab-'+tab;b.classList.toggle('active',active);b.setAttribute('aria-pressed',active);});
  const work=el('wide').previousElementSibling;work.hidden=![...battleTabs,'review','study'].includes(tab);el('wide').hidden=!work.hidden;
  if(work.hidden){renderWide();return;}
  let s;try{s=currentState();}catch(e){message(e.message);return;}
  const a=currentAnalysis(),hints=a?.candidates?.map(x=>fromGtp(x.move,s.n))||[];
  const current=tab==='study'?study:game;
  board.render(s,{hints:pv?[]:hints,ownership:showOwnership&&!pv?a?.ownership:null,dead:current&&battleTabs.includes(tab)&&current.status!=='playing'?current.dead:[]});
  el('board-head').innerHTML='<div><strong>'+E(current?.name||'新棋局')+'</strong><span>'+s.n+' × '+s.n+' ・ 貼目 '+(current?.komi??lib.settings.komi)+(current?.handicap?' ・ 讓 '+current.handicap+' 子':'')+'</span></div><div class="kg-turn"><i class="kg-stone '+(s.turn==='B'?'black':'white')+'"></i>'+color(s.turn)+'方 <span>第 '+s.number+' 手</span></div>';
  const playing=game?.status==='playing',humanTurn=playerCanMove(s);
  if(tab==='study'){
   if(studyAnalysisOnly)renderStudyAnalysis();else renderStudy();
  }else if(battleTabs.includes(tab)){
   el('toolbar').innerHTML=btn('undo','悔棋',!game?.moves.length)+btn('pass','虛手',!humanTurn||!!busy||!!pv)+btn('resign',tab==='pvp'&&playing?color(s.turn)+'方認輸':'認輸',!playing||!!busy)+(playing?btn('judge-end','判定勝負',!!busy||!!pv):'');
   if(tab==='battle')el('toolbar').insertAdjacentHTML('beforeend',btn('hint','建議選點',!playing||!!busy||!!pv,'primary')+(busy?btn('cancel','取消分析'):playing&&!humanTurn?btn('ai','AI 落子／重試'):'')+btn('ownership',showOwnership?'隱藏地盤':'顯示地盤',!a?.ownership));
   el('side').innerHTML=battlePanel(s,a);
  }else{
   el('toolbar').innerHTML=btn('first','⏮',!game||turn===0)+btn('prev','◀',!game||turn===0)+btn('next','▶',!game||turn===game.moves.length)+btn('last','⏭',!game||turn===game.moves.length)+btn('ownership',showOwnership?'隱藏地盤':'顯示地盤',!a?.ownership)+btn('clear-pv','停止預覽',!pv);
   el('side').innerHTML=reviewPanel(s,a);
  }
 }
 function setupForm(){
  const st=lib.settings;
  const opponent=tab==='pvp'?'':'<label>你的持棋<select name="player">'+opt([['B','執黑'],['W','執白'],['random','隨機']],'B')+'</select></label><label>對手棋力<select name="level">'+opt(LEVELS.map(v=>[v,labelLevel(v)]),st.level)+'</select></label>';
  return '<form data-form="new"><h2>建立新棋局</h2><label>棋盤<select name="size">'+opt([9,13,19].map(v=>[v,v+' 路']),st.size)+'</select></label><label>讓子<select name="handicap">'+opt([[0,'不讓子'],...[2,3,4,5,6,7,8,9].map(v=>[v,'讓 '+v+' 子'])],0)+'</select></label>'+opponent+'<label>貼目<input name="komi" type="number" min="-50" max="50" step=".5" value="'+st.komi+'" required></label><button class="primary" '+(!loaded?'disabled':'')+'>開始對局</button></form>';
 }
 function analysisPanel(a){if(!a)return '<p class="kg-muted">尚未分析此局面。</p>';return '<div class="kg-metrics"><div><small>黑方勝率</small><strong>'+(a.winrate*100).toFixed(1)+'%</strong></div><div><small>黑方目差</small><strong>'+(a.scoreLead>=0?'+':'')+a.scoreLead.toFixed(1)+'</strong></div></div><meter class="kg-win" min="0" max="1" value="'+a.winrate+'" aria-label="黑方勝率"></meter><p class="kg-muted">品質：'+E(qualityName[a.quality]||a.quality)+' ・ '+E(a.visits)+' 次造訪</p><div class="kg-candidates">'+a.candidates.map((c,i)=>'<button data-act="pv" data-i="'+i+'" title="預覽變化"><b class="kg-rank">'+(i+1)+'</b><strong>'+E(c.move)+'</strong><span>'+(c.winrate*100).toFixed(1)+'% ・ '+c.scoreLead.toFixed(1)+' 目</span><small>'+E(c.pv.slice(0,7).join(' → '))+'</small></button>').join('')+'</div>';}
 function battlePanel(s,a){let top=game?'<div class="kg-card"><h2>目前對局</h2><p>'+(tab==='pvp'?'同機雙人對戰':'你執'+color(game.player)+' ・ AI '+E(labelLevel(game.level)))+'</p><div class="kg-metrics"><div><small>黑提子</small><strong>'+s.captures.B+'</strong></div><div><small>白提子</small><strong>'+s.captures.W+'</strong></div></div><p>'+E(game.status==='finished'?result(game.result):game.status==='scoring'?'雙方虛手，請點選死子':tab==='pvp'?'輪到'+color(s.turn)+'方落子':busy||(s.turn===game.player?'輪到你落子':'輪到 AI'))+'</p>'+btn('tab-review','覆盤此局')+'</div>':'';
 if(game?.status==='scoring'){const v=score(s,game.komi,game.dead);top+='<div class="kg-card"><h2>終局計分</h2><p>點棋子標記／取消整串死子，再判定勝負。</p><div class="kg-metrics"><div><small>黑方（暫計）</small><strong>'+v.black+'</strong></div><div><small>白方（含貼目，暫計）</small><strong>'+v.white+'</strong></div></div><p>未計入雙方的空點 '+v.neutral+'</p><div class="kg-row">'+btn('judge-end','判定勝負',false,'primary')+btn('continue-game','返回對局')+(pendingEnd===game?btn('confirm-end','人工確認終局'):'')+'</div></div>';}
 return top+'<div class="kg-card">'+setupForm()+'</div>'+(tab==='pvp'?'':'<div class="kg-card"><h2>AI 建議</h2>'+analysisPanel(a)+(pv?btn('clear-pv','返回原局面'):'')+'</div>');}

 function newStudy(size=lib.settings.size){
  study=createGame({mode:'study',size,komi:lib.settings.komi,name:'擺譜'});
  studyTool='B';studyDirty=false;message('');scheduleStudy();
 }
 function stopStudy(){
  clearTimeout(studyTimer);studyController?.abort();studyController=undefined;
  studyHint=null;studyStatus='';
 }
 function scheduleStudy(){
  stopStudy();pv=null;
  if(liveSuggestions&&study.status==='playing'){
   studyStatus='分析即將開始…';
   const position=study;
   studyTimer=setTimeout(async()=>{
    const request=new AbortController();studyController=request;
    studyStatus='分析選點中…';renderStudyAnalysis();
    try{
     const analysis=await engine.analyze({game:{...position,analysis:{},branches:[]},kind:'analysis',quality:'fast'},request.signal);
     if(request.signal.aborted||tab!=='study')return;
     studyHint=analysis;studyStatus='';render(true);
    }catch(e){
     if(request.signal.aborted||tab!=='study')return;
     studyStatus='分析失敗：'+e.message;renderStudyAnalysis();
    }
   },300);
  }
  render();
 }
 function editStudy(position){
  if(position.moves.length>1000)throw Error('棋局已達 1000 手上限');
  study=position;studyDirty=true;message('');scheduleStudy();
 }
 function renderStudy(){
  const hasMoves=!!study.moves.length;
  const tools=[['B','放黑子'],['W','放白子'],['erase','移除棋子'],['play','交替記譜']];
  el('toolbar').innerHTML=btn('study-undo','收回一手',!hasMoves)+btn('study-pass','虛手',studyTool!=='play'||study.status!=='playing'||!!pv)+btn('clear-pv','停止預覽',!pv);
  el('side').innerHTML='<div class="kg-card"><h2>擺譜</h2><label>棋盤<select data-field="study-size">'+opt([9,13,19].map(v=>[v,v+' 路']),study.size)+'</select></label><label>先手<select data-field="study-first" '+(hasMoves?'disabled':'')+'>'+opt([['B','黑先'],['W','白先']],study.first)+'</select></label><label>貼目<input data-field="study-komi" type="number" min="-50" max="50" step=".5" value="'+study.komi+'" required></label><p>先放置起始棋子，再用「交替記譜」依序下子。</p><div class="kg-row">'+tools.map(([value,label])=>'<button type="button" data-act="study-tool" data-i="'+value+'" aria-pressed="'+(studyTool===value)+'" '+(hasMoves&&value!=='play'?'disabled':'')+'>'+label+'</button>').join('')+'</div><div class="kg-row">'+btn('study-new','新擺譜')+btn('study-save','儲存棋譜',!loaded,'primary')+'</div></div><div class="kg-card"><h2>AI 即時選點</h2><button type="button" data-act="study-live" aria-pressed="'+liveSuggestions+'">'+(liveSuggestions?'暫停即時建議':'開啟即時建議')+'</button><div data-el="study-analysis"></div></div>';
  renderStudyAnalysis();
 }
 function renderStudyAnalysis(){
  el('study-analysis').innerHTML=(studyStatus?'<p class="kg-muted" role="status">'+E(studyStatus)+'</p>':'')+(studyHint?analysisPanel(studyHint):!studyStatus&&study.status!=='playing'?'<p class="kg-muted">雙方已虛手，收回一手可繼續試走。</p>':'')+(pv?btn('clear-pv','返回原局面'):'');
 }
 function reviewPanel(s,a){if(!game)return '<div class="kg-card"><h2>選擇棋譜</h2><p>先建立對局或從棋譜庫開啟一局。</p>'+btn('tab-records','前往棋譜庫')+'</div>';
 const entries=Object.keys(game.analysis).length,points=game.moves.map((_,i)=>({i:i+1,loss:lossAt(game,i+1)})).filter(x=>x.loss).sort((a,b)=>b.loss.points-a.loss.points).slice(0,8);
 const coords=Object.entries(game.analysis).sort((a,b)=>+a[0]-+b[0]).map(([k,v])=>[+k/Math.max(1,game.moves.length)*300,90-80*v.winrate]);const graph=coords.length?'<svg viewBox="0 0 300 100" aria-label="黑方勝率圖" class="kg-chart"><path d="M0 50 H300" stroke="#aab0a8" stroke-dasharray="4 4"/><polyline points="'+coords.map(x=>x.join(',')).join(' ')+'" fill="none" stroke="#317968" stroke-width="2"/>'+coords.map(([x,y])=>'<circle cx="'+x+'" cy="'+y+'" r="2.5" fill="#317968"/>').join('')+'</svg>':'';
 return '<div class="kg-card"><h2>覆盤進度</h2><p>第 '+turn+' / '+game.moves.length+' 手 ・ 已分析 '+entries+' 個局面</p><input data-field="turn" type="range" min="0" max="'+game.moves.length+'" value="'+turn+'">'+(busy?'<p>'+E(progress||busy)+'</p>'+btn('cancel','取消分析'):btn('analyze-one','分析本手',!!branch||s.passes>=2,'primary')+btn('analyze-all','分析全局'))+graph+'</div><div class="kg-card"><h2>局面分析</h2>'+analysisPanel(a)+'</div><div class="kg-card"><h2>變化推演</h2>'+(branch?'<p>自第 '+branch.from+' 手起，已試走 '+branch.moves.length+' 手。</p>'+btn('branch-pass','變化虛手')+btn('branch-undo','退一步',!branch.moves.length)+btn('branch-save','儲存變化',!branch.moves.length)+btn('branch-end','結束變化'):btn('branch-start','自由試走',!!busy||s.passes>=2))+game.branches.map((b,i)=>'<div class="kg-listline"><button data-act="branch-open" data-i="'+i+'">'+E(b.name)+'（'+b.moves.length+' 手）</button><button data-act="branch-delete" data-i="'+i+'">刪除</button></div>').join('')+'</div><div class="kg-card"><h2>目差損失較大手</h2>'+(!points.length?'<p class="kg-muted">需要相鄰兩個局面分析。</p>':points.map(x=>'<button class="kg-loss" data-act="jump" data-i="'+x.i+'">第 '+x.i+' 手 ・ '+color(game.moves[x.i-1][0])+'方 ・ 約 '+x.loss.points.toFixed(1)+' 目</button>').join(''))+'</div>';}
 function renderWide(){
 if(tab==='records'){const rows=lib.games.filter(g=>!filter||[g.name,g.createdAt,recordMode(g),g.result].join(' ').toLowerCase().includes(filter.toLowerCase())).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));el('wide').innerHTML='<div class="kg-card"><h2>本機棋譜庫</h2><div class="kg-row"><input data-field="filter" type="search" placeholder="搜尋名稱、日期或棋力" value="'+E(filter)+'">'+btn('import','匯入 SGF')+btn('backup','備份 JSON')+btn('restore','還原 JSON')+'</div><p class="kg-muted">'+rows.length+' / '+lib.games.length+' 局</p><div class="kg-records">'+rows.map(g=>'<article><div><strong>'+E(g.name)+'</strong><p>'+g.size+' 路 ・ '+g.moves.length+' 手 ・ '+E(result(g.result))+' ・ '+E(recordMode(g))+(g.handicap?' ・ 讓 '+g.handicap+' 子':'')+' ・ '+E(g.updatedAt.slice(0,10))+'</p></div><div class="kg-row"><button data-act="open-review" data-id="'+g.id+'">覆盤</button>'+(modeOf(g)==='study'?'<button data-act="study-open" data-id="'+g.id+'">繼續擺譜</button>':inPlay(g)?'<button data-act="resume" data-id="'+g.id+'">續局</button>':'')+'<button data-act="rename" data-id="'+g.id+'">改名</button><button data-act="export" data-id="'+g.id+'">SGF</button><button data-act="delete" data-id="'+g.id+'">刪除</button></div></article>').join('')+'</div></div>';}
 else{el('wide').innerHTML='<div class="kg-card"><h2>引擎與資源設定</h2><p>使用 CPU Eigen，不要求獨立顯示卡或 OpenCL。棋力模式使用 Human SL，最強模式使用主模型。</p><label>分析品質<select data-field="quality">'+opt(Object.entries(qualityName).map(([v,t])=>[v,t+'（'+({fast:8,standard:32,deep:96}[v])+' 次造訪）']),lib.settings.quality)+'</select></label><div class="kg-row">'+btn('status','重新檢查')+btn('engine-test','實際分析測試',!!busy,'primary')+(busy?btn('cancel','取消'):'')+'</div><p>'+E(status?.ready?'主引擎檔案已就緒':'主引擎尚未就緒')+' ・ '+E(status?.humanReady?'Human SL 檔案已就緒':'Human SL 檔案未找到')+'</p><dl>'+Object.entries(status?.files||{}).map(([k,v])=>'<dt>'+E(k)+' '+(v.exists?'✓':'缺少')+'</dt><dd>'+E(v.path)+'</dd>').join('')+'</dl><p class="kg-muted">初次配置請參照 KataGo 的 runtime/README.md。路徑與模型設定由本機服務管理。提高造訪量會增加等待時間。</p></div>';}
 }
 function onPoint(p){
  if(busy||pv)return;
  try{
   if(tab==='study'){
    editStudy(studyTool==='play'?appendMove(study,p):editSetup(study,studyTool,p));
   }else if(game&&battleTabs.includes(tab)){
    const state=replay(game);
    if(game.status==='scoring'){update({...game,dead:toggleDead(state,game.dead,p)});message('');render();return;}
    if(playerCanMove(state))play(p);
   }else if(tab==='review'&&branch){const s=currentState();if(s.passes>=2)throw Error('變化已雙方虛手');move(s,p);branch.moves.push([s.turn,p]);render();}
  }catch(e){message(e.message);}
 }
 function play(p){hint=null;pv=null;update(appendMove(game,p));message('');render();if(game.status==='playing')runAI();}
 function decideResult(confirmUncertain=false){
  const verdict=judgeEnd(game,{confirmUncertain});
  if(verdict.finished){
   update(verdict.finished);
   hint=null;pendingEnd=null;
   const {black,white,result:outcome}=verdict.totals;
   const removed=verdict.automaticDead.length;
   message('對局結束，'+result(outcome)+'。黑方 '+black+'，白方（含貼目）'+white+'。'+(removed?'已自動排除 '+removed+' 顆死子。':''));
   render();return;
  }
  let notice;
  if(verdict.remaining.length){
   const points=verdict.remaining.slice(0,8).map(p=>toGtp(p,game.size)).join('、');
   notice='盤面仍有可能改變地盤的官子（'+points+(verdict.remaining.length>8?'等 '+verdict.remaining.length+' 點':'')+'），請繼續對局。';
   pendingEnd=null;
  }else{
   notice=game.status==='scoring'
    ?'盤面可能仍有官子，或有棋塊的死活、雙活待確認。請返回對局，或在確認死子與剩餘落點後選擇「人工確認終局」。'
    :'盤面可能仍有官子，或有棋塊的死活待確認。請繼續對局，或在雙方虛手後標記死子再判定。';
   pendingEnd=game;
  }
  message(notice);render();window.alert(notice);
 }
 async function runAI(){if(tab!=='battle'||!game||modeOf(game)!=='ai'||game.status!=='playing'||replay(game).turn===game.player||busy)return;const j=newJob('AI 思考中'),g=game;try{const r=await engine.analyze({game:{...g,analysis:{},branches:[]},kind:'opponent',quality:lib.settings.quality},j.signal);if(!valid(j)||game.id!==g.id||game.moves.length!==g.moves.length)return;hint=null;update(appendMove(game,r.point));done(j,'AI '+(r.point===null?'虛手':'落子 '+toGtp(r.point,g.size)));}catch(e){done(j,'AI 未能落子：'+e.message+'；可重試。');}}
 async function suggest(){if(!game||busy)return;const j=newJob('分析建議選點');try{const a=await engine.analyze({game:{...game,analysis:{},branches:[]},kind:'analysis',quality:lib.settings.quality},j.signal);if(!valid(j))return;hint=a;done(j,'分析完成');}catch(e){done(j,'分析失敗：'+e.message);}}
 async function analyzeReview(all){if(!game||busy||branch)return;const j=newJob('覆盤分析'),gid=game.id;const turns=all?Array.from({length:game.moves.length+1},(_,i)=>i):[turn];let count=0;try{for(const t of turns){if(!valid(j))return;if(replay(game,t).passes>=2)continue;if(all&&game.analysis[t]?.quality===lib.settings.quality)continue;progress='分析第 '+t+' / '+game.moves.length+' 手';render();const a=await engine.analyze({game:{...game,analysis:{},branches:[]},turn:t,kind:'analysis',quality:lib.settings.quality},j.signal);if(!valid(j)||game.id!==gid)return;update({...game,analysis:{...game.analysis,[t]:a}});count++;render();}done(j,'覆盤完成：新增 '+count+' 個局面');}catch(e){done(j,'覆盤停止：'+e.message);}}
 function selectTab(t){
  cancel('');stopStudy();pv=null;branch=null;hint=null;tab=t;message('');
  if(t==='study'){
   if(!study)newStudy();else scheduleStudy();
   return;
  }
  if(t==='review')turn=game?.moves.length||0;
  if(battleTabs.includes(t)&&(!game||modeOf(game)==='study'||battleTab(game)!==t)){
   game=lib.games.find(g=>modeOf(g)!=='study'&&battleTab(g)===t&&inPlay(g))??null;
  }
  render();
  if(t==='battle')runAI();
 }
 function jump(t){turn=Math.max(0,Math.min(game.moves.length,t));branch=null;pv=null;render();}
 function download(name,content,type){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);}
 async function act(b){const a=b.dataset.act,i=Number(b.dataset.i),g=lib.games.find(g=>g.id===b.dataset.id);try{
 if(a.startsWith('tab-'))return selectTab(a.slice(4));switch(a){
 case 'cancel':cancel();render();break;case 'ai':runAI();break;case 'hint':suggest();break;case 'ownership':showOwnership=!showOwnership;render();break;
 case 'pass':if(game&&playerCanMove(replay(game))&&!busy&&!pv)play(null);break;
 case 'resign':{const side=tab==='pvp'?replay(game).turn:game.player;if(confirm('確定由'+color(side)+'方認輸？')){cancel('');update(resign(game,side));hint=null;render();}break;}
 case 'undo':if(game?.moves.length){cancel('');hint=null;pv=null;update(undo(game,tab==='battle'));render();runAI();}break;
 case 'judge-end':decideResult();break;
 case 'confirm-end':if(pendingEnd===game&&confirm('已確認死子、雙活與剩餘落點，並同意依目前盤面結算？'))decideResult(true);break;
 case 'continue-game':if(game?.status==='scoring'){hint=null;pv=null;pendingEnd=null;update(undo(undo(game,false),false));message('');render();runAI();}break;
 case 'clear-pv':pv=null;render();break;case 'pv':{const x=currentAnalysis()?.candidates[i];if(x){const size=(tab==='study'?study:game).size;pv=x.pv.map(p=>fromGtp(p,size));render();}break;}
 case 'study-tool':studyTool=b.dataset.i;pv=null;render();break;
 case 'study-pass':editStudy(appendMove(study,null));break;
 case 'study-undo':editStudy(undo(study,false));break;
 case 'study-live':liveSuggestions=!liveSuggestions;scheduleStudy();break;
 case 'study-new':if(!studyDirty||confirm('捨棄未儲存的擺譜變更？'))newStudy(study.size);break;
 case 'study-save':{
  const saved=storeGame(study);study=saved;studyDirty=false;
  await saveQueue;
  if(saveFailed)studyDirty=true;
  else if(study===saved&&tab==='study')message('已儲存至棋譜庫。');
  break;
 }
 case 'study-open':if(g&&(!studyDirty||study?.id===g.id||confirm('捨棄未儲存的擺譜變更？'))){if(study?.id!==g.id){study=g;studyDirty=false;studyTool=g.moves.length?'play':'B';}selectTab('study');}break;
 case 'first':jump(0);break;case 'prev':jump(turn-1);break;case 'next':jump(turn+1);break;case 'last':jump(game.moves.length);break;case 'jump':jump(i);break;
 case 'analyze-one':analyzeReview(false);break;case 'analyze-all':analyzeReview(true);break;
 case 'branch-start':if(busy)return;pv=null;branch={from:turn,moves:[]};render();break;
 case 'branch-pass':{if(!branch)return;const s=currentState();if(s.passes>=2)throw Error('變化已終局');branch.moves.push([s.turn,null]);render();break;}
 case 'branch-undo':branch.moves.pop();render();break;case 'branch-end':branch=null;render();break;
 case 'branch-save':{const name=prompt('變化名稱','變化 '+(game.branches.length+1));if(name!==null){update({...game,branches:[...game.branches,{...branch,name:name.slice(0,120)}]});branch=null;render();}break;}
 case 'branch-open':cancel('');pv=null;branch=structuredClone(game.branches[i]);turn=branch.from;render();break;
 case 'branch-delete':if(confirm('刪除此變化？')){update({...game,branches:game.branches.filter((_,k)=>k!==i)});branch=null;render();}break;
 case 'resume':case 'open-review':if(g){game=g;selectTab(a==='resume'?battleTab(g):'review');}break;
 case 'rename':{if(!g)break;const n=prompt('棋譜名稱',g.name);if(n?.trim()){const x={...g,name:n.trim().slice(0,120)};lib.games=lib.games.map(v=>v.id===g.id?x:v);if(game?.id===g.id)game=x;if(study?.id===g.id)study={...study,name:x.name};persist();render();}break;}
 case 'delete':if(g&&confirm('確定刪除棋譜？')){if(game?.id===g.id)game=null;if(study?.id===g.id){study=null;studyDirty=false;}lib.games=lib.games.filter(v=>v.id!==g.id);persist();render();}break;
 case 'export':if(g)download(g.name.replace(/[\\/:*?"<>|]/g,'_')+'.sgf',exportSgf(g),'application/x-go-sgf');break;
 case 'import':el('sgf-file').click();break;case 'backup':download('katago-go-backup.json',JSON.stringify(lib,null,2),'application/json');break;case 'restore':el('backup-file').click();break;
 case 'status':checkStatus();break;case 'engine-test':{const j=newJob('引擎實測中');try{const r=await engine.analyze({game:createGame({size:9}),kind:'analysis',quality:'fast'},j.signal);done(j,'實測成功：'+r.candidates.length+' 個候選點，黑勝率 '+(100*r.winrate).toFixed(1)+'%');}catch(e){done(j,'實測失敗：'+e.message);}checkStatus();break;}
 }}catch(e){message(e.message);}}
 function click(e){const b=e.target.closest('button[data-act]');if(b&&root.contains(b)&&!b.disabled)act(b);}
 function submit(e){
  if(e.target.dataset.form!=='new')return;e.preventDefault();if(!loaded)return;
  try{
   const d=new FormData(e.target),mode=tab==='pvp'?'pvp':'ai';
   const player=d.get('player')??'B',size=Number(d.get('size')),komi=Number(d.get('komi'));
   const level=d.get('level')??lib.settings.level,handicap=Number(d.get('handicap'));
   const next=createGame({size,komi,level,handicap,mode,name:mode==='pvp'?'雙人對局':'',player:player==='random'?(Math.random()<.5?'B':'W'):player});
   cancel('');lib.settings={...lib.settings,size,level,komi:handicap?lib.settings.komi:komi};hint=null;pv=null;update(next);turn=0;message('');render();runAI();
  }catch(e){message(e.message);}
 }
 async function change(e){
  const field=e.target, f=field.dataset.field,k=field.dataset.el;
  if(field.name==='handicap'&&field.form?.dataset.form==='new')field.form.elements.komi.value=Number(field.value)?0.5:lib.settings.komi;
  if(f==='quality'&&loaded){lib.settings.quality=field.value;persist();render();}
  if(f==='turn'&&game)jump(Number(field.value));
  if(f==='study-size'){
   if(studyDirty&&!confirm('切換棋盤會捨棄未儲存的擺譜變更。繼續？'))field.value=study.size;
   else newStudy(Number(field.value));
  }
  if(f==='study-first')editStudy({...study,first:field.value,analysis:{},branches:[]});
  if(f==='study-komi'){
   if(!field.reportValidity()){field.value=study.komi;return;}
   editStudy({...study,komi:field.valueAsNumber,analysis:{}});
  }
  if(k==='sgf-file'||k==='backup-file'){const file=field.files[0];field.value='';if(!file)return;try{if(!loaded)throw Error('資料尚未載入');if(file.size>32*1024*1024)throw Error('檔案過大');const t=await file.text();if(closed)return;if(k==='sgf-file'){const g=importSgf(t);update(g);message('SGF 匯入成功（非支援的註解及標記不保留）');render();}else{const d=validateLibrary(JSON.parse(t));if(confirm('還原將取代全部本機棋譜與設定，建議先備份。繼續？')){cancel('');lib={...d,revision};game=null;study=null;studyDirty=false;persist();message('已提交還原');render();}}}catch(e){message('匯入失敗：'+e.message);}}
 }
 function input(e){if(e.target.dataset.field==='filter'){filter=e.target.value;const pos=e.target.selectionStart;renderWide();const x=root.querySelector('[data-field="filter"]');x.focus();try{x.setSelectionRange(pos,pos);}catch{}}}
 root.addEventListener('click',click);root.addEventListener('submit',submit);root.addEventListener('change',change);root.addEventListener('input',input);render();
 const ready=storage.load().then(d=>{if(closed)return;lib=validateLibrary(d);revision=lib.revision;loaded=true;game=lib.games.filter(g=>modeOf(g)!=='study'&&inPlay(g)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0]??null;message('');if(tab==='battle'&&game)selectTab(battleTab(game));else render();checkStatus();}).catch(e=>{message('載入資料失敗：'+e.message);});
 return {ready,unmount(){if(!closed){cancel('');stopStudy();closed=true;board.destroy();root.removeEventListener('click',click);root.removeEventListener('submit',submit);root.removeEventListener('change',change);root.removeEventListener('input',input);root.remove();}return saveQueue;}};
}
