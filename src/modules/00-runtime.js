(() => {
  'use strict';
  const STORAGE_KEY='knowledge-map-workspace-v3';
  const LEGACY_KEYS=['mathematical-proof-board-v2','light-math-terminal-board-v1'];
  const WORLD_SIZE=5000;
  const $=selector=>document.querySelector(selector);
  const viewport=$('#viewport'),world=$('#world'),nodesLayer=$('#nodesLayer');
  const edgesGroup=$('#edgesGroup'),tempEdge=$('#tempEdge'),emptyHint=$('#emptyHint');
  const inspector=$('#inspector'),inspectorBody=$('#inspectorBody'),inspectorActions=$('#inspectorActions');
  const KIND_INFO={
    concept:{label:'Понятие',color:'#9aadb2'},
    dataset:{label:'Датасет',color:'#86a8c2'},
    feature:{label:'Признак',color:'#7e9eb3'},
    target:{label:'Целевая переменная',color:'#b69d79'},
    process:{label:'Процесс',color:'#b39a7d'},
    module:{label:'Модуль',color:'#9d94b8'},
    model:{label:'Модель',color:'#a79ac5'},
    metric:{label:'Метрика',color:'#91aa91'},
    question:{label:'Вопрос',color:'#c0a475'},
    result:{label:'Результат',color:'#8eaf98'},
    source:{label:'Источник',color:'#a5adb5'},
    code:{label:'Код',color:'#a49ac0'},
    group:{label:'Раздел',color:'#b18f9d'},
    note:{label:'Заметка',color:'#929ba2'}
  };
  const STATUS_LABEL={draft:'черновик',active:'в работе',done:'готово',blocked:'проблема'};
  const RELATIONS=[
    ['related','связано с'],['equivalent','равносильно'],['depends','зависит от'],['contains','содержит'],['part_of','является частью'],
    ['uses','использует'],['produces','порождает'],['derived','получено из'],['supports','подтверждает'],
    ['contradicts','противоречит'],['evaluates','оценивает'],['transforms','преобразует'],['implements','реализует'],
    ['calls','вызывает'],['feeds','передаёт данные в'],['custom','своя формулировка']
  ];
  const state={nodes:[],edges:[],nextId:1,nextEdgeId:1,panX:0,panY:0,zoom:1,selected:null,selection:[],selectedEdge:null,editing:null,editingEdge:null,dragging:null,resizing:null,panning:null,connecting:null,spaceDown:false,saveTimer:null,toastTimer:null};
  const boardChangeListeners=new Set();
  const workspaceLinksByCard=new Map();
  let workspaceLinkHandler=null;
  const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const LATEX_OPTIONS={throwOnError:false,strict:'ignore',trust:false,output:'htmlAndMathml',macros:{'\\R':'\\mathbb{R}','\\N':'\\mathbb{N}','\\Z':'\\mathbb{Z}','\\Q':'\\mathbb{Q}','\\C':'\\mathbb{C}','\\E':'\\mathbb{E}','\\Var':'\\operatorname{Var}','\\Cov':'\\operatorname{Cov}'}};
  function renderLatex(source,display){
    const tex=String(source??'').trim();
    if(!tex)return '';
    if(!window.katex||typeof window.katex.renderToString!=='function')return escapeHTML(display?'\\[ '+tex+' \\]':'\\( '+tex+' \\)');
    try{return window.katex.renderToString(tex,{...LATEX_OPTIONS,displayMode:!!display});}
    catch(error){return '<span class="latex-preview-error" title="'+escapeHTML(error.message)+'">'+escapeHTML(tex)+'</span>';}
  }
  function findUnescaped(source,needle,start){
    let at=start;
    while((at=source.indexOf(needle,at))!==-1){let slashes=0;for(let p=at-1;p>=0&&source[p]==='\\';p--)slashes++;if(slashes%2===0)return at;at+=needle.length;}
    return -1;
  }
  function renderRichText(raw){
    const source=String(raw??'');let htmlOut='',plain='',i=0;
    const flushPlain=()=>{if(plain){htmlOut+=escapeHTML(plain).replace(/\r\n|\r|\n/g,'<br>');plain='';}};
    while(i<source.length){
      if(source.startsWith('```',i)){
        const end=findUnescaped(source,'```',i+3);
        if(end!==-1){flushPlain();const code=source.slice(i+3,end).replace(/^\w+\s*\n/,'');htmlOut+='<pre class="rich-code-block"><code>'+escapeHTML(code)+'</code></pre>';i=end+3;continue;}
      }
      if(source[i]==='`'){
        const end=findUnescaped(source,'`',i+1);
        if(end!==-1&& !source.slice(i+1,end).includes('\n')){flushPlain();htmlOut+='<code class="rich-inline-code">'+escapeHTML(source.slice(i+1,end))+'</code>';i=end+1;continue;}
      }
      let left='',right='',display=false;
      if(source.startsWith('$$',i)){left='$$';right='$$';display=true;}
      else if(source.startsWith('\\[',i)){left='\\[';right='\\]';display=true;}
      else if(source.startsWith('\\(',i)){left='\\(';right='\\)';}
      else if(source[i]==='$'&&source[i+1]!=='$'&&!/\s/.test(source[i+1]||'')){let slashCount=0;for(let p=i-1;p>=0&&source[p]==='\\';p--)slashCount++;if(slashCount%2===0){left='$';right='$';}}
      if(left){
        const begin=i+left.length,end=findUnescaped(source,right,begin);
        const valid=end!==-1&&(left!=='$'||!/[\s]/.test(source[end-1]||''));
        if(valid){flushPlain();const tex=source.slice(begin,end);const rendered=renderLatex(tex,display);htmlOut+=display?'<div class="rich-math-block">'+rendered+'</div>':'<span class="rich-math-inline">'+rendered+'</span>';i=end+right.length;continue;}
      }
      plain+=source[i++];
    }
    flushPlain();
    return htmlOut;
  }
  const kindLabel=kind=>(KIND_INFO[kind]||KIND_INFO.note).label;
  const relationLabel=key=>(RELATIONS.find(item=>item[0]===key)||RELATIONS[0])[1];
  const isFormTarget=()=>['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName);
  function showToast(message){const el=$('#toast');el.textContent=message;el.classList.add('show');clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>el.classList.remove('show'),2100);}
  function pluralRu(n,one,few,many){const x=Math.abs(n)%100,last=x%10;if(x>=11&&x<=14)return many;if(last===1)return one;if(last>=2&&last<=4)return few;return many;}
  function nodeParts(node){return [String(node.content??'')];}
  function getNode(id){return state.nodes.find(node=>node.id===Number(id));}
  function setTransform(){const dpr=window.devicePixelRatio||1;const tx=Math.round(state.panX*dpr)/dpr,ty=Math.round(state.panY*dpr)/dpr;world.style.transform=`translate(${tx}px,${ty}px) scale(${state.zoom})`;$('#zoomLabel').textContent=Math.round(state.zoom*100)+'%';viewport.style.backgroundPosition=`${state.panX}px ${state.panY}px`;viewport.style.backgroundSize=`${30*state.zoom}px ${30*state.zoom}px`;}
  function screenToWorld(clientX,clientY){const rect=viewport.getBoundingClientRect();return{x:(clientX-rect.left-state.panX)/state.zoom,y:(clientY-rect.top-state.panY)/state.zoom};}
  function clamp(value,min,max){return Math.max(min,Math.min(max,value));}
  function serializeBoard(){return{version:3,nodes:state.nodes.map(node=>({...node,tags:[...(node.tags||[])],aliases:[...(node.aliases||[])]})),edges:state.edges.map(edge=>({...edge})),nextId:state.nextId,nextEdgeId:state.nextEdgeId,view:{panX:state.panX,panY:state.panY,zoom:state.zoom}};}
  