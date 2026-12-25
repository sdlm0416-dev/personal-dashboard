import {createGame,replay,validateGame} from './core.js';
const coord=(p,n)=>p===null?'':String.fromCharCode(97+p%n,97+Math.floor(p/n));
function point(s,n){if(s===''||(s==='tt'&&n<=19))return null;if(!/^[a-s]{2}$/.test(s))throw Error('SGF 座標錯誤');const x=s.charCodeAt(0)-97,y=s.charCodeAt(1)-97;if(x>=n||y>=n)throw Error('SGF 座標超出棋盤');return y*n+x;}
function parse(text){
 if(typeof text!=='string'||text.length>2e6)throw Error('SGF 過大');
 let i=0,count=0;const ws=()=>{while(/\s/.test(text[i]||'')&&i<text.length)i++;};
 const expect=c=>{ws();if(text[i++]!==c)throw Error('SGF 語法錯誤');};
 function value(){expect('[');let v='';while(i<text.length){const c=text[i++];if(c===']')return v;if(c==='\\'){if(i>=text.length)break;const d=text[i++];if(d==='\r'){if(text[i]==='\n')i++;}else if(d!=='\n')v+=d;}else v+=c;}throw Error('SGF 屬性未結束');}
 function tree(depth=0){if(depth>100)throw Error('SGF 變化過深');expect('(');const nodes=[];ws();while(text[i]===';'){i++;if(++count>10000)throw Error('SGF 節點過多');const props={};ws();while(/[A-Z]/.test(text[i]||'')&&i<text.length){let k='';while(/[A-Z]/.test(text[i]||'')&&i<text.length)k+=text[i++];ws();if(text[i]!=='[')throw Error('SGF 缺少值');const a=props[k]||[];while(text[i]==='['){a.push(value());ws();}props[k]=a;}nodes.push(props);ws();}if(!nodes.length)throw Error('SGF 缺少節點');const children=[];while(text[i]==='('){children.push(tree(depth+1));ws();}expect(')');return {nodes,children};}
 ws();const root=tree();ws();if(i!==text.length)throw Error('一次僅可匯入一個 SGF 棋局');return root;
}
export function importSgf(text){
 const t=parse(text),r=t.nodes[0],v=k=>r[k]?.[0];
 if(v('GM')&&v('GM')!=='1'||v('RU')&&!/^(Chinese|CN|中國|中国)/i.test(v('RU')))throw Error('只支援圍棋中國規則或未註明規則的 SGF');
 const n=Number(v('SZ')||19),komi=Number(v('KM')??7.5),setup=[];
 for(const [key,c] of [['AB','B'],['AW','W']])for(const val of r[key]||[]){const a=val.split(':');if(a.length>2)throw Error('SGF 起始棋子錯誤');const p=point(a[0],n),q=a.length===2?point(a[1],n):p;if(p===null||q===null)throw Error('SGF 起始棋子錯誤');for(let y=Math.floor(p/n);y<=Math.floor(q/n);y++)for(let x=p%n;x<=q%n;x++)setup.push([c,y*n+x]);}
 const first=v('PL')||(Number(v('HA'))>=2?'W':r.W?'W':'B');
 const g=createGame({size:n,komi,setup,first,name:v('GN')||[v('PB'),v('PW')].filter(Boolean).join(' vs ')||'匯入棋譜'});
 const handicap=Number(v('HA'));
 if(Number.isInteger(handicap)&&handicap>=2&&handicap<=9&&setup.length===handicap&&setup.every(([c])=>c==='B'))g.handicap=handicap;
 let paths=[];function walk(t,prior){let m=prior.slice();for(const node of t.nodes){if(node!==r&&(node.AB||node.AW||node.AE||node.PL)||node.AE)throw Error('不支援 SGF 途中編輯棋盤');if(node.B&&node.W)throw Error('同節點多方落子');for(const c of ['B','W'])if(node[c]){if(node[c].length!==1)throw Error('SGF 一節點有多個落子');m.push([c,point(node[c][0],n)]);}}if(t.children.length)for(const child of t.children)walk(child,m);else paths.push(m);}
 walk(t,[]);g.moves=paths[0];const s=replay(g);if(v('RE')&&v('RE')!=='?'&&v('RE')!=='Void'){g.status='finished';g.result=v('RE').slice(0,80);}else if(s.passes===2)g.status='scoring';
 for(const m of paths.slice(1)){let from=0;while(from<g.moves.length&&from<m.length&&g.moves[from][0]===m[from][0]&&g.moves[from][1]===m[from][1])from++;if(m.length>from)g.branches.push({name:'匯入變化 '+(g.branches.length+1),from,moves:m.slice(from)});}
 return validateGame(g);
}
const esc=x=>String(x).replaceAll('\\','\\\\').replaceAll(']','\\]');
export function exportSgf(g){
 validateGame(g);let h='(;GM[1]FF[4]CA[UTF-8]AP[KatagoGo:1.0]RU[Chinese]SZ['+g.size+']KM['+g.komi+']GN['+esc(g.name)+']PL['+g.first+']DT['+g.createdAt.slice(0,10)+']';
 if(g.result)h+='RE['+esc(g.result)+']';
 if(g.handicap)h+='HA['+g.handicap+']';
 for(const c of ['B','W']){const pts=g.setup.filter(s=>s[0]===c);if(pts.length)h+='A'+c+pts.map(s=>'['+coord(s[1],g.size)+']').join('');}
 const root={children:new Map()};function add(m){let t=root;for(const [c,p] of m){const k=c+'['+coord(p,g.size)+']';if(!t.children.has(k))t.children.set(k,{children:new Map()});t=t.children.get(k);}t.terminal=true;}add(g.moves);for(const b of g.branches)add([...g.moves.slice(0,b.from),...b.moves]);
 function serialize(t){const a=[...t.children];if(a.length===1&&!t.terminal)return ';'+a[0][0]+serialize(a[0][1]);return (t.terminal&&a.length?'(;C[End of line])':'')+a.map(([k,v])=>'(;'+k+serialize(v)+')').join('');}
 return h+serialize(root)+')\n';
}
