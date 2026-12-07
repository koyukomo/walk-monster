// 見本(2026-12-08): ダンジョンの歩き方の作り直し。index.html の dvDraw を上書きして試したもの(本体には読み込まない)
// 1. 道の先を、同じ絵を小さくして奥につなげる(ふちを楕円でぼかす)。その中をずっと前へ進むので「引き」にもどらない
// 2. 歩くゆれ(1歩ごとに上下にはずむ+左右にゆれる)
// 3. 流れる粒(エリアの色の粒が奥から手前へ流れて外へ消える)
(function(){
const K=2.6,PER=2.4,FEA=.22,STEP=.6,BOB=.01,SWAY=.006,NP=45;
const PC={water:'#7fe8ff',wind:'#ffffff',lava:'#ffb040',earth:'#ffc070',thunder:'#c89bff',light:'#fff2b0',dark:'#b070ff',star:'#cfe4ff',arena:'#ffcf80',king:'#ffd760'};
const mk=new Map();
function masked(im){if(mk.has(im))return mk.get(im);const c=document.createElement('canvas');c.width=im.naturalWidth;c.height=im.naturalHeight;const x=c.getContext('2d');x.drawImage(im,0,0);
 x.globalCompositeOperation='destination-in';const w=c.width,h=c.height;
 const g=x.createRadialGradient(0,0,0,0,0,1);g.addColorStop(0,'#000');g.addColorStop(1-FEA,'#000');g.addColorStop(1,'rgba(0,0,0,0)');
 x.setTransform(w*.5,0,0,h*.5,w/2,h/2);x.fillStyle=g;x.fillRect(-1,-1,2,2);mk.set(im,c);return c}
let P=[],lc=null;
const nw=()=>{const a=Math.random()*Math.PI*2,r=.5+Math.random()*1.3;return{x:Math.cos(a)*r*1.2,y:Math.sin(a)*r,z:7,s:1.2+Math.random()*1.5}};
window.dvDraw=dvDraw=function(x,G,CW,CH,o){const L=dvLay(G,o.fi,CW,CH),im=G.im[o.fi],cam=o.cam||0,u=(cam/PER)%1,ph=cam/STEP;
 o.oy=(o.oy||0)-Math.abs(Math.sin(Math.PI*ph))*CH*BOB;o.ox=(o.ox||0)+Math.sin(Math.PI*ph/2)*CW*SWAY;
 x.fillStyle='#000';x.fillRect(0,0,CW,CH);x.imageSmoothingEnabled=true;
 const VX=L.VX+o.ox,VY=L.VY+o.oy,dr=(m,sc)=>x.drawImage(m,VX+(L.X0-L.VX)*sc,VY+(L.Y0-L.VY)*sc,L.iw*L.s*sc,L.ih*L.s*sc);
 const s0=Math.pow(K,u);x.globalAlpha=1;dr(im,s0);const mi=masked(im);for(let i=1;i<=3;i++)dr(mi,s0/Math.pow(K,i));
 // 流れる粒
 const dc=lc==null?0:Math.max(0,Math.min(.2,cam-lc));lc=cam;const d=Object.keys(DGVIEW).find(k=>DGVIEW[k]===G)||'water',KK=CW*.35;
 while(P.length<NP){const q=nw();q.z=.4+Math.random()*6.6;P.push(q)}x.fillStyle=PC[d]||'#fff';
 for(const p of P){p.z-=dc*2.2;if(p.z<.35)Object.assign(p,nw());if(p.z>6)continue;const sx=VX+p.x/p.z*KK,sy=VY+p.y/p.z*KK,sz=Math.max(1.5,p.s*3/p.z);
  x.globalAlpha=Math.min(.8,(7-p.z)/3)*(p.z<.8?p.z/.8:1);x.fillRect(Math.round(sx),Math.round(sy),sz,sz)}
 x.globalAlpha=1;return L};
})();
