import './style.css';

function parseDiagram(data){
 if(data.byteLength>128*1024*1024)throw Error('Diagram is larger than 128 MiB.');
 const xml=new TextDecoder('utf-8',{fatal:true}).decode(data);
 if(/<!DOCTYPE/i.test(xml))throw Error('Diagram must not contain a document type declaration.');
 const document=new DOMParser().parseFromString(xml,'application/xml');
 if(document.querySelector('parsererror')||!['mxfile','mxGraphModel'].includes(document.documentElement?.localName))throw Error('This is not a valid diagrams.net document.');
 return xml;
}

// draw.io files commonly contain compressed XML for each page. Outer XML can
// be valid even when a page cannot be decoded; do not associate that file with
// the current window while the embedded editor still shows the old diagram.
function validatePages(xml,win){
 const doc=new DOMParser().parseFromString(xml,'application/xml');
 if(doc.documentElement.localName!=='mxfile')return;
 const pages=doc.documentElement.getElementsByTagName('diagram');
 if(!pages.length||typeof win?.Editor?.getDiagramNodeXml!=='function')throw Error('This diagram has no readable pages.');
 for(const page of pages){
  let pageXml;try{pageXml=win.Editor.getDiagramNodeXml(page);}catch{throw Error('A diagram page could not be decoded.');}
  if(typeof pageXml!=='string'||!pageXml||pageXml.length>128*1024*1024||/<!DOCTYPE/i.test(pageXml))throw Error('A diagram page is invalid or too large.');
  const model=new DOMParser().parseFromString(pageXml,'application/xml');
  if(model.querySelector('parsererror')||model.documentElement?.localName!=='mxGraphModel')throw Error('A diagram page is not a valid graph model.');
 }
}

export function mount(host){
 const {w}=host,{make,textButton,appInput}=host.ui,{workspaceMirrorContext,workspaceOwner}=host.storage,owner=w.launchContext?.owner||workspaceOwner();
 const session=host.session?.(),temporary=session?.public.kind==='anonymous';
 const destination=temporary?'temporary files':'My files';
 const openLabel='Open from '+destination;
 const reminder=' in temporary files. Download a copy from Files before leaving.';
 function updateTitle(file){
  w.title=file?file.split('/').pop()+' — diagrams.net':'diagrams.net';
  host.desktop?.render();
 }
 const state=w.diagramsNet??={path:w.launchContext?.path||'/Untitled.drawio',version:null,dirty:false,edits:0};w.ownerSub=owner;
 const body=make('div','window-content diagrams-net'),path=appInput('Diagram file path',state.path),status=make('div','app-status'),fallback=make('div','diagrams-file-fallback'),fileWarning=make('p','diagrams-file-warning'),frame=document.createElement('iframe');
 const retry=textButton('Retry saved diagram',retrySaved);retry.hidden=true;let recoveryTarget=null;function clearRecovery(){recoveryTarget=null;retry.hidden=true;}
 fallback.hidden=true;fileWarning.hidden=true;fileWarning.setAttribute('role','status');frame.title='diagrams.net';frame.sandbox='allow-scripts allow-same-origin allow-modals';frame.src=new URL('./node_modules/drawio/index.html?embed=1&proto=json&spin=1&offline=1&local=1&stealth=1&plugins=0&pwa=0',import.meta.url).href;
 let disposed=false,ready=false,busy=false,choosing=false,unwatch=()=>{},watchSerial=0,checkSerial=0,pendingExport=null,exportTimer=null,pendingLoad=null,locked=false,restoreLoadHook=()=>{},loadHookReady=false,restoreMenuHook=()=>{},restoreLocalSaveHook=()=>{};
 const valid=()=>!disposed&&!host.signal.aborted&&body.isConnected&&owner===workspaceOwner()&&session===host.session?.(),tell=s=>{if(valid())status.textContent=s;},send=o=>frame.contentWindow?.postMessage(JSON.stringify(o),location.origin);
 // The upstream JSON load event is emitted even after doLoad catches an
 // exception. Observe the real same-origin load and error methods as well as
 // the matching event; a timeout or ambiguous outcome must not change the
 // file identity or permit saving a potentially partial canvas.
 function attachLoadGuard(){
  restoreLoadHook();loadHookReady=false;
  const proto=frame.contentWindow?.EditorUi?.prototype,originalLoad=proto?.setFileData,originalError=proto?.handleError;
  if(typeof originalLoad!=='function'||typeof originalError!=='function')return;
  function guardedLoad(data,...args){const request=pendingLoad,matching=request&&data===request.xml;if(matching)request.started=true;try{const result=originalLoad.call(this,data,...args);if(matching)request.completed=true;return result;}catch(error){if(matching)request.failed=true;throw error;}}
  function guardedError(...args){if(pendingLoad)pendingLoad.failed=true;return originalError.apply(this,args);}
  proto.setFileData=guardedLoad;proto.handleError=guardedError;loadHookReady=true;
  restoreLoadHook=()=>{if(proto.setFileData===guardedLoad)proto.setFileData=originalLoad;if(proto.handleError===guardedError)proto.handleError=originalError;loadHookReady=false;};
 }
 function confirmLoad(xml){
  if(!loadHookReady)throw Error('The editor cannot confirm a safe load.');
  return new Promise((resolve,reject)=>{
   const request={xml,started:false,completed:false,failed:false,resolve,reject,timer:null};pendingLoad=request;frame.inert=true;
   request.timer=setTimeout(()=>{if(pendingLoad!==request)return;pendingLoad=null;const error=Error('The editor did not confirm the load.');error.loadUncertain=true;reject(error);},15000);
   send({action:'load',xml,autosave:1});
  });
 }
 function pendingSave(){const wasDirty=state.dirty,edits=state.edits;let committed=false,finished=false;state.dirty=true;return{commit(){committed=true;},finish(){if(finished)return;finished=true;if(!committed&&state.edits===edits)state.dirty=wasDirty;}};}
 function watch(c,p){unwatch();const serial=++watchSerial;fileWarning.hidden=true;fileWarning.textContent='';const check=async()=>{const version=state.version,checkId=++checkSerial;if(!valid()||!c.valid()||!version||state.path!==p)return;let message='';try{const f=await c.files.stat(p);if(f.status==='conflict')message='This diagram has conflicting copies. Your diagram remains open; resolve them in Files.';else if(f.version!==version)message='The saved diagram changed. Your diagram remains open; save a copy or reopen it.';}catch{message='The saved diagram is unavailable. Your diagram remains open.';}if(valid()&&c.valid()&&serial===watchSerial&&checkId===checkSerial&&state.path===p&&state.version===version){fileWarning.textContent=message;fileWarning.hidden=!message;}};unwatch=c.files.subscribe(check);queueMicrotask(check);}

 async function load(target,{initial=false}={}){if(busy||!valid())return;busy=true;const before=state.edits;let broken=false,recoverable=false,loadGuard=null;try{const c=await workspaceMirrorContext(),p=c.path(target);let f;try{
      f=await c.files.read(p);
      const selectedRevision=initial && w.launchContext?.path===p && w.launchContext.sha256;
      if(selectedRevision && f.sha256!==selectedRevision)throw Error('The file changed after selection. Choose Retry to open the current version.');
    }catch(e){if(e.message==='File not found.')broken=true;else recoverable=true;throw e;}if(f.status==='conflict'){recoverable=true;throw Error('Resolve the file conflict in Files first.');}let xml;try{xml=parseDiagram(f.data);validatePages(xml,frame.contentWindow);}catch(e){broken=true;throw e;}if(!valid()||!c.valid())return;if(state.edits!==before)throw Error('The diagram changed while opening; try again.');loadGuard=pendingSave();await confirmLoad(xml);if(!valid()||!c.valid())return;if(state.edits!==before){const error=Error('The diagram changed while loading.');error.loadUncertain=true;throw error;}clearRecovery();state.path=p;state.version=f.version;state.dirty=false;loadGuard.commit();path.value=p;w.launchContext=Object.freeze({version:1,storage:c.storage??'mirror',path:p,owner});updateTitle(p);tell('Diagram loaded from '+destination+': '+p+'.');watch(c,p);}catch(e){if(e.loadUncertain&&valid()){locked=true;state.dirty=true;loadGuard?.commit();frame.inert=true;tell('The diagram load could not be confirmed. Close this window and reopen your last saved drawing; unsaved changes may be lost.');return;}tell('Could not open diagram: '+e.message);if(initial&&broken&&valid()&&w.launchContext?.path===target){w.launchContext=null;state.path='/Untitled.drawio';state.version=null;path.value=state.path;updateTitle(null);if(state.edits===before)send({action:'load',xml:'',autosave:1});}else if(initial&&recoverable&&valid()&&w.launchContext?.path===target){recoveryTarget=target;retry.hidden=false;state.path=target==='/Untitled.drawio'?'/Untitled-recovery.drawio':'/Untitled.drawio';state.version=null;path.value=state.path;updateTitle(null);send({action:'load',xml:'',autosave:1});}}finally{loadGuard?.finish();if(!locked){busy=false;frame.inert=false;}}}
 async function browse(){if(!ready||busy||choosing||!valid())return;choosing=true;const before=state.edits;try{if(state.dirty&&!await host.ui.confirm('Discard unsaved diagram changes?',{title:'Open another diagram',confirmLabel:'Discard changes',cancelLabel:'Keep editing',danger:true,signal:host.signal}))return;if(!valid())return;if(state.edits!==before)throw Error('The diagram changed while confirming; try again.');const target=await host.storage.pickFile({extensions:['.drawio'],signal:host.signal});if(!target||!valid())return;if(state.edits!==before)throw Error('The diagram changed while choosing a file; try again.');await load(target);}catch(e){tell('Could not open diagram: '+e.message);}finally{choosing=false;}}
 async function retrySaved(){if(!recoveryTarget||busy||choosing||!valid())return;choosing=true;const target=recoveryTarget,before=state.edits;try{if(state.dirty&&!await host.ui.confirm('Discard unsaved diagram changes and retry the saved diagram?',{title:'Retry saved diagram',confirmLabel:'Discard changes',cancelLabel:'Keep editing',danger:true,signal:host.signal}))return;if(!valid()||recoveryTarget!==target)return;if(state.edits!==before)throw Error('The diagram changed while confirming; try again.');await load(target);}catch(e){tell('Could not retry diagram: '+e.message);}finally{choosing=false;}}
 async function save(xml,request={target:path.value,edit:state.edits}){if(busy||!valid()){request.guard?.finish();return;}busy=true;const guard=request.guard||pendingSave();try{const {edit,target}=request,c=await workspaceMirrorContext(),p=c.path(target);if(!/\.drawio$/i.test(p))throw Error('File names must end in .drawio.');parseDiagram(new TextEncoder().encode(xml));let expected=p===state.path?state.version:null;if(expected){const f=await c.files.stat(p);if(f.status==='conflict')throw Error('Resolve the file conflict in Files first.');if(f.version!==expected)throw Error('The saved diagram changed. Save a copy or reopen it.');}else{try{const existing=await c.files.stat(p);if(existing.status==='conflict')throw Error('Resolve the file conflict in Files first.');if(!await host.ui.confirm('Replace '+p+'?',{title:'Replace diagram',confirmLabel:'Replace',cancelLabel:'Keep existing file',danger:true,signal:host.signal}))return;expected=existing.version;}catch(e){if(e.message!=='File not found.')throw e;}}if(!valid()||!c.valid())return;const r=await c.files.write(p,xml,expected);if(!valid()||!c.valid())return;clearRecovery();state.path=p;state.version=r.version;state.dirty=state.edits!==edit;guard.commit();path.value=p;w.launchContext=Object.freeze({version:1,storage:c.storage??'mirror',path:p,owner});updateTitle(p);tell(r.status==='conflict'?'Saved locally with a conflict. Resolve it in Files.':state.dirty?'Saved earlier changes to '+p+'; newer changes are unsaved.':'Saved on this device to '+p+(c.storage==='temporary'?reminder:'; syncing with server…'));watch(c,p);}catch(e){tell('Could not save diagram: '+e.message);}finally{guard.finish();busy=false;}}
 let restoreViewport=()=>{};
 // Remember the graph coordinate at the center of the visible canvas.
 // Minimizing can reset draw.io's scroll range while the editor is hidden.
 function watchViewport(){
  const stage=frame.contentDocument?.querySelector('.geDiagramContainer');
  if(!stage)return;
  let center=null,hidden=false;
  function sample(){
   const width=stage.clientWidth,height=stage.clientHeight;
   if(!width||!height){hidden=true;return;}
   const layer=stage.querySelector('svg > g > g[transform*="scale("]');
   const matrix=layer?.getScreenCTM();
   if(!matrix?.a||!matrix.d)return;
   const box=stage.getBoundingClientRect();
   const x=box.left+width/2-matrix.e,y=box.top+height/2-matrix.f;
   if(hidden&&center&&layer===center.layer){
    stage.scrollLeft+=center.x*matrix.a-x;
    stage.scrollTop+=center.y*matrix.d-y;
   }else center={layer,x:x/matrix.a,y:y/matrix.d};
   hidden=false;
  }
  const observer=new ResizeObserver(sample);
  observer.observe(stage);
  stage.addEventListener('scroll',sample);
  restoreViewport=()=>{observer.disconnect();stage.removeEventListener('scroll',sample);};
 }
 function receive(e){if(!valid()||e.source!==frame.contentWindow||e.origin!==location.origin||typeof e.data!=='string'||e.data.length>134217728)return;let m;try{m=JSON.parse(e.data);}catch{return;}if(m.event==='init'){restoreViewport();watchViewport();if(!loadHookReady)attachLoadGuard();ready=true;if(w.launchContext?.path)load(state.path,{initial:true});else{send({action:'load',xml:'',autosave:1});tell(temporary?'Create a diagram. Use File → Save as… for temporary files. Download a copy from Files before leaving.':'Create a diagram or open one from My files.');}}else if(m.event==='load'&&pendingLoad&&m.xml===pendingLoad.xml){const request=pendingLoad;pendingLoad=null;clearTimeout(request.timer);if(request.started&&request.completed&&!request.failed)request.resolve();else{const error=Error('The editor could not confirm the load.');error.loadUncertain=true;request.reject(error);}}else if(m.event==='autosave'&&!locked){state.dirty=true;state.edits++;tell('Unsaved changes.');}else if(m.event==='export'&&typeof m.xml==='string'){if(!pendingExport||m.message?.codiRequest!==pendingExport.id)return;const request=pendingExport;pendingExport=null;clearTimeout(exportTimer);busy=false;save(m.xml,request);}else if(m.event==='save'&&typeof m.xml==='string')save(m.xml);}
 window.addEventListener('message',receive);
 function requestExport(target){if(!ready){tell('Still loading diagrams.net.');return;}if(busy||!valid())return;busy=true;const request=pendingExport={id:crypto.randomUUID(),target,edit:state.edits,guard:pendingSave()};tell('Preparing diagram…');exportTimer=setTimeout(()=>{if(pendingExport===request){pendingExport=null;request.guard.finish();busy=false;tell('The editor did not finish preparing the diagram. Try saving again.');}},30000);send({action:'export',format:'xml',spinKey:'saving',codiRequest:request.id});}
 async function saveAs(){if(busy||choosing||!ready||!valid())return;choosing=true;const before=state.edits,originalPath=state.path,originalVersion=state.version;let target;try{target=await host.ui.prompt('Enter a diagram path in '+destination+':',{title:'Save diagram as',value:path.value,confirmLabel:'Save',signal:host.signal});if(target===null||!valid())return;if(state.edits!==before||state.path!==originalPath||state.version!==originalVersion){tell('The diagram changed while choosing a save name. Save again.');return;}}catch(e){tell('Could not choose a save name: '+e.message);return;}finally{choosing=false;}if(valid())requestExport(target);}
 async function saveLocalExport(data,filename,mime,base64,format){
  if(busy||!valid()){tell('Finish the current file action before exporting.');return;}
  busy=true;const edit=state.edits,guard=pendingSave();
  try{
   if(typeof data!=='string')throw Error('This export type is not supported yet.');
   const safe=String(filename||'').split(/[\\/]/).pop(),extension=(safe.match(/\.([a-z0-9]{1,12})$/i)||[])[1]||String(format||'').replace(/[^a-z0-9]/gi,'');
   const suggested=safe&&!safe.startsWith('.')?safe:'Diagram'+(extension?'.'+extension:'');
   // Keep an export beside the saved diagram by default. The upstream name
   // remains editable, so students can choose another destination or name.
   const parent=state.path.slice(0,state.path.lastIndexOf('/'));
   const target=await host.ui.prompt('Save the export to '+destination+':',{title:'Save export',value:parent+'/'+suggested,confirmLabel:'Save',signal:host.signal});
   if(target===null||!valid())return;
   const c=await workspaceMirrorContext(),p=c.path(target);if(extension&&!p.toLowerCase().endsWith('.'+extension.toLowerCase()))throw Error('Use a .'+extension+' filename for this export.');
   let bytes;if(base64){if(data.length>Math.ceil(128*1024*1024/3)*4+4)throw Error('Exports are limited to 128 MiB.');const binary=atob(data);bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);}else bytes=new TextEncoder().encode(data);
   if(bytes.byteLength>128*1024*1024)throw Error('Exports are limited to 128 MiB.');
   let expected=null;try{const existing=await c.files.stat(p);if(existing.status==='conflict')throw Error('Resolve the file conflict in Files first.');if(!await host.ui.confirm('Replace '+p+'?',{title:'Replace export',confirmLabel:'Replace',cancelLabel:'Keep existing file',danger:true,signal:host.signal}))return;expected=existing.version;}catch(e){if(e.message!=='File not found.')throw e;}
   if(!valid()||!c.valid())return;const result=await c.files.write(p,bytes,expected);if(valid()&&c.valid()){const earlier=state.edits!==edit;tell(result.status==='conflict'?'Export saved locally with a conflict. Resolve it in Files.'+(earlier?' The export is from an earlier diagram; newer changes are not included.':''):earlier?'Exported an earlier diagram to '+p+'; newer changes are not included.':'Export saved on this device to '+p+(c.storage==='temporary'?reminder:'; syncing with server…'));}
  }catch(e){tell('Could not save export: '+e.message);}finally{guard.finish();busy=false;}
 }
 function attachLocalSave(){restoreLocalSaveHook();const prototype=frame.contentWindow?.EditorUi?.prototype,original=prototype?.saveLocalFile;if(typeof original!=='function'){tell('The editor export bridge is unavailable.');return;}function saveLocalFile(data,filename,mime,base64,format){void saveLocalExport(data,filename,mime,base64,format);}prototype.saveLocalFile=saveLocalFile;restoreLocalSaveHook=()=>{if(prototype.saveLocalFile===saveLocalFile)prototype.saveLocalFile=original;};}
 function attachFileMenu(){restoreMenuHook();const win=frame.contentWindow,doc=frame.contentDocument,prototype=win?.mxPopupMenu?.prototype;if(!doc||!prototype?.popup){fallback.hidden=false;tell('File menu unavailable; use the file controls above.');return;}fallback.hidden=true;const original=prototype.popup;function popup(...args){const result=original.apply(this,args),table=this.tbody;if(!valid()||!table)return result;const labels=[...table.querySelectorAll(':scope > tr > td:nth-child(2)')].map(x=>x.textContent.trim());const importLabel=win.mxResources?.get('importFrom')||'Import from',exportLabel=win.mxResources?.get('exportAs')||'Export as';if(!labels.includes(importLabel)||!labels.includes(exportLabel)){const trigger=args[3]?.target,fileLabel=win.mxResources?.get('file')||'File';if(trigger?.closest?.('.geMenubar')&&trigger.textContent.trim()===fileLabel){fallback.hidden=false;tell('File menu changed; use the file controls above.');}return result;}const menu=this;for(const [label,action] of [[openLabel+'…',browse],['Save as…',saveAs]].reverse()){const row=doc.createElement('tr');row.className='mxPopupMenuItem';const icon=doc.createElement('td');icon.className='mxPopupMenuIcon';const cell=doc.createElement('td');cell.className='mxPopupMenuItem';cell.colSpan=2;const button=doc.createElement('button');button.type='button';button.textContent=label;button.className='codi-file-menu-action';button.style.cssText='font:inherit;color:inherit;background:none;border:0;padding:8px 12px;min-height:44px;text-align:left;width:100%;cursor:pointer;';const activate=event=>{event.stopPropagation();if(event.cancelable)event.preventDefault();menu.hideMenu();void action();};button.addEventListener('click',activate);button.addEventListener('pointerdown',event=>{if(event.pointerType==='mouse')event.stopPropagation();});button.addEventListener('mousedown',event=>{if(event.button===0)event.stopPropagation();});button.addEventListener('mouseup',event=>{if(event.button===0)activate(event);});let touch=null;button.addEventListener('touchstart',event=>{const t=event.touches.length===1?event.touches[0]:null;touch=t?{x:t.clientX,y:t.clientY}:null;},{passive:true});button.addEventListener('touchmove',event=>{const t=event.touches.length===1?event.touches[0]:null;if(!t||!touch||Math.hypot(t.clientX-touch.x,t.clientY-touch.y)>10)touch=null;},{passive:true});button.addEventListener('touchcancel',()=>{touch=null;});button.addEventListener('touchend',event=>{if(touch){touch=null;activate(event);}},{passive:false});cell.append(button);row.append(icon,cell);table.prepend(row);}return result;}prototype.popup=popup;restoreMenuHook=()=>{if(prototype.popup===popup)prototype.popup=original;};}
 fallback.append(textButton(openLabel,browse),textButton('Save',()=>requestExport(path.value)),textButton('Save as…',saveAs));frame.addEventListener('load',()=>{attachLoadGuard();attachFileMenu();attachLocalSave();});body.append(fallback,fileWarning,retry,frame,status);tell('Loading diagrams.net…');return{element:body,dispose(){if(disposed)return;disposed=true;restoreViewport();watchSerial++;if(pendingLoad){clearTimeout(pendingLoad.timer);pendingLoad.reject(Error('Window closed.'));pendingLoad=null;}restoreLoadHook();clearTimeout(exportTimer);pendingExport?.guard.finish();pendingExport=null;restoreMenuHook();restoreLocalSaveHook();unwatch();window.removeEventListener('message',receive);frame.src='about:blank';frame.remove();}};
}
