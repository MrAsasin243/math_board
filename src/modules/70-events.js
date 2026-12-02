$('#addNodeBtn').addEventListener('click',()=>createNodeNearCenter());
  $('#fitBtn').addEventListener('click',fitAll);
  $('#clearBoardBtn').addEventListener('click',clearBoard);
  $('#templateBtn').addEventListener('click',()=>$('#templateMenu').classList.toggle('open'));
  $('#templateMenu').querySelectorAll('[data-template]').forEach(button=>button.addEventListener('click',()=>{addTemplate(button.dataset.template);$('#templateMenu').classList.remove('open');}));
  $('#closeInspectorBtn').addEventListener('click',closeInspector);
  $('#searchInput').addEventListener('input',applyFilters);
  $('#kindFilter').addEventListener('change',applyFilters);
  $('#statusFilter').addEventListener('change',applyFilters);
  $('#clearFiltersBtn').addEventListener('click',()=>{$('#searchInput').value='';$('#kindFilter').value='all';$('#statusFilter').value='all';applyFilters();});
  $('#exportJsonBtn').addEventListener('click',()=>downloadFile('knowledge-map.json',JSON.stringify(serializeBoard(),null,2),'application/json'));
  $('#exportMdBtn').addEventListener('click',()=>downloadFile('knowledge-map.md',exportMarkdown(),'text/markdown;charset=utf-8'));
  $('#importJsonBtn').addEventListener('click',()=>$('#importFile').click());
  $('#importFile').addEventListener('change',ev=>{handleImport(ev.target.files?.[0]);ev.target.value='';});
  window.addEventListener('pointermove',onPointerMove);window.addEventListener('pointerup',onPointerUp);
  viewport.addEventListener('pointerdown',ev=>{
    if(ev.button!==0)return;if(ev.target.closest('.node')||ev.target.closest('#edgeLayer .edge-hit')||ev.target.closest('#edgeLayer .edge-path')||ev.target.closest('#edgeLayer .edge-label'))return;
    state.selected=null;state.selection=[];state.selectedEdge=null;nodesLayer.querySelectorAll('.node').forEach(node=>node.classList.remove('selected'));renderEdges();updateSelectionUI();
    if(state.spaceDown||ev.target===viewport||ev.target===world||ev.target===nodesLayer||ev.target===$('#edgeLayer')){state.panning={x:ev.clientX,y:ev.clientY,panX:state.panX,panY:state.panY};viewport.classList.add('panning');}
  });
  viewport.addEventListener('dblclick',ev=>{if(ev.target.closest('.node')||ev.target.closest('.edge-label'))return;const p=screenToWorld(ev.clientX,ev.clientY);createNode(p.x-146,p.y-60,'concept','','',true);});
  viewport.addEventListener('wheel',ev=>{ev.preventDefault();const rect=viewport.getBoundingClientRect(),mx=ev.clientX-rect.left,my=ev.clientY-rect.top;const before={x:(mx-state.panX)/state.zoom,y:(my-state.panY)/state.zoom};state.zoom=clamp(state.zoom*(ev.deltaY<0?1.1:.9),.2,2.5);state.panX=mx-before.x*state.zoom;state.panY=my-before.y*state.zoom;setTransform();scheduleSave();},{passive:false});
  window.addEventListener('keydown',ev=>{
    if(ev.code==='Space'&&!ev.repeat&&!isFormTarget()){state.spaceDown=true;viewport.classList.add('panning');ev.preventDefault();}
    if(isFormTarget())return;
    if((ev.key==='Delete'||ev.key==='Backspace')&&state.selection.length){deleteSelection();}
    if((ev.ctrlKey||ev.metaKey)&&ev.key.toLowerCase()==='d'&&state.selected!==null){ev.preventDefault();duplicateNode(state.selected);}
    if((ev.ctrlKey||ev.metaKey)&&ev.key.toLowerCase()==='a'){ev.preventDefault();state.selection=state.nodes.map(node=>node.id);state.selected=state.selection.at(-1)??null;nodesLayer.querySelectorAll('.node').forEach(el=>el.classList.add('selected'));renderEdges();updateSelectionUI();}
    if((ev.ctrlKey||ev.metaKey)&&ev.key.toLowerCase()==='f'){ev.preventDefault();$('#searchInput').focus();$('#searchInput').select();}
    if((ev.key==='n'||ev.key==='N')&&!ev.ctrlKey&&!ev.metaKey){createNodeNearCenter();}
    if(ev.key==='Escape'){if(inspector.classList.contains('open'))closeInspector();else if($('#templateMenu').classList.contains('open'))$('#templateMenu').classList.remove('open');else{state.selection=[];state.selected=null;state.selectedEdge=null;nodesLayer.querySelectorAll('.node').forEach(el=>el.classList.remove('selected'));renderEdges();updateSelectionUI();}}
  });
  window.addEventListener('keyup',ev=>{if(ev.code==='Space'){state.spaceDown=false;if(!state.panning)viewport.classList.remove('panning');}});
  window.addEventListener('blur',()=>{state.spaceDown=false;if(!state.panning)viewport.classList.remove('panning');});
  window.addEventListener('beforeunload',()=>{try{localStorage.setItem(STORAGE_KEY,JSON.stringify(serializeBoard()));}catch(error){}});
  document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('#templateMenu')&&!ev.target.closest('#templateBtn'))$('#templateMenu').classList.remove('open');});

  function initialize(){
    populateKindFilter();let restored=false;
    try{const current=localStorage.getItem(STORAGE_KEY);if(current){loadBoard(JSON.parse(current));restored=true;}else{for(const key of LEGACY_KEYS){const legacy=localStorage.getItem(key);if(legacy){loadBoard(JSON.parse(legacy));restored=true;showToast('Старая математическая доска перенесена в новый формат');break;}}}}
    catch(error){console.warn('Не удалось восстановить карту:',error);showToast('Не удалось прочитать локальную карту: '+error.message);}
    if(!restored){state.panX=viewport.clientWidth/2-WORLD_SIZE/2;state.panY=viewport.clientHeight/2-WORLD_SIZE/2;renderAll();setTransform();}
    updateStatus();
  }
  window.MathBoard = Object.freeze({
    getBoard:()=>serializeBoard(),
    loadBoard:data=>loadBoard(data),
    getSelection:()=>state.selection.length?[...state.selection]:(state.selected===null?[]:[state.selected]),
    setWorkspaceLinks:links=>{workspaceLinksByCard.clear();for(const link of Array.isArray(links)?links:[]){const cardId=link?.source?.card_id;if(cardId!==null&&cardId!==undefined)workspaceLinksByCard.set(String(cardId),link);}renderNodes();},
    setWorkspaceLinkHandler:handler=>{workspaceLinkHandler=typeof handler==='function'?handler:null;},
    focusNode:id=>{const node=getNode(id);if(!node)return false;state.selection=[node.id];state.selected=node.id;state.selectedEdge=null;const width=node.width||292,height=node.height||180;state.panX=viewport.clientWidth/2-(node.x+width/2)*state.zoom;state.panY=viewport.clientHeight/2-(node.y+height/2)*state.zoom;renderNodes();renderEdges();setTransform();updateSelectionUI();return true;},
    subscribe:listener=>{if(typeof listener!=='function')throw new TypeError('Listener must be a function');boardChangeListeners.add(listener);return()=>boardChangeListeners.delete(listener);},
    notify:message=>showToast(String(message))
  });
  initialize();
  window.addEventListener('resize',()=>{if(!state.nodes.length){state.panX=viewport.clientWidth/2-WORLD_SIZE/2;state.panY=viewport.clientHeight/2-WORLD_SIZE/2;setTransform();}});
})();
