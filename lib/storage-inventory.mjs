/** Read-only P3 groundwork: classify local files and report size. It never moves or deletes anything. */
import fs from 'node:fs';import path from 'node:path';
import {browserProfileUsage} from './preview-browser.mjs';
export const STORAGE_CLASSES = Object.freeze({
  'project-canonical': { label:'权威项目状态', retention:'永不自动删，除非用户明确永久清除', autoDelete:false },
  'project-evidence': { label:'真实预览与验收证据', retention:'不自动删；文件治理后续按证据账本评估', autoDelete:false },
  'library-managed': { label:'参考库副本与审批元数据', retention:'不自动删；删副本不删原件', autoDelete:false },
  'derived-index': { label:'可重建索引/摘要', retention:'验证可重建后允许安全清理', autoDelete:true },
  'staging': { label:'临时/失败暂存', retention:'仅本工具创建且超时可安全清理', autoDelete:true },
  'browser-profile-regenerable': { label:'隔离预览浏览器自动重建缓存', retention:'仅在确认无运行中预览后可移入回收站；不得自动永久删', autoDelete:true },
  'download-cache': { label:'可重新下载的资料缓存', retention:'可能离线不可重建；不自动清理，需用户确认', autoDelete:false },
  'control-state': { label:'会话游标/兼容控制状态', retention:'不自动删；删除会断开任务恢复', autoDelete:false },
  'unclassified': { label:'未登记文件', retention:'永不自动删；先审计归类', autoDelete:false },
});
function walk(dir,out=[]){let entries=[];try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{return out;}for(const e of entries){const full=path.join(dir,e.name);if(e.isDirectory())walk(full,out);else if(e.isFile()){try{const s=fs.statSync(full);out.push({path:full,bytes:s.size});}catch{}}}return out;}
export function classifyStorageFile(relativePath){
  const rel=String(relativePath).replace(/\\/g,'/');const parts=rel.split('/');
  if(rel.startsWith('projects/'))return 'project-canonical';
  if(rel.startsWith('shots/')||rel==='preview-ledger.json'||rel.startsWith('area-requests/'))return 'project-evidence';
  if(rel==='active-project.json'||rel==='session-project-cursors.json'||rel==='maintenance-state.json'||rel==='edge-profile.lock.json'||rel==='runtime-paths.json')return 'control-state';
  if(rel.startsWith('edge-profile/'))return 'browser-profile-regenerable';
  if(rel.startsWith('updates/'))return 'download-cache';
  if(rel.startsWith('reference-library/')){const rest=rel.slice('reference-library/'.length);if(rest==='indexes/completion-state.json'||rest==='indexes/aspect-definitions.json')return 'library-managed';if(rest.startsWith('indexes/'))return 'derived-index';if(rest.includes('/.staging-')||rest.includes('/.install.')||rest.endsWith('.tmp'))return 'staging';return 'library-managed';}
  if(/\.(tmp|partial)$/i.test(rel)||parts.includes('.staging'))return 'staging';return 'unclassified';
}
export function inspectStorage({dataDir,referenceRoot=null}={}){
  if(!dataDir)throw Object.assign(new Error('dataDir is required'),{code:'E_STORAGE_ARGUMENT'});
  const root=path.resolve(dataDir);const known=new Map();const scan=(base,prefix)=>{for(const f of walk(base)){const rel=prefix+path.relative(base,f.path).replace(/\\/g,'/');const cls=classifyStorageFile(rel);const row=known.get(rel)||{relativePath:rel,cls,bytes:0};row.bytes=f.bytes;known.set(rel,row);}};
  scan(root,'');if(referenceRoot&&fs.existsSync(referenceRoot)){const rr=path.resolve(referenceRoot);let inside=false;try{inside=path.relative(root,rr).startsWith('..');}catch{}for(const f of walk(rr)){const suffix=path.relative(rr,f.path).replace(/\\/g,'/');const rel=(inside?'reference-library/':'reference-external/'+path.basename(rr)+'/')+suffix;const cls=classifyStorageFile(inside?rel:'reference-library/'+suffix);known.set(rel,{relativePath:rel,cls,bytes:f.bytes});}}
  const summary={};for(const [id,d] of Object.entries(STORAGE_CLASSES))summary[id]={...d,bytes:0,files:0};for(const row of known.values()){summary[row.cls].bytes+=row.bytes;summary[row.cls].files++;}
  const totalBytes=[...known.values()].reduce((n,x)=>n+x.bytes,0);
  return {ok:true,readOnly:true,deleted:0,moved:0,mode:'inventory-only',root,classes:summary,totalBytes,files:known.size,entries:[...known.values()].sort((a,b)=>b.bytes-a.bytes),note:'只读盘点，不移动/删除。实际回收站/永久删除只在用户开启 fileLifecycle manual 并在页面明确确认后经回收站路由执行；protected classes 永不自动清理，derived-index/staging 只是候选。'};
}
/** Read-only cleanup preview. Browser profile is eligible only with a stale PID-validated lock; no lock = unknown, not eligible. */
export function planStorageCleanup({dataDir,referenceRoot=null}={}){
  const inv=inspectStorage({dataDir,referenceRoot});const browser=browserProfileUsage(dataDir);const candidates=[];
  for(const e of inv.entries){if(e.relativePath==='.trash'||e.relativePath.startsWith('.trash/'))continue;if(e.cls==='derived-index'||e.cls==='staging')candidates.push({...e,requiresConfirmation:false});else if(e.cls==='browser-profile-regenerable'&&browser.inUse===false&&browser.stale===true)candidates.push({...e,requiresConfirmation:true,reason:'browser profile owner PID is dead'});}
  const bytes=candidates.reduce((n,x)=>n+x.bytes,0);return {ok:true,readOnly:true,deleted:0,moved:0,browser,batches:[...new Set(candidates.map(x=>x.cls))].map(cls=>({storageClass:cls,files:candidates.filter(x=>x.cls===cls).length,bytes:candidates.filter(x=>x.cls===cls).reduce((n,x)=>n+x.bytes,0),requiresConfirmation:candidates.find(x=>x.cls===cls).requiresConfirmation})),candidates,totalCandidateBytes:bytes,note:'只是候选预算，不执行移动或删除。浏览器profile无锁/活锁/未知均不列候选；实际移入回收站必须 fileLifecycle manual 且用户点击确认；仍无自动调度/自动永久删除。'};
}
