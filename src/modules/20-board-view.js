function scheduleSave(){
    const snapshot=serializeBoard();
    for(const listener of boardChangeListeners){try{listener(snapshot);}catch(error){console.error('Ошибка обработчика изменения карты:',error);}}
    $('#saveState').textContent='● сохранение…';clearTimeout(state.saveTimer);state.saveTimer=setTimeout(()=>{try{localStorage.setItem(STORAGE_KEY,JSON.stringify(snapshot));$('#saveState').textContent='● локально сохранено';}catch(error){$('#saveState').textContent='! ошибка локального сохранения';console.warn('Не удалось сохранить карту в localStorage:',error);}},260);
  }
  function updateStatus(){
    $('#nodeCount').textContent=`${state.nodes.length} ${pluralRu(state.nodes.length,'блок','блока','блоков')}`;
    $('#edgeCount').textContent=`${state.edges.length} ${pluralRu(state.edges.length,'связь','связи','связей')}`;
    emptyHint.style.display=state.nodes.length?'none':'block';
    $('#clearBoardBtn').disabled=state.nodes.length===0&&state.edges.length===0;
    // Do not access localStorage here: storage can be disabled or full.
    // scheduleSave() owns the save-state indicator and catches storage errors.
    updateSelectionUI();
  }
  function updateSelectionUI(){const count=state.selection.length;$('#nodeCount').title=count?`Выбрано блоков: ${count}`:'';}
  function applyFilters(){
    const q=$('#searchInput').value.trim().toLowerCase(),kind=$('#kindFilter').value,status=$('#statusFilter').value;
    let visible=0;
    for(const node of state.nodes){const hay=[node.title,node.content,(node.tags||[]).join(' '),node.url].join(' ').toLowerCase();const match=(!q||hay.includes(q))&&(kind==='all'||node.kind===kind)&&(status==='all'||node.status===status);const el=nodesLayer.querySelector(`[data-node-id="${node.id}"].node`);if(el)el.classList.toggle('filtered-out',!match);if(match)visible++;}
    for(const edge of edgesGroup.querySelectorAll('[data-edge-id]')){const item=state.edges.find(e=>e.id===Number(edge.dataset.edgeId));if(!item)continue;const a=nodesLayer.querySelector(`[data-node-id="${item.from}"].node`),b=nodesLayer.querySelector(`[data-node-id="${item.to}"].node`);edge.classList.toggle('filtered-out',!!(a?.classList.contains('filtered-out')||b?.classList.contains('filtered-out')));}
    $('#filterCount').textContent=(q||kind!=='all'||status!=='all')?`${visible}/${state.nodes.length}`:'';
  }
  function populateKindFilter(){const select=$('#kindFilter');select.innerHTML='<option value="all">Все типы</option>'+Object.entries(KIND_INFO).map(([key,info])=>`<option value="${key}">${escapeHTML(info.label)}</option>`).join('');}
  function renderNodes(){
    nodesLayer.innerHTML='';
    for(const node of state.nodes){
      const info=KIND_INFO[node.kind]||KIND_INFO.note;const el=document.createElement('article');el.className='node'+(state.selection.includes(node.id)?' selected':'');el.dataset.nodeId=node.id;el.style.left=node.x+'px';el.style.top=node.y+'px';el.style.setProperty('--node-accent',info.color);if(node.width)el.style.width=node.width+'px';if(node.height)el.style.height=node.height+'px';if(node.width||node.height)el.classList.add('resized');
      const head=document.createElement('div');head.className='node-head';head.innerHTML=`<span class="kind-mark"></span><span class="node-kind">${escapeHTML(info.label)}</span><div class="node-actions"><button class="node-action edit-node" title="Редактировать">✎</button><button class="node-action duplicate-node" title="Дублировать">⧉</button></div>`;
      const workspaceLink=workspaceLinksByCard.get(String(node.id));
      if(workspaceLink){const linkButton=document.createElement('button');linkButton.type='button';linkButton.className='node-action open-board-link';linkButton.title=workspaceLink.label||'Открыть связанную доску';linkButton.setAttribute('aria-label','Открыть связанную доску');linkButton.textContent='↗';linkButton.addEventListener('click',ev=>{ev.stopPropagation();if(typeof workspaceLinkHandler==='function')workspaceLinkHandler(workspaceLink,node);});head.querySelector('.node-actions').insertBefore(linkButton,head.querySelector('.edit-node'));}
      const body=document.createElement('div');body.className='node-body';const title=document.createElement('div');title.className='node-title';title.innerHTML=renderRichText(node.title);body.appendChild(title);
      const preview=document.createElement('div');preview.className='node-preview'+(node.content?'':' empty');const txt=node.content.trim();preview.innerHTML=txt?renderRichText(txt):'Добавь описание, данные или вопрос';body.appendChild(preview);
      if(/\$\$|\\\[/.test(node.title+'\n'+node.content))el.classList.add('math-heavy');
      preview.addEventListener('wheel',ev=>ev.stopPropagation(),{passive:true});
      const meta=document.createElement('div');meta.className='node-meta';(node.tags||[]).slice(0,3).forEach(tag=>{const chip=document.createElement('span');chip.className='node-tag';chip.textContent=tag;meta.appendChild(chip);});const status=document.createElement('span');status.className='node-status';status.dataset.status=node.status;status.textContent=STATUS_LABEL[node.status]||'черновик';meta.appendChild(status);
      const connectZones=['top','right','bottom','left'].map(side=>{
        const zone=document.createElement('div');zone.className=`connect-zone connect-${side}`;zone.dataset.nodeId=node.id;zone.dataset.side=side;
        zone.title=`Создать связь с этой стороны · ${({top:'верх',right:'право',bottom:'низ',left:'лево'})[side]}`;
        el.appendChild(zone);return zone;
      });
      el.insertBefore(head,el.firstChild);el.insertBefore(body,head.nextSibling);el.appendChild(meta);const resizeHandle=document.createElement('button');resizeHandle.type='button';resizeHandle.className='node-resize-handle';resizeHandle.title='Изменить размер карточки · перетащить угол';resizeHandle.setAttribute('aria-label','Изменить размер карточки');el.appendChild(resizeHandle);nodesLayer.appendChild(el);
      head.addEventListener('pointerdown',ev=>{if(ev.target.closest('button'))return;startNodeDrag(ev,node.id);});
      head.querySelector('.edit-node').addEventListener('click',ev=>{ev.stopPropagation();openNodeEditor(node.id);});
      head.querySelector('.duplicate-node').addEventListener('click',ev=>{ev.stopPropagation();duplicateNode(node.id);});
      resizeHandle.addEventListener('pointerdown',ev=>startNodeResize(ev,node.id));
      body.addEventListener('pointerdown',ev=>{setNodeSelection(node.id,ev.shiftKey||ev.ctrlKey||ev.metaKey);});
      body.addEventListener('dblclick',ev=>{ev.stopPropagation();openNodeEditor(node.id);});
      connectZones.forEach(zone=>zone.addEventListener('pointerdown',ev=>{ev.stopPropagation();ev.preventDefault();beginConnection(node.id,zone,ev);}));
    }
    updateSelectionUI();applyFilters();
  }
  