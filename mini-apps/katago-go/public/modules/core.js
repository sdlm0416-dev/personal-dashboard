// Chinese-style area scoring. Coordinates are zero-based, row-major from top-left.
export const SIZES=[9,13,19];
export const COLS='ABCDEFGHJKLMNOPQRST';
export const other=c=>c==='B'?'W':'B';
export const LEVELS=[...Array.from({length:20},(_,i)=>'rank_'+(20-i)+'k'),...Array.from({length:9},(_,i)=>'rank_'+(i+1)+'d'),'strong'];
export const labelLevel=v=>v==='strong'?'最強（主模型）':(/^rank_(\d+)([kd])$/.test(v)?v.match(/^rank_(\d+)([kd])$/).slice(1).map((x,i)=>i?x==='k'?' 級':' 段':x).join(''):v);
export const toGtp=(p,n)=>p===null?'pass':COLS[p%n]+(n-Math.floor(p/n));
export function fromGtp(s,n){
 if(typeof s!=='string')throw Error('無效座標');
 if(s.toLowerCase()==='pass')return null;
 const m=/^([A-HJ-T])([1-9]\d?)$/i.exec(s); if(!m)throw Error('無效座標 '+s);
 const x=COLS.indexOf(m[1].toUpperCase()),y=n-Number(m[2]);
 if(x<0||x>=n||y<0||y>=n)throw Error('座標超出棋盤');
 return y*n+x;
}
export function neighbors(p,n){
 const x=p%n,y=Math.floor(p/n),a=[];
 if(x>0)a.push(p-1);if(x<n-1)a.push(p+1);if(y>0)a.push(p-n);if(y<n-1)a.push(p+n);return a;
}
export function group(board,p,n){
 const color=board[p]; if(!color)return {stones:[],liberties:[]};
 const seen=new Set([p]),libs=new Set(),stack=[p];
 while(stack.length){for(const q of neighbors(stack.pop(),n)){if(board[q]===null)libs.add(q);else if(board[q]===color&&!seen.has(q)){seen.add(q);stack.push(q);}}}
 return {stones:[...seen],liberties:[...libs]};
}
const hash=b=>b.map(x=>x||'.').join('');
function validatePoint(p,n){if(!Number.isInteger(p)||p<0||p>=n*n)throw Error('落點超出棋盤');}
export function initialState(n,setup=[],first='B'){
 if(!SIZES.includes(n)||!['B','W'].includes(first))throw Error('不支援的棋盤或先手');
 const board=Array(n*n).fill(null);
 for(const [c,p] of setup){validatePoint(p,n);if(!['B','W'].includes(c)||board[p])throw Error('無效的起始棋子');board[p]=c;}
 for(let i=0;i<board.length;i++)if(board[i]&&!group(board,i,n).liberties.length)throw Error('起始棋子無氣');
 return {n,board,turn:first,history:[hash(board)],captures:{B:0,W:0},passes:0,last:null,number:0};
}
export function handicapSetup(size, count) {
 if (!SIZES.includes(size) || !Number.isInteger(count) || count < 0 || count === 1 || count > 9) {
  throw Error('讓子數須為 0 或 2 至 9');
 }
 if (count === 0) return [];
 const low = size === 9 ? 2 : 3;
 const high = size - low - 1;
 const middle = (size - 1) / 2;
 const corners = [[high, low], [low, high], [high, high], [low, low]];
 const sides = [[low, middle], [high, middle], [middle, low], [middle, high]];
 const points = count <= 4 ? corners.slice(0, count) : [...corners, ...sides.slice(0, count >= 8 ? 4 : count >= 6 ? 2 : 0)];
 if (count >= 5 && count % 2 === 1) points.push([middle, middle]);
 return points.map(([x, y]) => ['B', y * size + x]);
}
export function move(state,p,color=state.turn){
 if(color!==state.turn)throw Error('尚未輪到該方');
 const n=state.n,b=state.board.slice(); let caps=0;
 if(p!==null){validatePoint(p,n);if(b[p])throw Error('此處已有棋子');b[p]=color;
 for(const q of neighbors(p,n))if(b[q]===other(color)){
  const g=group(b,q,n);if(!g.liberties.length){for(const k of g.stones)b[k]=null;caps+=g.stones.length;}
 }
 if(!group(b,p,n).liberties.length)throw Error('禁入點：自殺手');
 if(state.history.includes(hash(b)))throw Error('劫爭：不得重複局面（盤面全局同形）');
 }
 return {...state,board:b,turn:other(color),history:[...state.history,hash(b)],captures:{...state.captures,[color]:state.captures[color]+caps},passes:p===null?state.passes+1:0,last:p,number:state.number+1};
}
export function replay(game, upto=game.moves.length){
 let s=initialState(game.size,game.setup||[],game.first||'B');
 for(const [c,p] of game.moves.slice(0,upto)){if(s.passes>=2)throw Error('雙方虛手後不得繼續落子');s=move(s,p,c);}return s;
}
export function legal(state,p){try{move(state,p);return true;}catch{return false;}}
function withoutDead(state, dead) {
 const board=state.board.slice();
 for(const p of dead){validatePoint(p,state.n);board[p]=null;}
 return board;
}
function emptyRegions(board,n){
 const visited=new Set(),regions=[];
 for(let p=0;p<board.length;p++){
  if(board[p]||visited.has(p))continue;
  const stack=[p],points=[],border=new Set();
  visited.add(p);
  while(stack.length){
   const k=stack.pop();points.push(k);
   for(const q of neighbors(k,n)){
    if(board[q])border.add(q);
    else if(!visited.has(q)){visited.add(q);stack.push(q);}
   }
  }
  regions.push({points,border,colors:new Set([...border].map(q=>board[q]))});
 }
 return regions;
}
export function score(state,komi,dead=[]){
 const board=withoutDead(state,dead);
 let black=board.filter(c=>c==='B').length,white=komi+board.filter(c=>c==='W').length,neutral=0;
 for(const {points,colors} of emptyRegions(board,state.n)){
  if(colors.size===1&&colors.has('B'))black+=points.length;
  else if(colors.size===1&&colors.has('W'))white+=points.length;
  else neutral+=points.length;
 }
 return {black,white,neutral,result:black===white?'0':(black>white?'B+':'W+')+Math.abs(black-white)};
}
function passAliveRegions(board,n,regions){
 const chains=[],chainAt=new Map();
 for(let p=0;p<board.length;p++){
  if(!board[p]||chainAt.has(p))continue;
  const chain=group(board,p,n);
  chain.liberties=new Set(chain.liberties);
  chains.push(chain);
  for(const stone of chain.stones)chainAt.set(stone,chain);
 }
 // Benson-style pruning: every remaining chain needs two independent vital regions.
 let eligible=regions.filter(r=>r.colors.size===1).map(region=>{
  const boundary=new Set([...region.border].map(p=>chainAt.get(p)));
  const vitalTo=[...boundary].filter(chain=>region.points.every(p=>chain.liberties.has(p)));
  return {region,boundary,vitalTo};
 });
 let survivors=chains;
 while(true){
  const next=survivors.filter(chain=>eligible.filter(r=>r.vitalTo.includes(chain)).length>=2);
  if(next.length===survivors.length)break;
  const alive=new Set(next);
  eligible=eligible.filter(r=>[...r.boundary].every(chain=>alive.has(chain)));
  survivors=next;
 }
 return {safe:new Set(eligible.filter(r=>r.vitalTo.length).map(r=>r.region)),aliveStones:new Set(survivors.flatMap(chain=>chain.stones))};
}
function enclosedDead(board,n,aliveStones){
 const walls=board.map((stone,p)=>aliveStones.has(p)?stone:null);
 const dead=[];
 for(const {points,colors} of emptyRegions(walls,n)){
  if(colors.size!==1)continue;
  const [owner]=colors;
  const opponents=points.filter(p=>board[p]===other(owner));
  // A pocket touching the live wall at every point leaves invaders no possible eye.
  if(opponents.length&&points.every(p=>neighbors(p,n).some(q=>walls[q]===owner)))dead.push(...opponents);
 }
 return dead;
}
export function inspectEnd(state,dead=[]){
 const board=withoutDead(state,dead),n=state.n,automaticDead=[];
 let regions=emptyRegions(board,n),life=passAliveRegions(board,n,regions);
 for(let captured=enclosedDead(board,n,life.aliveStones);captured.length;captured=enclosedDead(board,n,life.aliveStones)){
  for(const p of captured)board[p]=null;
  automaticDead.push(...captured);
  regions=emptyRegions(board,n);
  life=passAliveRegions(board,n,regions);
 }
 const {safe,aliveStones}=life;
 const legalBoard={...state,board};
 const remaining=[];
 let uncertain=board.some((stone,p)=>stone&&!aliveStones.has(p));
 for(const region of regions){
  if(safe.has(region))continue;
  const settledBoundary=[...region.border].every(p=>aliveStones.has(p));
  if(region.colors.size===2){
   const openPoints=region.points.filter(p=>{
    const liveNeighbors=new Set(neighbors(p,n).filter(q=>aliveStones.has(q)).map(q=>board[q]));
    return liveNeighbors.size<2;
   });
   // Points bordered directly by both live colors cannot become territory.
   if(settledBoundary){
    if(!openPoints.length)continue;
    remaining.push(...openPoints.filter(p=>['B','W'].some(turn=>legal({...legalBoard,turn},p))));
   }
  }else if(region.colors.size===1&&settledBoundary&&region.points.every(p=>neighbors(p,n).some(q=>aliveStones.has(q)))){
   continue;
  }
  uncertain=true;
 }
 return {remaining:remaining.sort((a,b)=>a-b),uncertain,automaticDead:automaticDead.sort((a,b)=>a-b)};
}
export function toggleDead(state,dead,p){
 const stones=group(state.board,p,state.n).stones, set=new Set(dead);
 if(!stones.length)return [...set];const remove=stones.every(q=>set.has(q));
 for(const q of stones)remove?set.delete(q):set.add(q);return [...set];
}
export function createGame({size=19,komi=7.5,player='B',level='rank_10k',name='',setup=[],first='B',mode='ai',handicap=0}={}){
 if(!SIZES.includes(size)||!Number.isFinite(komi)||Math.abs(komi)>50||!Number.isInteger(komi*2)||!['B','W'].includes(player)||!LEVELS.includes(level))throw Error('新棋局設定無效');
 if (!['ai','pvp','study'].includes(mode)) throw Error('不支援的棋局模式');
 if (handicap !== 0) {
  setup = handicapSetup(size, handicap);
  first = 'W';
 }
 initialState(size,setup,first);
 const now=new Date().toISOString();return {id:globalThis.crypto.randomUUID(),name:name.trim().slice(0,120)||'圍棋對局',size,komi,rules:'chinese',player,level,setup,first,moves:[],status:'playing',result:null,dead:[],createdAt:now,updatedAt:now,analysis:{},branches:[],...(mode==='ai'?{}:{mode}),...(handicap?{handicap}:{})};
}
export function editSetup(game, tool, point) {
 if (game.mode !== 'study' || game.moves.length || !['B','W','erase'].includes(tool)) throw Error('只能在開始記譜前編輯起始棋子');
 validatePoint(point, game.size);
 const setup = game.setup.filter(([, p]) => p !== point);
 if (tool !== 'erase') setup.push([tool, point]);
 initialState(game.size, setup, game.first);
 return {...game, setup, handicap:undefined, analysis:{}, branches:[]};
}
export function appendMove(game,p){
 if(game.status!=='playing')throw Error('此棋局已進入終局');
 const s=replay(game),next=move(s,p); const moves=[...game.moves,[s.turn,p]];
 return {...game,moves,status:next.passes>=2?'scoring':'playing',analysis:{},dead:[],updatedAt:new Date().toISOString()};
}
export function undo(game,round=true){
 let moves=game.moves.slice(); if(!moves.length)return game;
 moves.pop();
 if(round&&moves.length){const s=replay({...game,moves});if(s.turn!==game.player)moves.pop();}
 return {...game,moves,status:'playing',result:null,dead:[],analysis:{},branches:game.branches.filter(b=>b.from<=moves.length),updatedAt:new Date().toISOString()};
}
export function judgeEnd(game,{confirmUncertain=false}={}){
 if(!['playing','scoring'].includes(game.status))throw Error('棋局已終止');
 const state=replay(game),check=inspectEnd(state,game.dead);
 if(check.remaining.length||check.uncertain&&!(confirmUncertain&&game.status==='scoring'))return {...check,finished:null};
 const dead=[...new Set([...game.dead,...check.automaticDead])].sort((a,b)=>a-b);
 const totals=score(state,game.komi,dead);
 return {...check,totals,finished:scoreResult({...game,dead},totals.result)};
}
const scoreResult=(game,result)=>({...game,status:'finished',result,updatedAt:new Date().toISOString()});
export function finalize(game){if(game.status!=='scoring')throw Error('尚未終局');return scoreResult(game,score(replay(game),game.komi,game.dead).result);}
export function resign(game,color=game.player){if(game.status!=='playing')throw Error('棋局已終止');return {...game,status:'finished',result:other(color)+'+R',updatedAt:new Date().toISOString()};}
export function pickHuman(policy,state,random=Math.random){
 if(!Array.isArray(policy)||policy.length!==state.n*state.n+1)throw Error('Human SL 模型未回傳有效棋力分布');
 const a=[];let sum=0;
 for(let i=0;i<policy.length;i++){const p=i===state.n*state.n?null:i,w=policy[i];if(Number.isFinite(w)&&w>0&&legal(state,p)){sum+=w;a.push([p,w]);}}
 if(!sum)throw Error('Human SL 無合法候選');
 let r=random()*sum;for(const [p,w] of a){r-=w;if(r<0)return p;}return a.at(-1)[0];
}
export function pickStrong(infos,state){
 for(const x of [...infos].sort((a,b)=>a.order-b.order)){try{const p=fromGtp(x.move,state.n);if(legal(state,p))return p;}catch{}}
 throw Error('AI 未回傳合法落點');
}
export function lossAt(game,turn){
 if(turn<1)return null;const a=game.analysis[turn-1],b=game.analysis[turn];if(!a||!b)return null;
 const sign=game.moves[turn-1][0]==='B'?1:-1;
 return {points:Math.max(0,sign*(a.scoreLead-b.scoreLead)),winrate:Math.max(0,sign*(a.winrate-b.winrate))*100};
}
export function validateGame(g){
 if(!g||typeof g!=='object'||typeof g.id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(g.id)||typeof g.name!=='string'||g.name.length>120||!SIZES.includes(g.size)||g.rules!=='chinese'||!Number.isFinite(g.komi)||Math.abs(g.komi)>50||!Number.isInteger(g.komi*2)||!['B','W'].includes(g.player)||!LEVELS.includes(g.level)||!['B','W'].includes(g.first)||!['playing','scoring','finished'].includes(g.status)||!Array.isArray(g.setup)||g.setup.length>g.size*g.size||!Array.isArray(g.moves)||g.moves.length>1000||!Array.isArray(g.dead)||!Array.isArray(g.branches)||g.branches.length>100||!g.analysis||typeof g.analysis!=='object'||Array.isArray(g.analysis)||!Number.isFinite(Date.parse(g.createdAt))||!Number.isFinite(Date.parse(g.updatedAt)))throw Error('棋局資料格式無效');
 if (g.mode !== undefined && !['ai','pvp','study'].includes(g.mode)) throw Error('棋局模式無效');
 if (g.handicap !== undefined && (!Number.isInteger(g.handicap) || g.handicap < 2 || g.handicap > 9 || g.setup.length !== g.handicap || g.setup.some(([c]) => c !== 'B'))) throw Error('讓子與起始棋子不符');
 const s=replay(g);
 if(g.status==='scoring'&&s.passes!==2||g.status==='playing'&&s.passes>=2||g.status==='finished'&&typeof g.result!=='string')throw Error('棋局狀態不一致');
 for(const p of g.dead){validatePoint(p,g.size);if(!s.board[p])throw Error('死子標記無效');}
 for(const br of g.branches){if(!br||typeof br.name!=='string'||!Number.isInteger(br.from)||br.from<0||br.from>g.moves.length||!Array.isArray(br.moves)||br.moves.length>1000)throw Error('變化資料無效');replay({...g,moves:[...g.moves.slice(0,br.from),...br.moves]});}
 for(const [k,v] of Object.entries(g.analysis)){if(!/^\d+$/.test(k)||Number(k)>g.moves.length||!v||!Number.isFinite(v.winrate)||v.winrate<0||v.winrate>1||!Number.isFinite(v.scoreLead)||!Array.isArray(v.candidates)||v.candidates.length>10||v.ownership&&(!Array.isArray(v.ownership)||v.ownership.length!==g.size*g.size||v.ownership.some(n=>!Number.isFinite(n)||Math.abs(n)>1.01)))throw Error('分析資料無效');for(const m of v.candidates){if(!m||typeof m.move!=='string'||!Number.isFinite(m.winrate)||!Number.isFinite(m.scoreLead)||!Array.isArray(m.pv)||m.pv.length>32)throw Error('推薦資料無效');fromGtp(m.move,g.size);m.pv.forEach(p=>fromGtp(p,g.size));}}
 return g;
}
export function emptyLibrary(){return {schemaVersion:1,revision:0,games:[],settings:{quality:'fast',size:19,komi:7.5,level:'rank_10k'}};}
export function validateLibrary(d){
 if(!d||d.schemaVersion!==1||!Number.isInteger(d.revision)||d.revision<0||!Array.isArray(d.games)||d.games.length>500||!d.settings||!['fast','standard','deep'].includes(d.settings.quality)||!SIZES.includes(d.settings.size)||!Number.isFinite(d.settings.komi)||Math.abs(d.settings.komi)>50||!Number.isInteger(d.settings.komi*2)||!LEVELS.includes(d.settings.level))throw Error('不支援或損毀的資料格式');
 const ids=new Set();for(const g of d.games){validateGame(g);if(ids.has(g.id))throw Error('棋局識別重複');ids.add(g.id);}return d;
}
