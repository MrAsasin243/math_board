function closeInspector(){inspector.classList.remove('open');state.editing=null;state.editingEdge=null;}
  function openInspector(title,mode,body,actions){$('#inspectorTitle').textContent=title;$('#inspectorMode').textContent=mode;inspectorBody.innerHTML='';inspectorBody.appendChild(body);inspectorActions.innerHTML='';actions.forEach(action=>inspectorActions.appendChild(action));inspector.classList.add('open');}
  function makeField(label,control,hint=''){const wrap=document.createElement('div');wrap.className='field';const l=document.createElement('label');l.textContent=label;wrap.append(l,control);if(hint){const h=document.createElement('div');h.className='hint';h.textContent=hint;wrap.appendChild(h);}return wrap;}
  function makeButton(text,cls,handler){const button=document.createElement('button');button.textContent=text;if(cls)button.className=cls;button.addEventListener('click',handler);return button;}
  function makeLatexEditorTools(textarea,withToolbar=true){
    const toolbar=document.createElement('div');toolbar.className='latex-toolbar';
    const preview=document.createElement('div');preview.className='latex-preview';preview.setAttribute('aria-label','Предпросмотр LaTeX');
    const update=()=>{const value=textarea.value.trim();preview.innerHTML=value?renderRichText(value):'';};
    textarea.addEventListener('input',update);
    const insert=(snippet,offset=null)=>{
      const start=textarea.selectionStart??textarea.value.length,end=textarea.selectionEnd??start;
      textarea.setRangeText(snippet,start,end,'end');
      if(offset!==null){const cursor=start+offset;textarea.setSelectionRange(cursor,cursor);}
      textarea.focus();textarea.dispatchEvent(new Event('input',{bubbles:true}));
    };
    if(withToolbar){
      const tools=[
        ['В строке',String.raw`\(\)`,2],
        ['Формула',String.raw`\[

\]`,3],
        ['Дробь',String.raw`\frac{}{}`,6],
        ['Матрица',String.raw`\[
\begin{pmatrix}
a & b \\
c & d
\end{pmatrix}
\]`,null],
        ['Выравнивание',String.raw`\[
\begin{aligned}
a &= b + c \\
d &= e + f
\end{aligned}
\]`,null]
      ];
      tools.forEach(([label,snippet,offset])=>{const button=document.createElement('button');button.type='button';button.textContent=label;button.addEventListener('pointerdown',ev=>ev.preventDefault());button.addEventListener('click',()=>insert(snippet,offset));toolbar.appendChild(button);});
    }
    update();
    return{toolbar,preview,update};
  }
  function openNodeEditor(id){
    const node=getNode(id);if(!node)return;state.editing=id;state.editingEdge=null;
    const body=document.createElement('div');const title=document.createElement('input');title.type='text';title.maxLength=140;title.value=node.title;title.placeholder='Короткое название элемента';
    const kind=document.createElement('select');kind.innerHTML=Object.entries(KIND_INFO).map(([key,info])=>`<option value="${key}">${escapeHTML(info.label)}</option>`).join('');kind.value=node.kind;
    const content=document.createElement('textarea');content.value=node.content;content.placeholder='Текст, определения, формулы, код, вопросы, результаты…';
    const contentField=makeField('Содержание',content,'Поддерживается LaTeX: $…$ или \\(…\\) — формула в строке; $$…$$ или \\[…\\] — отдельная формула. Для многострочных выкладок используй aligned, cases, matrix и другие стандартные окружения.');
    const latexTools=makeLatexEditorTools(content,true);const contentHint=contentField.querySelector('.hint');contentField.insertBefore(latexTools.toolbar,contentHint);contentField.insertBefore(latexTools.preview,contentHint);
    const tags=document.createElement('input');tags.type='text';tags.value=(node.tags||[]).join(', ');tags.placeholder='например: train, leakage, API';
    const status=document.createElement('select');status.innerHTML='<option value="draft">Черновик</option><option value="active">В работе</option><option value="done">Готово</option><option value="blocked">Проблема / блокер</option>';status.value=node.status;
    const url=document.createElement('input');url.type='url';url.value=node.url||'';url.placeholder='https://…';
    body.append(makeField('Название',title),makeField('Тип элемента',kind),contentField,makeField('Теги через запятую',tags),makeField('Статус',status),makeField('Ссылка / источник',url,'Необязательная ссылка на документацию, статью, файл или репозиторий.'));
    const save=makeButton('Сохранить','primary',()=>{node.title=title.value.trim()||`Блок ${node.id}`;node.kind=kind.value;node.content=content.value;node.tags=[...new Set(tags.value.split(',').map(v=>v.trim()).filter(Boolean))].slice(0,16);node.status=status.value;node.url=url.value.trim();closeInspector();renderAll();scheduleSave();});
    const cancel=makeButton('Отмена','',()=>{closeInspector();});
    const remove=makeButton('Удалить','danger',()=>{if(confirm(`Удалить «${node.title}» и связанные с ним связи?`))deleteNode(node.id);});
    openInspector('Свойства блока','ЭЛЕМЕНТ',body,[remove,cancel,save]);
    requestAnimationFrame(()=>title.focus());
  }
  function openEdgeEditor(id){
    const edge=state.edges.find(item=>item.id===id);if(!edge)return;state.editingEdge=id;state.editing=null;
    const from=getNode(edge.from),to=getNode(edge.to);const body=document.createElement('div');
    const endpoints=document.createElement('div');endpoints.className='relation-endpoints';endpoints.innerHTML=`<span>ОТ</span> ${escapeHTML(from?.title||`Блок ${edge.from}`)}<br><span>К</span> ${escapeHTML(to?.title||`Блок ${edge.to}`)}`;
    const relation=document.createElement('select');relation.innerHTML=RELATIONS.map(([key,label])=>`<option value="${key}">${escapeHTML(label)}</option>`).join('');relation.value=edge.relation;
    const label=document.createElement('input');label.type='text';label.maxLength=64;label.value=edge.label||relationLabel(edge.relation);
    const note=document.createElement('textarea');note.value=edge.note||'';note.placeholder='Почему эта связь существует? При каких условиях?';note.style.minHeight='130px';
    const noteField=makeField('Пояснение',note,'В пояснении связи также можно использовать LaTeX-разметку.');const noteTools=makeLatexEditorTools(note,true);const noteHint=noteField.querySelector('.hint');noteField.insertBefore(noteTools.toolbar,noteHint);noteField.insertBefore(noteTools.preview,noteHint);
    relation.addEventListener('change',()=>{if(!label.dataset.custom)label.value=relationLabel(relation.value);});label.addEventListener('input',()=>{label.dataset.custom='1';});
    body.append(endpoints,makeField('Смысл отношения',relation),makeField('Подпись на стрелке',label,'Можно изменить стандартную формулировку на свою.'),noteField);
    const save=makeButton('Сохранить','primary',()=>{edge.relation=relation.value;edge.label=label.value.trim()||relationLabel(relation.value);edge.note=note.value;closeInspector();renderEdges();scheduleSave();});
    const cancel=makeButton('Отмена','',()=>closeInspector());const remove=makeButton('Удалить связь','danger',()=>{state.edges=state.edges.filter(item=>item.id!==id);state.selectedEdge=null;closeInspector();renderEdges();updateStatus();scheduleSave();});
    openInspector('Свойства связи','ОТНОШЕНИЕ',body,[remove,cancel,save]);
  }
  