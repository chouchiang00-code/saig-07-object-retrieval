'use strict';
const $ = x=>document.getElementById(x);
const $$ = sel=>[...document.querySelectorAll(sel)];
const strokes={
  stat:'M4 20V10M11 20V4M18 20V13M2 20H22',
  history:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v6l4 2',
  download:'M12 3V16M7 11l5 5 5-5M4 17v4h16v-4',
  shield:'M12 2L4 5v6c0 5 5 10 8 11 3-1 8-6 8-11V5zM8 12l3 3 5-6',
  trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  reset:'M4 6v6h6M4 12a8 8 0 1 1 3 6',
  image:'M3 5h18v14H3zM3 15l5-5 7 8M12 15l4-4 5 5M15 8h.01',
  search:'M17 17l5 5M19 11a8 8 0 1 1-16 0a8 8 0 0 1 16 0',
  plus:'M12 5v14M5 12h14',
  close:'M5 5l14 14M19 5L5 19',
  route:'M5 17l7-11 7 11M2 17a3 3 0 1 0 6 0a3 3 0 1 0-6 0M9 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0M16 17a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
};
function icon(key){return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+strokes[key]+'"/></svg>'}
$$('[data-icon]').forEach(el=>el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon)));
let state=null, image=null, rec=null, selected=null, original=false, extra=false, busy=false, timer=0, epoch=0;
let changes=0, supplemental=false;
let confirmedOnly=false, autoThreshold=true, tour=0;
const view=$('source'), dialog=$('dialog');
const pct=n=>(100*n).toFixed(1)+'%';
const msec=n=>n==null?'未测':n.toFixed(1)+' ms';
const when=t=>t==null?'时间缺失':new Date(t+28800000).toISOString().slice(11,19);
const date=t=>t==null?'待补时':new Date(t+28800000).toISOString().slice(0,10);
const point=p=>state.points[p];
const deco=k=>({include:'已确认',exclude:'已排除'})[k]||'待复核';
const coords={A:[173,120],B:[643,98],C:[687,375],D:[208,380]};
const stamp=()=>performance.now();
async function api(path,data){
  let resp;
  try{
    resp=await fetch('/api/'+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{cache:'no-store'});
  }catch{throw Error('本机服务暂时不可达，请启用服务并重试')}
  let res;
  try{res=await resp.json()}catch{throw Error('本机响应异常，请重试')}
  if(!resp.ok||res.ok===false)throw Error(res.error||'处理失败');
  return res;
}
function toast(text,error=false){
  clearTimeout(timer);
  const el=$('flash');el.textContent=text;el.hidden=false;el.className=error?'error':'';
  timer=setTimeout(()=>el.hidden=true,error?5500:3450);
}
function failure(e){toast(e.message||String(e),true)}
function modal(title,html){
  stopTour();$('dialogTitle').textContent=title;
  $('dialogBody').innerHTML=html;
  if(!dialog.open)dialog.showModal();
  $('dialogBody').scrollTop=0;
}
$('close').onclick=()=>dialog.close();
dialog.onclick=e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()}};
function setBusy(v,label=''){
  busy=v;if(v)stopTour();
  $('run').innerHTML=icon('search')+(v?'本机检索中…':label||(rec?'强制重新推理':'检索四点位'));
  for(const el of [$('choose'),$('clear'),$('reset'),$('run'),$('add'),$('moreSamples'),$('threshold'),$('autoThreshold'),$('history'),...$$('.example')])el.disabled=v;
  $('run').disabled=v||!image;
  $('reset').disabled=v||!image;
  $('run').setAttribute('aria-busy',String(v));
}
async function updateState(){
  state=await api('state');
  $('bankInfo').textContent='图库 '+state.total+' 张 · 4 个模拟点位'+(state.unknown?' · '+state.unknown+' 张待补时':'');
  $('health').title='模型已加载 · '+state.provider;
}
function showBox(){
  if(!image||!view.naturalWidth||!view.naturalHeight)return;
  const frame=$('drop'), scale=Math.min(frame.clientWidth/view.naturalWidth,frame.clientHeight/view.naturalHeight);
  const w=scale*view.naturalWidth,h=scale*view.naturalHeight;
  Object.assign($('surface').style,{width:w+'px',height:h+'px'});
  const [x,y,r,b]=image.box;
  Object.assign($('box').style,{left:x*100+'%',top:y*100+'%',width:(r-x)*100+'%',height:(b-y)*100+'%'});
}
new ResizeObserver(showBox).observe($('drop'));
function newContext(){
  resetOrdering();
  changes++;supplemental=false;stopTour();rec=null;selected=null;original=false;confirmedOnly=false;extra=false;
  draw();
}
function sampleHTML(s,i){
  return '<button class="example '+(image?.sample===s.id?'selected':'')+'" data-sample="'+s.id+'" title="样例 '+(i+1)+' · '+s.title+'"><img src="/img/'+s.id+'" alt=""><span>'+s.title+(i>2?' '+(i+1):'')+'</span></button>'
}
function samples(all=false){
  const list=all?state.samples:state.samples.slice(0,3);
  const html=list.map(sampleHTML).join('');
  if(all)modal('合成样例 · 9 个独立查询','<p>选一张图片后可调整选框。合成衣装为无头服装图，外部人员图已禁用。</p><div class="sampleGrid">'+html+'</div>');
  else $('examples').innerHTML=html;
  $$(all?'.sampleGrid button':'#examples button').forEach(b=>b.onclick=()=>{dialog.close();chooseSample(b.dataset.sample).catch(failure)});
}
async function preview(input){
  if(busy)return;
  const flag=++epoch;
  const check=new Image();
  check.src=input.url;
  try{await check.decode()}catch{if(input.file)URL.revokeObjectURL(input.url);throw Error('图片无法解码，未替换当前画面，请重新换图')}
  if(check.naturalWidth*check.naturalHeight>16000000||Math.min(check.naturalWidth,check.naturalHeight)<28){
    if(input.file)URL.revokeObjectURL(input.url);
    throw Error('图片尺寸不符，短边须至少 28 像素，总像素不超过 1600 万')
  }
  if(flag!==epoch){if(input.file)URL.revokeObjectURL(input.url);return}
  if(image?.file)URL.revokeObjectURL(image.url);
  image=input;if(autoThreshold)thresholdUI(true);
  view.src=input.url;
  await view.decode();
  $('surface').hidden=false;$('placeholder').hidden=true;
  $('permission').hidden=!image.file;$('agree').checked=false;
  $('cropHint').textContent=image.mode==='garment'?'仅限合成衣装局部':'拖动框选物品';
  samples();showBox();newContext();setBusy(false);
}
async function chooseSample(key){
  const s=state.samples.find(v=>v.id===key);
  if(!s)throw Error('样例不存在');
  return preview({sample:s.id,mode:s.mode,origin:s.box.slice(),box:s.box.slice(),url:'/img/'+s.id});
}
async function chooseFile(file){
  if(!file)return;
  if(file.size>10*1024*1024||!file.size)throw Error('文件为空或超过 10 MB，请换图');
  if(!/^image\/(png|jpeg|webp)$/.test(file.type))throw Error('只接收 JPG、PNG、WebP 静态图片');
  return preview({file,mode:'object',box:[0,0,1,1],origin:[0,0,1,1],url:URL.createObjectURL(file)});
}
function clearPreview(clearResult=true){
  ++epoch;
  if(image?.file)URL.revokeObjectURL(image.url);
  image=null;view.removeAttribute('src');$('file').value='';
  $('surface').hidden=true;$('placeholder').hidden=false;$('permission').hidden=true;
  $('cropHint').textContent='仅限合规物品图';
  thresholdUI(true);
  if(state)samples();
  setBusy(false);
  if(clearResult)newContext();
}
$('file').onchange=e=>{chooseFile(e.target.files[0]).catch(failure);e.target.value=''};
$('choose').onclick=()=>$('file').click();
$('drop').onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();$('choose').click()}};
$('drop').onclick=()=>{if(!image)$('choose').click()};
$('moreSamples').onclick=()=>samples(true);
$('clear').onclick=()=>{clearPreview();toast('已清空当前画面，复核记录可在历史中管理')};
$('reset').onclick=()=>{if(image){image.box=image.origin.slice();showBox();newContext()}};
function thresholdUI(automatic,value=state?.policy.threshold||.82){
  autoThreshold=automatic;
  $('threshold').value=String(Math.round(value*100));
  $('minVal').textContent=$('threshold').value+'%';
  $('autoThreshold').classList.toggle('on',automatic);
  $('autoThreshold').textContent=automatic?'自动下限':'恢复自动';
  $('autoThreshold').setAttribute('aria-pressed',String(automatic));
}
$('autoThreshold').onclick=()=>{thresholdUI(true);if(rec&&image)$('run').innerHTML=icon('search')+'按自动下限检索'};
$('threshold').oninput=e=>{thresholdUI(false,Number(e.target.value)/100);if(rec&&image)$('run').innerHTML=icon('search')+'按新下限检索'};
for(const type of ['dragenter','dragover','drop','dragleave']){
  $('drop').addEventListener(type,e=>{
    e.preventDefault();$('drop').classList.toggle('drag',type==='dragenter'||type==='dragover');
    if(type==='drop'&&!busy)chooseFile(e.dataTransfer.files[0]).catch(failure)
  });
}
let drag=null;
function pointer(e){
  const r=$('surface').getBoundingClientRect();
  const t=image.mode==='garment'?image.origin:[0,0,1,1];
  return [Math.max(t[0],Math.min(t[2],(e.clientX-r.left)/r.width)),Math.max(t[1],Math.min(t[3],(e.clientY-r.top)/r.height))];
}
$('surface').onpointerdown=e=>{
  if(busy||!image||e.button!==0)return;
  e.preventDefault();$('surface').setPointerCapture(e.pointerId);drag={xy:pointer(e),old:image.box,id:e.pointerId};
};
$('surface').onpointermove=e=>{
  if(!drag||!image||e.pointerId!==drag.id)return;
  const [x,y]=drag.xy,[r,b]=pointer(e);
  image.box=[Math.min(x,r),Math.min(y,b),Math.max(x,r),Math.max(y,b)];
  showBox();
};
function endDrag(e){
  if(!drag||!image||e.pointerId!==drag.id)return;
  const [x,y,r,b]=image.box;
  if((r-x)*view.naturalWidth<28||(b-y)*view.naturalHeight<28||e.type==='pointercancel'){
    image.box=drag.old;toast('选区过小，已保留原框')
  }else if(image.box!==drag.old)newContext();
  drag=null;showBox();
}
$('surface').onpointerup=endDrag;$('surface').onpointercancel=endDrag;
function payload(){
  if(!image)throw Error('请先换图或选择样例');
  if(image.file&&!$('agree').checked)throw Error('请先确认图像权限与内容限制');
  const o={mode:image.mode,consent:true,box:image.box.slice()};
  if(!autoThreshold)o.threshold=Number($('threshold').value)/100;
  if(!image.file)return Promise.resolve({...o,sample:image.sample});
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve({...o,image:reader.result});
    reader.onerror=()=>reject(Error('读取图片失败，请重试'));
    reader.readAsDataURL(image.file);
  });
}
function row(id){return rec?.ranking.find(r=>r.id===id)}
function steps(){return !rec?[]:original?rec.route:confirmedOnly?rec.confirmed_route:rec.reviewed_route}
function candidateIds(){return rec?(original?rec.result_ids:confirmedOnly?rec.confirmed_ids:rec.reviewed_ids):[]}
function blank(key,title,hint){return '<div class="empty">'+icon(key)+'<b>'+title+'</b><span>'+hint+'</span></div>'}
function activeLabel(r){return !original&&r.decision?deco(r.decision):r.auto?r.priority?'优先核对':'待复核':r.supplement?'建议补查':'未入选'}
function chip(r){
  const x=activeLabel(r);
  return '<span class="chip '+({'优先核对':'priority','待复核':'amber','已确认':'yes','已排除':'no'}[x]||'')+'">'+x+'</span>'
}
function instants(){
  const groups=[];
  for(const s of steps()){
    if(!groups.length||groups.at(-1)[0].ts_ms!==s.ts_ms)groups.push([]);
    groups.at(-1).push(s);
  }
  return groups;
}
function stopTour(){
  clearInterval(tour);tour=0;
  $('play').textContent='按时回看';$('play').setAttribute('aria-pressed','false');
}
function jump(direction){
  const groups=instants();
  if(!groups.length)return stopTour();
  const pos=groups.findIndex(g=>g.some(s=>s.id===selected));
  const n=pos<0?0:(pos+direction+groups.length)%groups.length;
  selected=groups[n][0].id;refreshSelection(true);
  if(tour&&n===groups.length-1)stopTour();
}
$('prevStep').onclick=()=>{stopTour();jump(-1)};
$('nextStep').onclick=()=>{stopTour();jump(1)};
$('play').onclick=()=>{
  if(tour)return stopTour();
  const groups=instants();if(!groups.length)return;
  selected=groups[0][0].id;refreshSelection(true);
  if(groups.length>1){
    $('play').textContent='暂停回看';$('play').setAttribute('aria-pressed','true');
    tour=setInterval(()=>jump(1),1750);
  }
};
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopTour()});
function refreshSelection(scroll=false){
  const r=row(selected);
  $$('.candidate,.timecard').forEach(el=>el.classList.toggle('selected',el.dataset.id===selected));
  const groups=instants(),gi=groups.findIndex(g=>g.some(s=>s.id===selected)),current=groups[gi]||[];
  $$('.marker').forEach(el=>el.classList.toggle('focus',current.some(x=>x.point===el.dataset.point)));
  $$('.timecard').forEach(el=>el.classList.toggle('sameInstant',current.length>1&&current.some(x=>x.id===el.dataset.id)));
  $$('.legLine').forEach(el=>el.classList.toggle('highlight',el.dataset.dest===selected));
  $('stepLabel').textContent=gi<0?'连线只表示时间先后':(gi+1)+' / '+groups.length+'　'+when(r.ts_ms)+'　'+current.map(s=>s.point).join('、')+(current.length>1?' 同刻':'');
  $('stepLabel').classList.toggle('live',gi>=0);
  for(const k of ['prevStep','nextStep','play'])$(k).disabled=groups.length<2;
  for(const k of ['working','original','confirmed']){
    $(k).setAttribute('aria-pressed',String($(k).classList.contains('on')));
  }
  if(scroll){
    for(const [id,selector] of [['list','.candidate.selected'],['timeline','.timecard.selected']]){
      const host=$(id),n=host.querySelector(selector);if(!n)continue;
      if(id==='list')host.scrollTop+=n.getBoundingClientRect().top-host.getBoundingClientRect().top-10;
      else host.scrollLeft+=n.getBoundingClientRect().left-host.getBoundingClientRect().left-10;
    }
  }
  $('inspect').disabled=!r;
  $('chosenInfo').textContent=r?[r.point+' '+point(r.point),r.ts_ms==null?'待补时':date(r.ts_ms)+' '+when(r.ts_ms),pct(r.score),activeLabel(r)].join(' · '):'点击点位、箭头或时间卡查看图片';
}
function select(id,open=false){stopTour();selected=id;refreshSelection(true);if(open)inspect()}
function drawMap(){
  const seq=steps(),ids=candidateIds(),counts={};
  seq.forEach(s=>{(counts[s.ts_ms]??=[]).push(s)});
  let svg='<defs><marker id="arr" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto"><path d="M0 0L8 4.5 0 9 1.5 4.5Z" fill="#087565"/></marker></defs>';
  const used={};
  const paths=[],captions=[],placed=[];
  for(let i=1;i<seq.length;i++){
    const a=seq[i-1],b=seq[i];
    // A tied instant has no unique predecessor or successor. Do not invent one.
    if(counts[a.ts_ms].length>1||counts[b.ts_ms].length>1)continue;
    const key=[a.point,b.point].sort().join('');
    const n=used[key]||0;used[key]=n+1;
    let [x,y]=coords[a.point],[r,d]=coords[b.point];
    let path,lx,ly;
    if(a.point===b.point){
      const shift=y<200?1:-1;
      const radius=118+48*(n%4);
      path='M '+(x+20)+' '+y+' c '+radius+' 0 '+radius+' '+(shift*(106+25*n))+' 13 '+(shift*39);
      lx=x+24+radius*.75;ly=y+shift*(45+9*n);
    }else{
      const len=Math.hypot(r-x,d-y),vx=(r-x)/len,vy=(d-y)/len;
      const bend=26+(n%4)*31;
      const mx=(x+r)/2-vy*bend,my=(y+d)/2+vx*bend;
      path='M '+(x+vx*25)+' '+(y+vy*25)+' Q '+mx+' '+my+' '+(r-vx*41)+' '+(d-vy*41);
      let clearance=-1;
      for(const t of [.40,.59,.33,.68,.48,.75,.25]){
        const u=1-t;
        const px=u*u*(x+vx*25)+2*u*t*mx+t*t*(r-vx*41);
        const py=u*u*(y+vy*25)+2*u*t*my+t*t*(d-vy*41);
        const dist=Math.min(250,...placed.map(([qx,qy])=>Math.hypot(px-qx,py-qy)));
        if(dist>clearance){clearance=dist;lx=px;ly=py}
        if(dist>=52)break;
      }
    }
    placed.push([lx,ly]);
    const reviewed=!original&&row(a.id)?.decision==='include'&&row(b.id)?.decision==='include';
    const label=a.point+' → '+b.point+' · '+when(b.ts_ms);
    svg+='<path d="'+path+'" stroke="#fff" stroke-width="10" fill="none" opacity=".92"/>'+
      '<path class="legLine" data-dest="'+b.id+'" d="'+path+'" fill="none" stroke="#087565" stroke-width="5" '+(reviewed?'':'stroke-dasharray="11 6"')+' marker-end="url(#arr)"/>';
    captions.push('<circle cx="'+lx+'" cy="'+ly+'" r="15" fill="#087565" stroke="white" stroke-width="2"/>'+
      '<text x="'+lx+'" y="'+(ly+6)+'" text-anchor="middle" font-size="17" font-family="Arial" fill="white">'+i+'</text>');
    paths.push('<path tabindex="0" role="button" class="hit" aria-label="'+label+'" d="'+path+'" fill="none" stroke="transparent" stroke-width="29" data-id="'+b.id+'"><title>'+label+'</title></path>');
  }
  $('routes').innerHTML=svg+captions.join('')+paths.join('');
  for(const path of $$('.hit')){
    path.onclick=()=>select(path.dataset.id,true);
    path.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();select(path.dataset.id,true)}};
  }
  $('markers').innerHTML=Object.entries(coords).map(([p,[x,y]])=>{
    const matches=ids.map(row).filter(r=>r.point===p);
    const cls=matches.length?(original||matches.some(r=>r.decision!=='include')?'pending':'verified'):'absent';
    return '<button class="marker '+cls+'" data-point="'+p+'" style="left:'+(x/9.2)+'%;top:'+(y/5.3)+'%" title="'+p+' '+point(p)+' · '+matches.length+' 张"><b>'+p+'</b><span>'+point(p)+'</span>'+(matches.length?'<em>'+matches.length+'</em>':'')+'</button>'
  }).join('');
  $$('.marker').forEach(el=>el.onclick=()=>{
    const p=el.dataset.point;
    const matches=ids.map(row).filter(r=>r.point===p).sort((a,b)=>(a.ts_ms??Infinity)-(b.ts_ms??Infinity));
    if(!matches.length)return toast(p+' '+point(p)+' · 图库 '+state.point_counts[p]+' 张，当前路线无候选');
    const prev=matches.findIndex(r=>r.id===selected);
    select(matches[Math.max(0,prev)].id,true);
  });
  const n=new Set(seq.map(s=>s.point)).size;
  $('coverage').textContent=rec?'已定时 '+seq.length+' 张 · 覆盖 '+n+'/4 点位':'四点位已配置';
}
function drawTimeline(){
  const seq=steps();
  const tied=seq.some((s,i)=>i>0&&s.ts_ms===seq[i-1].ts_ms);
  const dates=new Set(seq.map(s=>date(s.ts_ms)));
  $('timeDesc').textContent=tied?'同刻并列，略去歧义连线':seq.length?seq.length+' 张 · 时间升序':'按模拟时间排序';
  $('timeline').innerHTML=seq.length?seq.map((s,i)=>{
    const prev=seq[i-1];
    const isStay=prev&&prev.point===s.point&&prev.ts_ms!==s.ts_ms&&prev.ts_ms!==seq[i-2]?.ts_ms&&s.ts_ms!==seq[i+1]?.ts_ms;
    return '<button data-id="'+s.id+'" class="timecard '+(s.ts_ms===seq[i+1]?.ts_ms?'tied':'')+'" title="'+date(s.ts_ms)+' '+when(s.ts_ms)+'"><img src="/img/'+s.id+'" alt="'+s.point+' 点候选">'+
      '<strong><b>'+s.point+'</b>'+(isStay?'同点再现':point(s.point))+'</strong><time>'+(dates.size>1?date(s.ts_ms).slice(5)+' ':'')+when(s.ts_ms)+'</time></button>';
  }).join(''):blank('route',rec?'暂无可排序的时间点':'等待检索结果',rec?(rec.pending?'候选待核对，确认后按时间加入路线':'核对相似度下限和图片时间'):'候选图片将按时间顺序排列');
  const waiting=candidateIds().map(row).filter(r=>r.ts_ms===null);
  $('unknown').hidden=!waiting.length;
  $('unknown').innerHTML='待补时，未连线 '+waiting.map(r=>'<button data-id="'+r.id+'">'+r.point+' · '+pct(r.score)+'</button>').join('');
  $$('.timecard,#unknown button').forEach(el=>el.onclick=()=>select(el.dataset.id,true));
}
// Session-local display order. rec.ranking and both route arrays remain untouched.
const ordering={mode:'',data:null,serial:0,loading:false};
const orderLabels={positive:'参考确认',negative:'参考排除',both:'综合参考'};
const orderTips={
  positive:'与确认图越相似，待核位置越靠前。',
  negative:'与排除图越不相似，待核位置越靠前。',
  both:'按近确认与近排除的余弦差值降序。'
};
function resetOrdering(){
  ordering.serial++;ordering.mode='';ordering.data=null;ordering.loading=false;
}
function optionsForOrder(){
  const rows=rec?.ranking||[];
  const yes=rows.filter(r=>r.decision==='include').length;
  const no=rows.filter(r=>r.decision==='exclude').length;
  const pending=rows.filter(r=>r.auto&&!r.decision);
  const ready=!!rec&&!original&&!confirmedOnly&&!extra&&pending.length>=2;
  return {yes,no,pending,ready,positive:ready&&yes>0,negative:ready&&no>0,both:ready&&yes>0&&no>0};
}
function orderToolbar(){
  const info=optionsForOrder();
  $('feedback').hidden=!(info.ready&&(info.yes+info.no>0));
  for(const button of $$('#feedback [data-order]')){
    const mode=button.dataset.order;
    button.disabled=ordering.loading||!info[mode]||busy;
    button.setAttribute('aria-pressed',String(mode===ordering.mode));
    button.title=info[mode]?orderTips[mode]:'请先'+({positive:'确认一张候选',negative:'排除一张候选',both:'至少确认一张且排除一张'})[mode];
  }
  $('resetOrder').disabled=!ordering.mode&&!ordering.loading;
  $('orderNote').textContent=ordering.loading?'本机计算相似度…':ordering.mode?
    orderTips[ordering.mode]+'仅换序，原分不变。':
    '已确认 '+info.yes+' · 已排除 '+info.no+'，可参考复核调整待核顺序。';
}
function pendingOrder(rows){
  const data=ordering.data,mode=ordering.mode;
  if(!data||!mode||!rec||data.id!==rec.id||data.revision!==rec.revision||!optionsForOrder()[mode])return rows;
  const byKey=new Map(rows.map(r=>[r.id,r]));
  const ids=data.orders[mode];
  if(!Array.isArray(ids))return rows;
  let index=0;
  return rows.map(r=>r.auto&&!r.decision?byKey.get(ids[index++]):r);
}
function orderHint(r){
  const values=ordering.data?.comparisons[r.id],mode=ordering.mode;
  if(!values||!mode||!r.auto||r.decision)return '';
  const sign=v=>(v>=0?'+':'')+v.toFixed(3);
  const label=mode==='both'?'余弦差 '+sign(values.margin):mode==='positive'?'近确认 '+values.positive.cos.toFixed(3):'近排除 '+values.negative.cos.toFixed(3);
  return '<button type="button" class="orderEvidence" data-act="evidence" title="查看参考图与计算依据">'+label+' ↗</button>';
}
function inspectOrder(id){
  const r=row(id),e=ordering.data?.comparisons[id];
  if(!r||!e||!ordering.mode)return;
  const tile=(k,label,detail)=>{
    const item=row(k);
    return '<div><img src="/img/'+item.id+'" alt="'+label+'"><b>'+label+' · '+item.point+'</b><small>'+detail+'</small></div>';
  };
  let panels=tile(r.id,'待核图片','原分 '+pct(r.score));
  if(e.positive&&ordering.mode!=='negative')panels+=tile(e.positive.id,'近确认图','余弦 '+e.positive.cos.toFixed(4));
  if(e.negative&&ordering.mode!=='positive')panels+=tile(e.negative.id,'近排除图','余弦 '+e.negative.cos.toFixed(4));
  modal('复核排序依据','<div class="orderPhotos">'+panels+'</div><p>'+orderTips[ordering.mode]+
    (ordering.mode==='both'?'本图差值 '+e.margin.toFixed(4)+'。':'')+
    '参考图取本次复核中与待核图片最接近的一张。业务分数、入选状态和时间线不变。外观相似不证明是同一物品。</p>');
}
function redrawOrder(){
  drawList();refreshSelection();$('list').scrollTop=0;
}
async function useOrdering(mode){
  if(!mode||!optionsForOrder()[mode]||busy)return;
  const ticket=++ordering.serial,id=rec.id,rev=rec.revision;
  ordering.loading=true;orderToolbar();
  try{
    const data=await api('review-order/'+id+'?revision='+rev);
    if(ticket!==ordering.serial||id!==rec?.id||rev!==rec.revision)return;
    const expected=optionsForOrder().pending.map(r=>r.id);
    const ids=data.orders?.[mode];
    if(data.id!==id||data.revision!==rev||!Array.isArray(ids)||ids.length!==expected.length||
       new Set(ids).size!==ids.length||!ids.every(k=>expected.includes(k)&&data.comparisons[k])){
      throw Error('待核项已变更，保留原序，请重新打开记录');
    }
    ordering.mode=mode;ordering.data=data;ordering.loading=false;
    redrawOrder();
  }catch(e){
    if(ticket!==ordering.serial)return;
    resetOrdering();redrawOrder();failure(e);
  }
}
$$('#feedback [data-order]').forEach(b=>b.onclick=()=>useOrdering(b.dataset.order));
$('resetOrder').onclick=()=>{resetOrdering();redrawOrder();toast('已恢复原排序，复核决定保持不变')};
$('feedbackHelp').onclick=()=>modal('待核图排序说明',
  '<p>使用已有的 512 维图库视觉向量。仅重新排列自动候选中尚未复核的图片，已确认和已排除图片保留位置。原始分数、路线、导出和评测结果不会改变。</p>'+
  '<p><b>参考确认</b>　按与最近确认图的余弦相似度从高到低排列。</p>'+
  '<p><b>参考排除</b>　按与最近排除图的余弦相似度从低到高排列。</p>'+
  '<p><b>综合参考</b>　用最近确认图的相似度减去最近排除图的相似度，差值大的优先。同分沿用原序。点击候选卡的数值可看参考图。</p>'+
  '<p>仅当前复核界面使用。点“恢复原序”、切换视图或打开另一条记录即可退出。错误复核可能导致不恰当的排序，请按原图逐一查看。</p>');
function drawList(){
  const host=$('list'),source=confirmedOnly?(rec?.ranking||[]).filter(r=>r.decision==='include'):rec?.ranking||[];
  orderToolbar();
  const rows=supplemental?rec.suggested_ids.map(row).filter(Boolean):pendingOrder(source);
  $('supplement').hidden=!rec?.suggested_ids?.length||original||confirmedOnly;
  $('supplement').textContent=supplemental?'退出补查':'补查 '+(rec?.suggested_ids?.length||0);
  $('supplement').title='查看视觉余弦较高但落在原始候选外的图片。人工加入前不改动路线。';
  $('supplement').setAttribute('aria-pressed',String(supplemental));
  const ordinal=new Map(source.map((r,i)=>[r.id,i+1]));
  const ids=candidateIds();
  $('matchCount').textContent=rows.length;
  $('summary').hidden=!rec;
  if(rec){
    const n=rec.priority_ids.length, m=rec.result_ids.length;
    $('summary').innerHTML='<span>原始 '+m+' 张　<b>优先 '+n+'</b>　已确认 '+rec.confirmed_ids.length+'</span><strong>规则 ↗</strong>';
    $('summary').title='点开查看分层依据与原始候选。相似度不是概率。';
  }

  $('auditInfo').textContent=rec?(confirmedOnly?'已确认 '+ids.length+' 张 · 待复核 '+rec.pending+' 张':original?'原始自动结果 · 只读':rec.pending+' 张待复核 · '+rec.revision+' 次操作'):'未开始复核';
  $('sortHint').textContent=rec?(confirmedOnly?'已确认 · 相似度降序':extra?'全库复核 · 相似度降序':'有效下限 '+pct(rec.query.effective)+' · 降序'):'按相似度从高到低';
  if(supplemental)$('sortHint').textContent='另核 · 余弦降序';
  if(ordering.mode)$('sortHint').textContent=orderLabels[ordering.mode]+' · 图角为原序号';
  $('extra').textContent=extra&&!supplemental?'收起全库':'查找漏图';
  $('extra').disabled=!rec||(!extra&&!rec.extra_count)||original||confirmedOnly;
  if(!rows.length){
    host.innerHTML=confirmedOnly?blank('shield','还没有已确认图片','在筛选路线中逐张确认'):blank('search',rec?'没有符合下限的候选':'选择图片开始检索',rec?'调整下限，或查找漏图':'查看外观相似度，逐张确认或排除');
    return;
  }
  host.innerHTML=rows.map((r,i)=>{
    let actions='';
    if(original)actions='<button data-act="view">查看自动候选</button>';
    else if(r.decision)actions='<button data-act="undo">撤销'+(r.decision==='exclude'?'排除':'确认')+'</button>';
    else if(!r.auto)actions='<button data-act="include">加入路线</button>';
    else actions='<button data-act="include">确认</button><button data-act="exclude">排除</button>';
    return '<article tabindex="0" class="candidate '+(!original&&r.decision==='exclude'?'excluded':'')+'" data-id="'+r.id+'">'+
      '<button class="thumb" title="查看原图与选框"><img src="/img/'+r.id+'" alt="'+r.point+' 点外观"><span>'+String(ordinal.get(r.id)).padStart(2,'0')+'</span></button>'+
      '<div><div class="rowTop"><span><b>'+r.point+'</b>'+point(r.point)+'</span><strong>'+pct(r.score)+'</strong></div>'+
      '<div class="rowMid"><time>'+(supplemental?'余弦 '+r.cos.toFixed(3):when(r.ts_ms))+'</time>'+chip(r)+'</div>'+orderHint(r)+'<div class="rowBottom">'+actions+'</div></div></article>';
  }).join('');
  $$('.candidate').forEach(el=>{
    el.onclick=e=>{
      const id=el.dataset.id,action=e.target.closest('[data-act]')?.dataset.act;
      if(action==='evidence')return inspectOrder(id);
      if(action&&action!=='view')return revise(action,id).catch(failure);
      select(id,!!e.target.closest('.thumb')||action==='view');
    };
    el.onkeydown=e=>{if(e.key==='Enter'&&e.target===el)select(el.dataset.id,true)};
  });
}
function draw(){
  if(!state)return;
  $('original').disabled=!rec;$('working').disabled=!rec;$('confirmed').disabled=!rec;
  $('original').classList.toggle('on',original);$('working').classList.toggle('on',!original&&!confirmedOnly);$('confirmed').classList.toggle('on',confirmedOnly);
  $('undoAll').disabled=!rec||original||!rec.ranking.some(r=>r.decision);
  $('encoding').disabled=!rec;$('latency').disabled=!rec;$('export').disabled=!rec;
  $('latency').textContent=rec?'推理 · '+(rec.timings.elapsed_ms?msec(rec.timings.elapsed_ms):'详情')+' ↗':'耗时明细';
  drawMap();drawTimeline();drawList();refreshSelection();
}
async function run(){
  if(!image||busy)return;
  const t=stamp();
  setBusy(true);
  try{
    const request=await payload();
    const out=await api('search',request);
    const received=stamp();
    changes++;supplemental=false;resetOrdering();rec=out;selected=rec.reviewed_route[0]?.id||rec.result_ids[0]||null;original=false;confirmedOnly=false;extra=false;
    thresholdUI(rec.query.adaptive,rec.query.threshold);
    draw();$('list').scrollTop=0;$('timeline').scrollLeft=0;
    await Promise.all($$('#list img,#timeline img,#plan').map(pic=>pic.decode()));
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    const ready=stamp();
    const timing=await api('timing',{record:rec.id,elapsed_ms:ready-t,render_ms:ready-received,
      transfer_ms:Math.max(0,received-t-rec.timings.backend_ms)});
    rec.timings=timing.timings;
    $('latency').textContent='推理 · '+msec(rec.timings.elapsed_ms)+' ↗';
    $('latency').title='提交到结果可见，查看耗时与特征输入';
    setBusy(false);
    if(window.innerWidth<700)$('map').scrollIntoView({block:'center'});
  }catch(e){setBusy(false,'重试检索');failure(e)}
}
$('run').onclick=run;
async function revise(action,id){
  if(!rec||busy)return;
  const ticket=++changes;stopTour();const old=$('list').scrollTop,x=$('timeline').scrollLeft;
  const result=await api('review',{record:rec.id,id,action,revision:rec.revision,extra});
  if(result.id!==rec?.id||ticket!==changes||result.revision<rec.revision)return;
  const priorMode=ordering.mode;
  resetOrdering();rec=result;original=false;
  selected=candidateIds().includes(id)?id:steps()[0]?.id||candidateIds()[0]||null;
  draw();$('list').scrollTop=old;$('timeline').scrollLeft=x;
  if(priorMode&&optionsForOrder()[priorMode])useOrdering(priorMode);
  toast({exclude:'已排除并重排路线，原始结果保留',include:'已人工确认并更新路线',reset:'已恢复分层路线，历史操作仍保留',undo:'已撤销该图的复核操作'}[action]);
}
$('undoAll').onclick=()=>revise('reset',null).catch(failure);
async function changeView(useOriginal,showAll,confirmed=false,suggest=false){
  stopTour();
  if(!rec||busy)return;
  const ticket=++changes;
  const result=await api('record/'+rec.id+(showAll?'?extra=1':''));
  if(result.id!==rec?.id||ticket!==changes||result.revision<rec.revision)return;
  resetOrdering();rec=result;supplemental=suggest;extra=showAll;original=useOriginal;confirmedOnly=confirmed;
  if(original)rec.ranking=rec.ranking.filter(r=>r.auto);
  if(supplemental)selected=rec.suggested_ids[0];else if(!candidateIds().includes(selected))selected=steps()[0]?.id||candidateIds()[0]||null;
  draw();$('list').scrollTop=0;
}
$('confirmed').onclick=()=>changeView(false,false,true).catch(failure);
$('original').onclick=()=>changeView(true,false).catch(failure);
$('working').onclick=()=>changeView(false,false).catch(failure);
$('supplement').onclick=()=>changeView(false,!supplemental,false,!supplemental).catch(failure);
$('extra').onclick=()=>changeView(false,!extra||supplemental).catch(failure);
function inspect(){
  const r=row(selected);if(!r)return;
  const [x,y,b,d]=r.box;
  const visible=candidateIds().map(row).filter(n=>n.point===r.point).sort((a,b)=>(a.ts_ms??Infinity)-(b.ts_ms??Infinity));
  const idx=visible.findIndex(n=>n.id===r.id);
  const cycle=visible.length>1&&idx>=0;
  modal(r.point+' · '+point(r.point)+'　'+when(r.ts_ms),'<div class="smallRow"><b>外观相似度 '+pct(r.score)+'</b>'+chip(r)+'</div>'+
    '<div class="paired"><div><img src="/api/focus/'+rec.id+'" alt="查询编码裁片"><b>查询裁片</b></div><div><canvas width="224" height="224" id="peer"></canvas><b>候选裁片</b></div><div><p><b>'+(r.reason||'待核图')+'</b><br>请比较形状、口袋、拉链与材质。</p><p>图像 '+r.cos.toFixed(3)+'<br>色彩 '+r.tone.toFixed(3)+'<br>纹理 '+r.texture.toFixed(3)+'</p></div></div>'+
    '<div class="figure"><img id="fullImage" src="/img/'+r.id+'" alt="选中的原图"><div class="roi" style="left:'+x*100+'%;top:'+y*100+'%;width:'+(b-x)*100+'%;height:'+(d-y)*100+'%"></div></div>'+
    '<p>'+(r.source==='synthetic'?'合成场景 · 绿框内为外观特征输入':'本机导入 · 仅留选中裁片')+' · '+date(r.ts_ms)+' '+when(r.ts_ms)+' UTC+8（模拟）<br>图像余弦 '+r.cos.toFixed(4)+' · 色彩相似度 '+r.tone.toFixed(4)+' · 图片编号 '+r.id.slice(0,12)+'</p>'+
    (cycle?'<button id="cyclePoint" class="outline wide">同点下一张　'+(idx+1)+' / '+visible.length+'</button>':'')+
    (!original?'<div class="pairActions"><button id="reviewPoint" class="wide muted">'+(r.decision?'撤销复核':r.auto?'确认此候选':'加入路线')+'</button>'+(!r.decision&&r.auto?'<button id="removePoint" class="wide outline">排除此图</button>':'')+'</div>':''));
  if($('removePoint'))$('removePoint').onclick=()=>{dialog.close();revise('exclude',r.id).catch(failure)};
  const full=$('fullImage'),canvas=$('peer');
  full.decode().then(()=>{
    const [l,t,right,bottom]=r.box.map((v,i)=>Math.round(v*(i%2?full.naturalHeight:full.naturalWidth)));
    canvas.getContext('2d').drawImage(full,l,t,right-l,bottom-t,0,0,224,224);
  }).catch(failure);
  if(cycle)$('cyclePoint').onclick=()=>select(visible[(idx+1)%visible.length].id,true);
  if($('reviewPoint'))$('reviewPoint').onclick=()=>{dialog.close();revise(r.decision?'undo':'include',r.id).catch(failure)};
}
$('inspect').onclick=inspect;


const metric=(data)=>'<div class="metric">'+data.map(([name,value])=>'<div>'+name+'<b>'+value+'</b></div>').join('')+'</div>';
const table=(head,rows)=>'<table><thead><tr>'+head.map(v=>'<th>'+v+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
function details(){
  if(!rec)return;
  const t=rec.timings,q=rec.query,p=q.parameters;
  const formula='图像余弦 '+Math.round((1-p.weight-p.texture)*100)+'% ＋ 色彩 '+Math.round(p.weight*100)+'%'+(p.texture?' ＋ 纹理的 '+p.power+' 次方 '+Math.round(p.texture*100)+'%':'');
  const x=q.trace;
  modal('本次推理 · 编码裁片与耗时',
    '<p class="ticket">请求 <code>'+rec.id+'</code> · 复核版本 '+rec.revision+'</p>'+
    (x?'<p>'+x.model+' · '+x.provider+' · ONNX Runtime '+x.ort+'<br>本进程第 '+x.serial+' 次检索，编码器调用序号 '+t.encoder_call+'。本次新推理，未命中结果缓存。启动加载 '+msec(x.model_load_ms)+'，启动时沿用索引 '+x.index_cached+' 张、新建 '+x.index_added+' 张。</p>':'')+
    '<div class="feature"><img src="/api/focus/'+rec.id+'" alt="模型实际输入的 224×224 像素 RGB 图片"><div><h3>模型输入 · 224 × 224 RGB</h3>'+
    '<p>仅使用选框内的'+(q.mode==='garment'?'无头合成衣装':'物品外观')+'。双三次缩放、按通道标准化，生成 512 维单位向量。没有人脸识别或身份比对。</p>'+
    '<p>源图 '+q.width+' × '+q.height+' · '+q.id.slice(0,12)+'<br>选框 '+q.box.map(v=>v.toFixed(3)).join(' / ')+'</p></div></div>'+
    metric([['提交至可见',msec(t.elapsed_ms)],['模型推理',msec(t.model_ms)],['自动候选',rec.result_ids.length+' 张']])+
    table(['本次检索 · 无结果缓存','耗时'],[
      ['图片解码与裁切',msec(t.decode_ms)],['缩放、颜色与标准化',msec(t.preprocess_ms)],
      ['向量匹配与排序',msec(t.postprocess_ms)],['服务端小计（含写入）',msec(t.backend_ms)],
      ['读图、请求与响应等',msec(t.transfer_ms)],['候选图片解码、地图与界面渲染',msec(t.render_ms)]])+
    '<p>图库 '+q.total+' 张，排除同图及副本 '+q.skipped+' 张。'+(q.profile==='dark'?'暗色模式':'标准模式')+'，'+formula+'。'+(q.adaptive?'自动':'手动')+'下限 '+pct(q.threshold)+'，同时保留最高分以内 '+Math.round(p.gap*100)+' 个百分点，实际下限 '+pct(q.effective)+'，最多 10 张。相似度不是身份概率。</p>'+
    (x?'<p>本机权重 <code>SAIG_MODEL_ROOT / '+x.weights+'</code><br>SHA-256 <code>'+x.sha256+'</code><br>模型调用 <code>engine.py:187 · Encoder.encode → self.net.run</code><br>筛选 <code>library.py:263 → triage.py:partition</code></p>':'')+
    '<p>首次预建索引 '+msec(state.initial_ms)+'，另计。<a href="/api/pred/'+rec.id+'" download>导出原始自动结果</a>，仅供本地验收。缺时图片不会进入时间线。</p>');
}
function screening(){
  if(!rec)return;
  const f=rec.query.trace?.screen;
  const rows=rec.ranking.filter(r=>r.auto);
  modal('从候选到路线',
    metric([['原始候选',rows.length+' 张'],['优先核对',rec.priority_ids.length+' 张'],['人工确认',rec.confirmed_ids.length+' 张']])+
    '<p>筛选路线只连接优先项与人工确认项，排除项立即移出。虚线需要核对，实线两端均已确认。同刻并列不连线，缺时不排序。原始候选保留所有原始命中，方便查漏。</p>'+
    (f?'<p>本轮优先线 '+pct(f.cutoff)+'，取 80% 和最高分减 6.5 个百分点中的较高值。图像余弦至少 0.78、颜色相似度至少 0.73。达到三项的共 '+f.before_density+' 张。若超过 5 张，只保留前五处相邻分差中最大且至少 2 个百分点的断点之前的项。无明显分差时全部留待核对。</p>':'')+
    '<p>另列最多 4 张补查建议，仅限原始候选外，视觉余弦至少 0.78 且距最高余弦不超过 0.15。人工加入前不连线。分数不是身份概率。</p>'+
    table(['原序','点位','相似度','分层依据'],rows.map((r,i)=>['#'+(i+1),r.point,pct(r.score),r.reason||'待核对']))+
    '<h3>人工操作 · '+rec.revision+' 次</h3>'+
    (rec.edits.length?table(['版本','时间','候选','动作'],rec.edits.map((e,i)=>[i+1,when(e.at),e.id?.slice(0,8)||'全部',{include:'确认',exclude:'排除',undo:'撤销',reset:'复位'}[e.action]])):'<p>尚未人工修订。</p>'));
}
$('summary').onclick=screening;
$('encoding').onclick=details;$('latency').onclick=details;
$('health').onclick=()=>modal('本机环境与图库',
  metric([['图库总量',state.total+' 张'],['新增图片',(state.total-state.builtins)+' 张'],['待补时',state.unknown+' 张']])+
  table(['模拟点位','图库图片'],Object.entries(state.point_counts).map(([p,n])=>[p+' · '+point(p),n+' 张']))+
  '<p>'+state.model+' · '+state.provider+' · 本机运行，不发送图片与特征。仅允许无脸物品，衣装限合成样例。所有点位和时间均为模拟，不代表真实轨迹。</p>'+
  '<p>本次启动 '+msec(state.startup_ms)+'，其中模型加载 '+msec(state.model_ms)+'，索引检查与新增 '+msec(state.index_ms)+'。首次索引 '+msec(state.initial_ms)+'。</p>'+
  '<p>模型 SHA-256<br><code>'+state.sha256+'</code></p><p>公开源码版不含现场图库。请在本机添加已获授权的物品图片。</p>');
$('export').onclick=()=>{
  if(!rec)return;
  const a=document.createElement('a');a.href='/api/export/'+rec.id;a.download='review-07.json';a.click();
  toast('已导出匿名编号、点位时间、相似度与复核操作，不含图片和特征');
};
async function showHistory(){
  await updateState();
  modal('本机历史记录','<p>最近 20 次检索保留原始结果、复核操作与实际输入裁片。外部查询原图不入库，需换图重新检索。</p>'+
    (state.history.map(h=>'<button class="historyRow" data-id="'+h.id+'"><img src="/api/focus/'+h.id+'" alt=""><div><b>'+(h.mode==='garment'?'合成衣装':'物品外观')+' · '+date(h.created)+' '+when(h.created)+'</b><small>'+h.query_id.slice(0,10)+' · '+h.revision+' 次复核操作 · '+msec(h.elapsed_ms)+'</small></div><span>打开 ›</span></button>').join('')||'<p>暂无查询记录</p>')+
    '<button class="wide warn" id="purge">管理本地记录与新增图库</button>');
  $$('.historyRow').forEach(b=>b.onclick=async()=>{
    try{
      const result=await api('record/'+b.dataset.id);
      const q=result.query;
      if(state.samples.some(s=>s.id===q.id)){
        await chooseSample(q.id);image.box=q.box;showBox();
      }else clearPreview(false);
      supplemental=false;resetOrdering();rec=result;selected=rec.reviewed_ids[0]||rec.result_ids[0];original=extra=confirmedOnly=false;
      thresholdUI(q.adaptive,q.threshold);
      draw();dialog.close();
      if(!image)toast('外部原图未保存，可点编码裁片复查');
    }catch(e){dialog.close();failure(e)}
  });
  $('purge').onclick=()=>{
    modal('清理本机记录','<p>本操作永久删除本运行目录中的全部检索记录与复核裁片。默认保留新增图库，交付样例不会受到影响。</p><label><input id="purgeImages" type="checkbox">同时删除本次运行目录中的所有新增图库图片</label><button id="purgeNow" class="wide warn">确认删除</button>');
    $('purgeNow').onclick=async()=>{
      try{
        await api('clear',{confirm:true,imports:$('purgeImages').checked});
        dialog.close();await updateState();clearPreview();toast('已删除所选本机数据');
      }catch(e){dialog.close();failure(e)}
    };
  };
}
$('history').onclick=()=>showHistory().catch(failure);
$('add').onclick=()=>{
  if(!image){toast('请先换图，框选需要入库的物品');return}
  if(image.mode==='garment'){toast('仅接受合规物品入库，合成衣装用于查询');return}
  if(image.file&&!$('agree').checked){toast('请确认图片为合规物品图后再入库',true);return}
  modal('新增图库图片','<p>将当前物品选框作为独立裁片加入本机图库。仅存去除元数据的裁片、外观特征、点位与模拟时间。查询图片及其重复副本不会作为候选。</p>'+
    '<label class="field">模拟点位<select id="targetPoint">'+Object.entries(state.points).map(([k,v])=>'<option value="'+k+'">'+k+' · '+v+'</option>').join('')+'</select></label>'+
    '<label class="field">模拟时间（UTC+8，选填）<input id="targetTime" type="datetime-local" step="1"></label>'+
    '<p class="info">时间留空的图片会列入待补时区，不参与路线排序。</p><button class="wide primary" id="commitImage">加入图库并编码</button>');
  $('commitImage').onclick=async()=>{
    try{
      const time=$('targetTime').value;
      const ts=time?Date.parse(time+'+08:00'):null;
      if(time&&(!Number.isFinite(ts)||ts<0))throw Error('请输入有效模拟时间');
      $('commitImage').disabled=true;
      const data=await payload();
      const res=await api('import',{...data,point:$('targetPoint').value,ts_ms:ts});
      await updateState();dialog.close();
      toast('已加入 '+res.point+' 点 · 编码与写入 '+msec(res.time_ms)+'，重新检索生效');
    }catch(e){dialog.close();failure(e)}
  };
};
async function benchmark(){
  const b=await api('benchmark');
  if(b.status==='未验证'){modal('独立留出自测','<p>测试记录尚未生成。</p>');return}
  const u=b.challenge;
  modal('自测证据 · 非导师评分',
    (b.v120?'<h3>1.2.0 · 80 张多视角物品 · 20 次检索</h3><p>模拟时间点位，使用补充样图 1218C。下表统计人工复核前的结果，优先集合会漏图，请继续核对全部候选。</p>'+
    table(['分层','找回','误图','精确率'],['all','priority'].map((k,i)=>{const x=b.v120.total[k];return [i?'优先核对':'全部原始',x.found+'/'+x.total,x.wrong,pct(x.precision)]}))+
    '<p>最慢 HTTP '+msec(b.v120.max_http_ms)+'，不含页面耗时。换用同组另一视角作查询，原始找回 '+b.swap.total.all.found+'/80，误图 '+b.swap.total.all.wrong+' 张，优先找回 '+b.swap.total.priority.found+'/80，误图 '+b.swap.total.priority.wrong+' 张。两套查询来自同一批商品，不可相加。补查建议仅供人工查漏。以下为历史版本对照。</p>':'')+
    (u?'<h3>冻结盲测复跑 · 外部换图</h3><p>从空库打乱导入 30 张合成箱包图。7 个目标各含 4 或 5 个角度，另测 3 件库外物品。</p>'+
    metric([['命中 / 应找',u.hits+' / '+u.targets],['精确率',pct(u.hits/u.returned)],['最慢可见',msec(u.max_ms)]])+
    '<p>无错漏路线 '+u.clean_route+' / '+u.positive_queries+'，库外正确留空 '+u.correct_empty+' / '+u.negative_queries+'，含折返与同点再现。均为人工复核前的输出。</p>':'')+
    '<h3>固定回归 · 9 个查询与 44 张模拟图库</h3>'+
    metric([['图片找回率',pct(b.hits/b.targets)],['精确率',pct(b.hits/b.returned)],['最慢可见',msec(b.max_ms)]])+
    table(['点位','命中 / 应找','误图','漏图','找回率'],b.points.map(r=>[r.point+' '+point(r.point),r.hits+' / '+r.targets,r.false,r.targets-r.hits,pct(r.hits/r.targets)]))+
    table(['查询组','命中 / 应找','候选','精确率'],b.groups.map(r=>[r.label,r.hits+' / '+r.targets,r.returned,pct(r.hits/r.returned)]))+
    '<p>自动路线无错漏 '+b.clean_route+' / 9。计时至地图可见，冷启动与图库索引另计。复核排序不改变自动结果。相似黑包易混淆，须人工复核。模拟自测无法代表真实场景。</p>');
}
$('benchmark').onclick=()=>benchmark().catch(failure);
async function bootstrap(){
  try{
    await updateState();
    thresholdUI(true);
    if(state.samples.length)await chooseSample(state.samples[0].id);
    else {
      $('moreSamples').parentElement.hidden=true;
      $('examples').hidden=true;
      if(!state.total)$('bankInfo').textContent='空图库 · 先拖入物品图，勾选授权后加入图库';
    }
  }catch(e){$('bankInfo').textContent='服务连接异常，刷新以重试';failure(e)}
}
bootstrap();



/* SAIG · 界面 2.0 */
;(() => {
  'use strict';
  const by = id => document.getElementById(id);
  const root = document.body;
  const order = root.dataset.edition.slice(1);
  const help = by('uxHelp'), expand = by('uxFocus');
  const home = by(({ '02':'analysis','06':'inspection','07':'uxHome' })[order]);
  const picker = by(order==='02'?'upload':'choose');
  const isHome = () => home && !home.hidden;
  const watch = (node, callback, opts = {childList:true,subtree:true,characterData:true}) => {
    if (!node) return;
    const obs = new MutationObserver(callback);
    obs.observe(node, opts);
    callback();
  };
  by('uxGuide').addEventListener('click',()=>{ if (!document.querySelector('dialog[open]')) help.showModal(); });
  by('uxClose').addEventListener('click',()=>help.close());
  help.addEventListener('click',ev=>{
    if (ev.target!==help) return;
    const b=help.getBoundingClientRect();
    if (ev.clientX<b.left || ev.clientX>b.right || ev.clientY<b.top || ev.clientY>b.bottom) help.close();
  });
  let savedScroll = 0;
  function setFocus(value) {
    if (root.classList.contains('ux-wide')===value) return;
    if (value) savedScroll = window.scrollY;
    root.classList.toggle('ux-wide',value);
    expand.setAttribute('aria-pressed',String(value));
    expand.querySelector('span').textContent=value?'退出专注':'专注';
    expand.setAttribute('title',value?'恢复工作台 (Esc)':'切换专注视图 (F)');
    window.scrollTo({top:value?0:savedScroll,behavior:'instant'});
  }
  function toggleFocus() { if(isHome())setFocus(!root.classList.contains('ux-wide')); }
  expand.addEventListener('click',toggleFocus);
  if (order==='07') {
    by('uxHome').addEventListener('click',()=>{
      const drop=by('drop');drop.focus({preventScroll:true});drop.scrollIntoView({block:'nearest'});
    });
  } else {
    const syncNav=()=>{
      if (!isHome())setFocus(false);
      expand.hidden=!isHome();
      for (const tab of document.querySelectorAll('.ux-rail [data-page]')){
        if(!by(tab.dataset.page).hidden)tab.setAttribute('aria-current','page');
        else tab.removeAttribute('aria-current');
      }
    };
    watch(home,syncNav,{attributes:true,attributeFilter:['hidden']});
    for (const item of document.querySelectorAll('.ux-rail [data-page]')){
      item.addEventListener('click',()=>{ syncNav();window.scrollTo({top:0,behavior:'instant'}); });
    }
  }
  document.addEventListener('keydown',ev=>{
    if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.metaKey || ev.altKey || ev.ctrlKey || document.querySelector('dialog[open]'))return;
    if(ev.key==='Escape' && root.classList.contains('ux-wide')){
      ev.preventDefault();ev.stopImmediatePropagation();setFocus(false);return;
    }
    if(ev.target.isContentEditable || ev.target.closest?.('input,select,textarea,[role="textbox"]'))return;
    const k=ev.key.toLowerCase();
    if(k==='?'){ev.preventDefault();by('uxGuide').click();return;}
    if(!isHome())return;
    if(k==='f'){ev.preventDefault();toggleFocus();}
    if(k==='o' && picker && !picker.disabled){ev.preventDefault();picker.click();}
  }, true);
  watch(by('reviewCount'),()=>{by('reviewCount').hidden=!Number(by('reviewCount').textContent);});
  watch(by('healthText'),()=>{by('healthText').parentElement.classList.toggle('ux-off',by('healthText').textContent.includes('未就绪'));});
  for(const button of document.querySelectorAll('[data-label]'))watch(button,()=>{
    button.setAttribute('aria-pressed',String(!button.classList.contains('muted')));
  },{attributes:true,attributeFilter:['class']});
  for (const id of ['toggleBoxes','toggleZones','single','series','working','original','confirmed']) {
    const button=by(id);
    watch(button,()=>{button.setAttribute('aria-pressed',String(button.matches('.pressed,.active,.on')));},{attributes:true,attributeFilter:['class']});
  }
  watch(by('score'),()=>{
    const node=by('score'), number=parseFloat(node.textContent);
    node.parentElement.style.setProperty('--score',Number.isFinite(number)?Math.min(100,Math.max(0,number))+'%':'0%');
  });
  watch(by('timings'),()=>{
    const entries=Array.from(by('timings').children);
    const durations=entries.map(row=>Math.max(0,parseFloat(row.querySelector('b')?.textContent)||0));
    const sum=durations.reduce((s,v)=>s+v,0);
    entries.forEach((row,i)=>{
      const pct=sum?100*durations[i]/sum:0;
      row.style.setProperty('--ux-share',pct+'%');
      row.classList.toggle('ux-cost',sum>0);
      if(sum)row.title='占所列分项合计的 '+pct.toFixed(1)+'%';
    });
  });
})();
