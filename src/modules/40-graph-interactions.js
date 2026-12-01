function renderEdges(){
    const previousCache=nodeRectCache;
    nodeRectCache=new Map(state.nodes.map(node=>{const el=nodesLayer.querySelector(`[data-node-id="${node.id}"].node`);return[node.id,{x:node.x,y:node.y,w:el?.offsetWidth||292,h:el?.offsetHeight||120}];}));
    let markup='';
    try{
      for(const edge of state.edges){const geometry=edgeGeometry(edge);if(!geometry)continue;const {d,mid}=geometry,active=edge.id===state.selectedEdge,label=edge.label||relationLabel(edge.relation),startMarker=edge.relation==='equivalent'?(active?'arrowBothActive':'arrowBoth'):(active?'edgeStartActive':'edgeStart');const width=clamp(label.length*5.7+16,52,190),midX=mid.x,midY=mid.y-8;
        markup+=`<path class="edge-hit" data-edge-id="${edge.id}" d="${d}"/><path class="edge-halo" data-edge-id="${edge.id}" d="${d}"/><path class="edge-path${active?' active':''}" data-edge-id="${edge.id}" d="${d}" marker-start="url(#${startMarker})" marker-end="url(#${active?'arrowActive':'arrow'})"/><g class="edge-label${active?' active':''}" data-edge-id="${edge.id}"><rect class="edge-label-bg" x="${midX-width/2}" y="${midY-10}" width="${width}" height="17"/><text class="edge-label-text" x="${midX}" y="${midY+2}" text-anchor="middle">${escapeHTML(label.length>30?label.slice(0,28)+'…':label)}</text></g>`;
      }
    }finally{nodeRectCache=previousCache;}
    edgesGroup.innerHTML=markup;
    edgesGroup.querySelectorAll('[data-edge-id]').forEach(el=>el.addEventListener('click',ev=>{ev.stopPropagation();const id=Number(el.dataset.edgeId);selectEdge(id,true);}));
    applyFilters();
  }
  function renderAll(){renderNodes();renderEdges();updateStatus();}
  function setNodeSelection(id,additive=false){
    if(additive){const index=state.selection.indexOf(id);if(index>=0)state.selection.splice(index,1);else state.selection.push(id);}
    else if(!state.selection.includes(id)||state.selection.length<=1)state.selection=[id];
    state.selected=state.selection.at(-1)??null;state.selectedEdge=null;
    nodesLayer.querySelectorAll('.node').forEach(el=>el.classList.toggle('selected',state.selection.includes(Number(el.dataset.nodeId))));
    renderEdges();updateSelectionUI();
  }
  function selectEdge(id,open=true){state.selectedEdge=id;state.selected=null;state.selection=[];nodesLayer.querySelectorAll('.node').forEach(el=>el.classList.remove('selected'));renderEdges();if(open)openEdgeEditor(id);}
  function createNode(x,y,kind='concept',title='',content='',open=true){const id=state.nextId++;const node={id,x,y,title:title||`Новый блок ${id}`,kind:KIND_INFO[kind]?kind:'concept',content,tags:[],status:'draft',url:'',aliases:[]};state.nodes.push(node);state.selected=id;state.selection=[id];state.selectedEdge=null;renderAll();scheduleSave();if(open)openNodeEditor(id);return id;}
  function createNodeNearCenter(kind='concept'){const p=screenToWorld(viewport.getBoundingClientRect().left+viewport.clientWidth/2,viewport.getBoundingClientRect().top+viewport.clientHeight/2);const offset=(state.nodes.length%5)*30;return createNode(p.x-146+offset,p.y-60+offset,kind,'','',true);}
  function duplicateNode(id){const original=getNode(id);if(!original)return;const copy={...original,id:state.nextId++,x:original.x+38,y:original.y+38,title:original.title+' — копия',tags:[...(original.tags||[])],aliases:[]};state.nodes.push(copy);state.selection=[copy.id];state.selected=copy.id;renderAll();scheduleSave();openNodeEditor(copy.id);}
  function deleteNode(id){state.nodes=state.nodes.filter(n=>n.id!==id);state.edges=state.edges.filter(e=>e.from!==id&&e.to!==id);state.selection=state.selection.filter(v=>v!==id);state.selected=state.selection.at(-1)??null;if(state.editing===id)closeInspector();renderAll();scheduleSave();}
  function deleteSelection(){if(!state.selection.length)return;const ids=new Set(state.selection);state.nodes=state.nodes.filter(n=>!ids.has(n.id));state.edges=state.edges.filter(e=>!ids.has(e.from)&&!ids.has(e.to));state.selection=[];state.selected=null;renderAll();scheduleSave();closeInspector();}
  function clearBoard(){
    const nodeCount=state.nodes.length,edgeCount=state.edges.length;
    if(!nodeCount&&!edgeCount)return;
    const nodeWord=pluralRu(nodeCount,'карточка','карточки','карточек');
    const edgeWord=pluralRu(edgeCount,'связь','связи','связей');
    const message='Очистить всю доску?\n\nБудут удалены '+nodeCount+' '+nodeWord+' и '+edgeCount+' '+edgeWord+'.\n\nЭто действие нельзя отменить. Перед очисткой можно сохранить копию через «JSON ↓».';
    if(!window.confirm(message))return;
    clearTimeout(state.saveTimer);
    state.nodes=[];state.edges=[];state.nextId=1;state.nextEdgeId=1;
    state.selected=null;state.selection=[];state.selectedEdge=null;
    state.editing=null;state.editingEdge=null;state.dragging=null;state.resizing=null;state.panning=null;state.connecting=null;state.spaceDown=false;
    tempEdge.style.display='none';viewport.classList.remove('panning');
    closeInspector();
    $('#templateMenu').classList.remove('open');
    $('#searchInput').value='';$('#kindFilter').value='all';$('#statusFilter').value='all';
    state.zoom=1;state.panX=viewport.clientWidth/2-WORLD_SIZE/2;state.panY=viewport.clientHeight/2-WORLD_SIZE/2;
    renderAll();setTransform();scheduleSave();
    showToast('Доска очищена · '+nodeCount+' '+nodeWord+', '+edgeCount+' '+edgeWord+' удалено');
  }
  function startNodeDrag(ev,id){if(ev.button!==0)return;ev.preventDefault();setNodeSelection(id,ev.shiftKey||ev.ctrlKey||ev.metaKey);if(!state.selection.includes(id))return;const p=screenToWorld(ev.clientX,ev.clientY);state.dragging={offsets:state.selection.map(nodeId=>{const node=getNode(nodeId);return{id:nodeId,dx:p.x-node.x,dy:p.y-node.y};})};}
  function startNodeResize(ev,id){if(ev.button!==0)return;ev.preventDefault();ev.stopPropagation();const node=getNode(id),el=nodesLayer.querySelector(`[data-node-id="${id}"].node`);if(!node||!el)return;setNodeSelection(id,false);state.resizing={id,startX:ev.clientX,startY:ev.clientY,startWidth:el.offsetWidth,startHeight:el.offsetHeight};}
  function sideOffsetFromPointer(id,side,clientX,clientY){
    const el=nodesLayer.querySelector(`[data-node-id="${id}"].node`);if(!el)return .5;const rect=el.getBoundingClientRect();
    return side==='top'||side==='bottom'?clamp((clientX-rect.left)/Math.max(1,rect.width),.08,.92):clamp((clientY-rect.top)/Math.max(1,rect.height),.08,.92);
  }
  function beginConnection(id,zone,ev){
    const side=zone.dataset.side,offset=sideOffsetFromPointer(id,side,ev.clientX,ev.clientY);
    state.connecting={from:id,fromAnchor:{side,offset}};zone.classList.add('connecting');setNodeSelection(id,false);
  }
  function createEdge(from,to,fromAnchor,toAnchor){
    if(from===to)return;const existing=state.edges.find(e=>e.from===from&&e.to===to);if(existing){selectEdge(existing.id,true);showToast('Такая связь уже есть');return;}
    const id=state.nextEdgeId++;state.edges.push({id,from,to,relation:'related',label:'связано с',note:'',fromAnchor,toAnchor});renderEdges();updateStatus();scheduleSave();selectEdge(id,true);
  }
  function onPointerMove(ev){
    if(state.resizing){
      const resize=state.resizing,node=getNode(resize.id),el=nodesLayer.querySelector(`[data-node-id="${resize.id}"].node`);
      if(node&&el){
        const scale=Math.max(.2,state.zoom);
        node.width=clamp(resize.startWidth+(ev.clientX-resize.startX)/scale,250,820);
        node.height=clamp(resize.startHeight+(ev.clientY-resize.startY)/scale,132,760);
        el.style.width=node.width+'px';el.style.height=node.height+'px';el.classList.add('resized');
        renderEdges();
      }
    }
    else if(state.dragging){const p=screenToWorld(ev.clientX,ev.clientY);for(const offset of state.dragging.offsets){const node=getNode(offset.id);if(node){node.x=p.x-offset.dx;node.y=p.y-offset.dy;const el=nodesLayer.querySelector(`[data-node-id="${node.id}"].node`);if(el){el.style.left=node.x+'px';el.style.top=node.y+'px';}}}renderEdges();}
    else if(state.panning){state.panX=state.panning.panX+(ev.clientX-state.panning.x);state.panY=state.panning.panY+(ev.clientY-state.panning.y);setTransform();}
    else if(state.connecting){
      const p=screenToWorld(ev.clientX,ev.clientY),rect=nodeRect(state.connecting.from),anchor=rect?sideAnchor(rect,state.connecting.fromAnchor.side,state.connecting.fromAnchor.offset):null;
      if(anchor){const dx=p.x-anchor.x,dy=p.y-anchor.y,length=Math.max(1,Math.hypot(dx,dy)),control=Math.max(44,Math.min(130,length*.34)),normal=anchor.normal,perp={x:-dy/length,y:dx/length},bend=26;
        const c1={x:anchor.x+normal.x*control+perp.x*bend,y:anchor.y+normal.y*control+perp.y*bend},c2={x:p.x-dx/length*control+perp.x*bend,y:p.y-dy/length*control+perp.y*bend};
        tempEdge.setAttribute('d',`M ${anchor.x} ${anchor.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p.x} ${p.y}`);tempEdge.style.display='block';}
    }
  }
  function onPointerUp(ev){
    if(state.resizing){state.resizing=null;renderEdges();scheduleSave();}
    if(state.dragging){state.dragging=null;renderEdges();scheduleSave();}
    if(state.panning){state.panning=null;viewport.classList.remove('panning');scheduleSave();}
    if(state.connecting){
      const zone=ev.target.closest?.('.connect-zone');
      if(zone){const to=Number(zone.dataset.nodeId),side=zone.dataset.side,offset=sideOffsetFromPointer(to,side,ev.clientX,ev.clientY);createEdge(state.connecting.from,to,state.connecting.fromAnchor,{side,offset});}
      state.connecting=null;tempEdge.style.display='none';nodesLayer.querySelectorAll('.connect-zone').forEach(item=>item.classList.remove('connecting'));
    }
  }
  