// 見本(2026-12-08): 道の終わり(分かれ道・階段)の絵を、奥から小さく近づけてくる(急に切りかえない)。本体には読み込まない。dEnd=着くまでの残りの距離(cam の単位)、E=終わりの絵
window.drawApproach=function(x,G,fi,CW,CH,cam,dEnd,E){
 const W=DVW,L=dvLay(G,fi,CW,CH),im=G.im[fi],u=(cam/W.PER)%1,K=W.K;
 x.fillStyle='#000';x.fillRect(0,0,CW,CH);
 const VX=L.VX,VY=L.VY,dr=(m,sc,LL)=>x.drawImage(m,VX+(LL.X0-LL.VX)*sc,VY+(LL.Y0-LL.VY)*sc,LL.iw*LL.s*sc,LL.ih*LL.s*sc);
 const mk=window.__mk||(window.__mk=new Map());
 const masked=(img)=>{if(mk.has(img))return mk.get(img);const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const y=c.getContext('2d');y.drawImage(img,0,0);y.globalCompositeOperation='destination-in';const g=y.createRadialGradient(0,0,0,0,0,1);g.addColorStop(0,'#000');g.addColorStop(1-W.FEA,'#000');g.addColorStop(1,'rgba(0,0,0,0)');y.setTransform(c.width*.5,0,0,c.height*.5,c.width/2,c.height/2);y.fillStyle=g;y.fillRect(-1,-1,2,2);mk.set(img,c);return c};
 const se=Math.pow(K,-dEnd/W.PER);// 終わりの絵の大きさ(着くと1)
 const s0=Math.pow(K,u);
 // 終わりの絵より手前の通路の段だけ描く
 for(let i=0;i<=3;i++){const sc=s0/Math.pow(K,i);if(sc<se*.98)break;dr(i?masked(im):im,sc,L)}
 // 終わりの絵(同じレイアウトで)
 const LE={...L};const EL=dvLay({im:[E],vy:[G.vy[0]],fe:[G.fe[0]]},0,CW,CH);
 x.globalAlpha=1;dr(se>=1?E:masked(E),se,EL);
};
