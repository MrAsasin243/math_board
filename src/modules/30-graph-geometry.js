const SIDE_NORMAL={top:{x:0,y:-1},right:{x:1,y:0},bottom:{x:0,y:1},left:{x:-1,y:0}};
  const ROUTE_CLEARANCE=20;
  let nodeRectCache=null;
  function nodeRect(id){
    if(nodeRectCache?.has(id))return nodeRectCache.get(id);
    const node=getNode(id);if(!node)return null;
    const el=nodesLayer.querySelector(`[data-node-id="${id}"].node`);
    return{x:node.x,y:node.y,w:el?.offsetWidth||292,h:el?.offsetHeight||120};
  }
  function sideAnchor(rect,side,offset=.5){
    const t=clamp(Number(offset)||.5,.08,.92),normal=SIDE_NORMAL[side];if(!normal)return null;
    if(side==='top')return{x:rect.x+rect.w*t,y:rect.y,side,normal};
    if(side==='bottom')return{x:rect.x+rect.w*t,y:rect.y+rect.h,side,normal};
    if(side==='left')return{x:rect.x,y:rect.y+rect.h*t,side,normal};
    return{x:rect.x+rect.w,y:rect.y+rect.h*t,side,normal};
  }
  function autoSideOffset(rect,side,target){return side==='top'||side==='bottom'?clamp((target.x-rect.x)/Math.max(1,rect.w),.16,.84):clamp((target.y-rect.y)/Math.max(1,rect.h),.16,.84);}
  function automaticAnchors(edge,rectA,rectB){
    const ca={x:rectA.x+rectA.w/2,y:rectA.y+rectA.h/2},cb={x:rectB.x+rectB.w/2,y:rectB.y+rectB.h/2};
    const dx=cb.x-ca.x,dy=cb.y-ca.y;
    let fromSide,toSide;
    if(Math.abs(dx)>=Math.abs(dy)){fromSide=dx>=0?'right':'left';toSide=dx>=0?'left':'right';}
    else{fromSide=dy>=0?'bottom':'top';toSide=dy>=0?'top':'bottom';}
    const from=edge.fromAnchor||{side:fromSide,offset:autoSideOffset(rectA,fromSide,cb)};
    const to=edge.toAnchor||{side:toSide,offset:autoSideOffset(rectB,toSide,ca)};
    return{a:sideAnchor(rectA,from.side,from.offset),b:sideAnchor(rectB,to.side,to.offset)};
  }
  function pointInRect(point,rect,pad=0){return window.MathBoardGeometry.pointInRect(point,rect,pad);}
  function bezierPoint(a,c1,c2,b,t){return window.MathBoardGeometry.bezierPoint(a,c1,c2,b,t);}
  function bezierLength(a,c1,c2,b){return window.MathBoardGeometry.bezierLength(a,c1,c2,b);}
  function curveHitsCards(a,c1,c2,b,fromId,toId){
    // A connection must leave its source and enter its target from outside.
    // Other cards are deliberately not obstacles: their DOM layer sits above
    // the edge layer, so a line may visually pass behind an unrelated card.
    const protectedIds=new Set([fromId,toId]);
    const rects=state.nodes.filter(node=>protectedIds.has(node.id)).map(node=>({id:node.id,rect:nodeRect(node.id)})).filter(item=>item.rect);
    for(let i=1;i<40;i++){
      const p=bezierPoint(a,c1,c2,b,i/40);
      for(const item of rects)if(pointInRect(p,item.rect,1.25))return true;
    }
    return false;
  }
  function curvedPath(a,b,fromId,toId,edgeId){
    const dx=b.x-a.x,dy=b.y-a.y,distance=Math.max(1,Math.hypot(dx,dy)),perp={x:-dy/distance,y:dx/distance};
    const forward=Math.max(42,Math.min(170,distance*.36));
    const bends=edgeId%2?[48,-48,76,-76,112,-112,150,-150]:[-48,48,-76,76,-112,112,-150,150];
    let best=null;
    for(const bend of bends){
      const c1={x:a.x+a.normal.x*forward+perp.x*bend,y:a.y+a.normal.y*forward+perp.y*bend};
      const c2={x:b.x+b.normal.x*forward+perp.x*bend,y:b.y+b.normal.y*forward+perp.y*bend};
      if(curveHitsCards(a,c1,c2,b,fromId,toId))continue;
      const length=bezierLength(a,c1,c2,b),score=length+Math.abs(bend)*.18;
      if(!best||score<best.score)best={d:`M ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}`,mid:bezierPoint(a,c1,c2,b,.5),score};
    }
    return best;
  }
  function segmentCrossesRect(a,b,rect){return window.MathBoardGeometry.segmentCrossesRect(a,b,rect);}
  function routeAroundCards(start,end,fromId,toId){
    // Fallback router protects only the two cards actually connected by this
    // edge. Every other card may cover the line, which makes the layering clear.
    const protectedIds=new Set([fromId,toId]);
    const obstacles=state.nodes.filter(node=>protectedIds.has(node.id)).map(node=>({id:node.id,rect:nodeRect(node.id)})).filter(item=>item.rect);
    const pad=ROUTE_CLEARANCE,waypointPad=pad+24;
    const rects=obstacles.map(o=>({x:o.rect.x-pad,y:o.rect.y-pad,w:o.rect.w+pad*2,h:o.rect.h+pad*2}));
    const points=[start,end];
    for(const o of obstacles){const r=o.rect,x1=r.x-waypointPad,x2=r.x+r.w+waypointPad,y1=r.y-waypointPad,y2=r.y+r.h+waypointPad;for(const p of [{x:x1,y:y1},{x:x2,y:y1},{x:x2,y:y2},{x:x1,y:y2}])if(!rects.some(ob=>pointInRect(p,ob)))points.push(p);}
    const count=points.length,dist=Array(count).fill(Infinity),prev=Array(count).fill(-1),used=Array(count).fill(false),adj=Array.from({length:count},()=>[]);
    for(let i=0;i<count;i++)for(let j=i+1;j<count;j++){let clear=true;for(const r of rects){if(segmentCrossesRect(points[i],points[j],r)){clear=false;break;}}if(clear){const w=Math.hypot(points[i].x-points[j].x,points[i].y-points[j].y);adj[i].push([j,w]);adj[j].push([i,w]);}}
    dist[0]=0;
    for(let step=0;step<count;step++){let u=-1,best=Infinity;for(let i=0;i<count;i++)if(!used[i]&&dist[i]<best){best=dist[i];u=i;}if(u<0||u===1)break;used[u]=true;for(const [v,w] of adj[u])if(!used[v]&&dist[u]+w<dist[v]){dist[v]=dist[u]+w;prev[v]=u;}}
    if(!Number.isFinite(dist[1]))return null;
    const path=[];for(let at=1;at!==-1;at=prev[at])path.push(points[at]);path.reverse();return path;
  }
  function roundedPolyline(points,radius=24){return window.MathBoardGeometry.roundedPolyline(points,radius);}
  function polylineMidpoint(points){return window.MathBoardGeometry.polylineMidpoint(points);}
  function edgeGeometry(edge){
    const rectA=nodeRect(edge.from),rectB=nodeRect(edge.to);if(!rectA||!rectB)return null;
    const anchors=automaticAnchors(edge,rectA,rectB);if(!anchors.a||!anchors.b)return null;
    const curved=curvedPath(anchors.a,anchors.b,edge.from,edge.to,edge.id);if(curved)return{d:curved.d,mid:curved.mid};
    const lead=42,aLead={x:anchors.a.x+anchors.a.normal.x*lead,y:anchors.a.y+anchors.a.normal.y*lead},bLead={x:anchors.b.x+anchors.b.normal.x*lead,y:anchors.b.y+anchors.b.normal.y*lead};
    const route=routeAroundCards(aLead,bLead,edge.from,edge.to);
    if(route){const points=[anchors.a,...route,anchors.b];return{d:roundedPolyline(points,27),mid:polylineMidpoint(points)};}
    // Last-resort smooth route: give the curve progressively more room around nearby nodes.
    for(const bend of [180,-180,260,-260,360,-360,500,-500,700,-700,950,-950,1250,-1250]){const dx=anchors.b.x-anchors.a.x,dy=anchors.b.y-anchors.a.y,length=Math.max(1,Math.hypot(dx,dy)),perp={x:-dy/length,y:dx/length},control=Math.max(60,Math.min(190,length*.4));const c1={x:anchors.a.x+anchors.a.normal.x*control+perp.x*bend,y:anchors.a.y+anchors.a.normal.y*control+perp.y*bend},c2={x:anchors.b.x+anchors.b.normal.x*control+perp.x*bend,y:anchors.b.y+anchors.b.normal.y*control+perp.y*bend};if(!curveHitsCards(anchors.a,c1,c2,anchors.b,edge.from,edge.to))return{d:`M ${anchors.a.x} ${anchors.a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${anchors.b.x} ${anchors.b.y}`,mid:bezierPoint(anchors.a,c1,c2,anchors.b,.5)};}
    return{d:roundedPolyline([anchors.a,aLead,bLead,anchors.b],18),mid:{x:(aLead.x+bLead.x)/2,y:(aLead.y+bLead.y)/2}};
  }
  