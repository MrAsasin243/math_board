function fitAll(){
    if(!state.nodes.length){state.zoom=1;state.panX=viewport.clientWidth/2-WORLD_SIZE/2;state.panY=viewport.clientHeight/2-WORLD_SIZE/2;setTransform();return;}
    const rects=state.nodes.map(node=>{const el=nodesLayer.querySelector(`[data-node-id="${node.id}"].node`);return{x:node.x,y:node.y,w:el?.offsetWidth||292,h:el?.offsetHeight||120};});
    const minX=Math.min(...rects.map(r=>r.x)),minY=Math.min(...rects.map(r=>r.y)),maxX=Math.max(...rects.map(r=>r.x+r.w)),maxY=Math.max(...rects.map(r=>r.y+r.h));
    const pad=85,scale=clamp(Math.min((viewport.clientWidth-pad*2)/(maxX-minX||1),(viewport.clientHeight-pad*2)/(maxY-minY||1)),.2,1.35);
    state.zoom=scale;state.panX=(viewport.clientWidth-(maxX-minX)*scale)/2-minX*scale;state.panY=(viewport.clientHeight-(maxY-minY)*scale)/2-minY*scale;setTransform();scheduleSave();
  }
  function addTemplate(name){
    const templates={
      dataset:{nodes:[
        ['dataset','Исходный датасет','Файлы, объём, формат, источник данных. Зафиксировать версию и ограничения.','data'],
        ['target','Целевая переменная','Что именно предсказываем? Как сформирована метка? Есть ли смещение или неоднозначность?','target'],
        ['feature','Признаки','Список признаков, типы, пропуски, распределения и возможные утечки.','features'],
        ['process','Разбиение данных','Train / validation / test. Проверить временную и групповую структуру.','split'],
        ['model','Модель','Базовая модель, алгоритм, параметры и предположения.','model'],
        ['metric','Метрика','Что измеряет score и соответствует ли метрика цели задачи?','metric'],
        ['result','Наблюдения','Результаты экспериментов, ошибки, гипотезы и следующие проверки.','findings']
      ],edges:[[0,1,'contains','содержит целевую переменную'],[0,2,'contains','содержит признаки'],[0,3,'feeds','разбивается на'],[2,4,'feeds','подаётся в'],[1,4,'feeds','задаёт цель'],[3,4,'feeds','обучает на'],[4,5,'evaluates','оценивается метрикой'],[5,6,'produces','даёт результаты']]},
      software:{nodes:[
        ['concept','Требования','Функциональность, ограничения, сценарии использования и критерии готовности.','requirements'],
        ['module','Интерфейс','Экраны, состояния, взаимодействия пользователя и отображение данных.','ui'],
        ['module','Основная логика','Ключевые алгоритмы, правила предметной области и координация компонентов.','core'],
        ['module','API / контракты','Форматы входных и выходных данных, методы, события и ошибки.','api'],
        ['module','Хранение данных','Модель данных, файлы или БД, миграции, резервные копии.','storage'],
        ['process','Тестирование','Модульные, интеграционные и сценарные проверки.','tests'],
        ['result','Риски и решения','Технический долг, узкие места, принятые решения и открытые вопросы.','risks']
      ],edges:[[0,1,'defines','задаёт требования'],[0,2,'defines','задаёт требования'],[1,3,'uses','обращается к'],[2,3,'implements','реализует контракт'],[2,4,'uses','работает с'],[5,1,'evaluates','проверяет'],[5,2,'evaluates','проверяет'],[6,2,'related','ограничивает / влияет на']]},
      topic:{nodes:[
        ['concept','Центральная тема','Какую технологию, метод или концепцию изучаем? Сформулировать границы темы.','topic'],
        ['concept','Определения','Ключевые термины и точные определения. Что обозначает каждый термин?','definitions'],
        ['process','Механизм работы','Из каких этапов состоит процесс? Что является входом, выходом и условием?','mechanism'],
        ['concept','Предпосылки','Какие знания и понятия нужны до изучения этой темы?','prerequisites'],
        ['result','Пример','Конкретный пример применения, желательно с небольшим разбором.','example'],
        ['question','Открытые вопросы','Что пока непонятно? Какие утверждения нужно проверить или вывести?','questions'],
        ['source','Источники','Документация, статьи, книги, лекции и первоисточники.','sources']
      ],edges:[[0,1,'contains','включает понятия'],[0,2,'contains','включает механизм'],[3,0,'depends','требует понимания'],[2,4,'produces','проявляется в примере'],[1,5,'related','порождает вопросы'],[6,1,'supports','определяет термины'],[6,2,'supports','объясняет механизм']]}
    };
    const template=templates[name];if(!template)return;
    const p=screenToWorld(viewport.getBoundingClientRect().left+viewport.clientWidth/2,viewport.getBoundingClientRect().top+viewport.clientHeight/2);const ox=p.x-170,oy=p.y-145;const created=[];
    const positions=[[0,0],[360,0],[360,200],[0,200],[720,0],[720,200],[1080,100]];
    template.nodes.forEach((item,index)=>{const [kind,title,content,tag]=item,[dx,dy]=positions[index]||[index*330,0];const id=state.nextId++;state.nodes.push({id,x:ox+dx,y:oy+dy,title,kind,content,tags:[tag],status:'draft',url:'',aliases:[]});created.push(id);});
    template.edges.forEach(([from,to,relation,label])=>{state.edges.push({id:state.nextEdgeId++,from:created[from],to:created[to],relation,label,note:''});});
    state.selection=created;state.selected=created[0];state.selectedEdge=null;renderAll();fitAll();scheduleSave();showToast(`Добавлен шаблон · ${created.length} блоков · ${template.edges.length} связей`);
  }
  function exportMarkdown(){
    const byId=new Map(state.nodes.map(node=>[node.id,node]));const lines=['# Карта связей','',`Создано: ${new Date().toLocaleString('ru-RU')}`,'',`Элементов: ${state.nodes.length} · Связей: ${state.edges.length}`,'','## Содержание',''];
    for(const node of state.nodes)lines.push(`- [${node.id}] ${node.title} — ${kindLabel(node.kind)}`);
    lines.push('','## Элементы','');
    for(const node of state.nodes){lines.push(`### [${node.id}] ${node.title}`,'',`- Тип: ${kindLabel(node.kind)}`,`- Статус: ${STATUS_LABEL[node.status]||node.status}`);if(node.tags.length)lines.push(`- Теги: ${node.tags.join(', ')}`);if(node.url)lines.push(`- Ссылка: ${node.url}`);lines.push('',node.content||'_Описание не добавлено._','','**Связи:**');const related=state.edges.filter(edge=>edge.from===node.id||edge.to===node.id);if(!related.length)lines.push('- Нет');for(const edge of related){const outgoing=edge.from===node.id,other=byId.get(outgoing?edge.to:edge.from),direction=edge.relation==='equivalent'?'↔':outgoing?'→':'←';lines.push(`- ${direction} ${edge.label}: [${other?.id??'?'}] ${other?.title??'Неизвестный блок'}${edge.note?` — ${edge.note}`:''}`);}lines.push('');}
    return lines.join('\n');
  }
  function downloadFile(filename,content,mime){const blob=new Blob([content],{type:mime});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function handleImport(file){if(!file)return;file.text().then(raw=>{const data=JSON.parse(raw);loadBoard(data);showToast('Карта импортирована');}).catch(error=>showToast('Ошибка импорта: '+error.message));}

  