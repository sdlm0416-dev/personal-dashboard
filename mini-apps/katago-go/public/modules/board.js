import besogo from '../vendor/besogo/besogo-module.js';
export function makeBoard(container,onPoint){
 const editor=besogo.makeEditor(19,19);
 editor.REAL_STONES=false;editor.SHADOWS=false;editor.setCoordStyle('western');editor.setTool('navOnly');
 editor.click=(x,y)=>onPoint((y-1)*editor.getCurrent().getSize().x+x-1);
 besogo.makeBoardDisplay(container,editor);
 let current,cursor=null;
 const point=p=>({x:Math.floor(p%current.n),y:Math.floor(p/current.n)});
 function overlay(state,opts){
  const svg=container.querySelector('svg');if(!svg)return;
  svg.querySelector('.kg-overlay')?.remove();
  const targets=[...svg.querySelectorAll('rect[opacity="0"]')];const g=besogo.svgEl('g',{class:'kg-overlay','pointer-events':'none'});
  const pos=p=>{const {x,y}=point(p),r=targets[x*state.n+y];return r?{x:+r.getAttribute('x')+44,y:+r.getAttribute('y')+44}:null;};
  if(opts.ownership)opts.ownership.forEach((v,p)=>{if(Math.abs(v)<0.25)return;const q=pos(p);if(q)g.appendChild(besogo.svgEl('rect',{x:q.x-28,y:q.y-28,width:56,height:56,rx:6,fill:v>0?'#152d2a':'#fff7e7',opacity:Math.min(.65,Math.abs(v)*.62),stroke:'#886f40','stroke-width':1}));});
  for(const p of opts.dead||[]){let q=pos(p);if(q){g.appendChild(besogo.svgEl('circle',{cx:q.x,cy:q.y,r:33,fill:'#b53230',opacity:.62}));const t=besogo.svgEl('text',{x:q.x,y:q.y+12,'font-size':44,'text-anchor':'middle',fill:'white'});t.textContent='×';g.appendChild(t);}}
  (opts.hints||[]).forEach((p,i)=>{if(p===null||state.board[p])return;const q=pos(p);if(!q)return;g.appendChild(besogo.svgEl('circle',{cx:q.x,cy:q.y,r:34,fill:['#13785b','#326b99','#a77b25','#8a6cb1','#8a6cb1'][i]||'#446974',stroke:'#fff','stroke-width':3}));const t=besogo.svgEl('text',{x:q.x,y:q.y+13,'font-size':40,'font-weight':'bold','text-anchor':'middle',fill:'white'});t.textContent=String(i+1);g.appendChild(t);});
  if(cursor!==null&&opts.keyboard){const q=pos(cursor);if(q)g.appendChild(besogo.svgEl('circle',{cx:q.x,cy:q.y,r:37,fill:'none',stroke:'#1f7a76','stroke-width':5}));}
  svg.appendChild(g);
 }
 let options={};
 const render=(s,opts={})=>{
  current=s;options=opts;if(cursor===null||cursor>=s.n*s.n)cursor=Math.floor(s.n*s.n/2);
  const r=besogo.makeGameRoot(s.n,s.n);
  s.board.forEach((c,p)=>{if(c)r.placeSetup(p%s.n+1,Math.floor(p/s.n)+1,c==='B'?-1:1);});
  if(s.last!==null&&s.last!==undefined&&s.board[s.last])r.addMarkup(s.last%s.n+1,Math.floor(s.last/s.n)+1,1);
  editor.loadRoot(r);overlay(s,opts);
 };
 const key=e=>{if(!current)return;const n=current.n,old=cursor;const x=cursor%n,y=Math.floor(cursor/n);
  if(e.key==='ArrowLeft'&&x>0)cursor--;else if(e.key==='ArrowRight'&&x<n-1)cursor++;else if(e.key==='ArrowUp'&&y>0)cursor-=n;else if(e.key==='ArrowDown'&&y<n-1)cursor+=n;else if(e.key==='Enter'||e.key===' '){e.preventDefault();onPoint(cursor);return;}else return;
  if(cursor!==old){e.preventDefault();overlay(current,{...options,keyboard:true});}
 };
 container.tabIndex=0;container.setAttribute('role','group');container.setAttribute('aria-label','圍棋棋盤，可使用方向鍵選點，Enter 落子');
 container.addEventListener('keydown',key);
 return {render,destroy(){container.removeEventListener('keydown',key);container.replaceChildren();}};
}
