import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import { CAPABILITY_MANIFEST, effectiveCapabilities } from '../lib/capability-registry.mjs';
import { DEFAULT_CAPABILITY_SETTINGS, allowsExperienceProactiveReminder } from '../lib/capability-settings.mjs';
import { apply } from '../index.js';import { WorkflowEngine } from '../lib/workflow-engine.mjs';

test('P0 audit: core evidence capability is explicitly enforced active, fixed capacities stay declared and switchable capacities keep their levels',()=>{
  const rows=Object.fromEntries(effectiveCapabilities({allowReferenceLibrary:true,autoUpdateReferenceLibrary:true},DEFAULT_CAPABILITY_SETTINGS).map(r=>[r.id,r]));
  assert.equal(rows.previewEvidence.enforced,true);assert.equal(rows.previewEvidence.independentSwitch,false);assert.equal(rows.previewEvidence.level,'active');
  assert.equal(rows.projectProgress.enforced,true);assert.equal(rows.projectProgress.level,'active');
  assert.equal(rows.furniturePreferences.level,'project-explicit-only');assert.equal(rows.furniturePreferences.independentSwitch,false);
  assert.equal(rows.referenceStorage.level,'user-explicit');assert.equal(rows.autoArchiveAccepted.level,'automatic-after-acceptance');
  assert.equal(rows.experienceMemory.level,'off');assert.equal(rows.crossSessionTaskMemory.level,'manual');assert.equal(rows.profileAspectCompletion.level,'off');assert.equal(rows.candidateReview.level,'off');assert.equal(rows.fileLifecycle.level,'off');
  assert.equal(CAPABILITY_MANIFEST.some(r=>!r.id||!r.label||!r.scope||!r.trigger||!Array.isArray(r.dataClasses)||typeof r.enforced!=='boolean'||typeof r.independentSwitch!=='boolean'),false,'every capability must declare data classes, scope, trigger, default/enforced/switch');
  const uncapped=effectiveCapabilities({},DEFAULT_CAPABILITY_SETTINGS).map(r=>r.level);assert.equal(uncapped.includes('pending-policy'),false,'no capability may remain pending policy after P0 audit');assert.equal(uncapped.includes('not-implemented'),false);
});

test('P0 audit: proactive experience-card reminder is allowed only in assisted/proactive and fails closed when off/manual/unreadable',()=>{
  assert.equal(allowsExperienceProactiveReminder({ok:true,level:'assisted'}),true);assert.equal(allowsExperienceProactiveReminder({ok:true,level:'proactive'}),true);
  for(const level of ['off','manual','unknown'])assert.equal(allowsExperienceProactiveReminder({ok:true,level}),false);
  assert.equal(allowsExperienceProactiveReminder({ok:false,code:'E_CAPABILITY_CORRUPT',level:'assisted'}),false);assert.equal(allowsExperienceProactiveReminder(null),false);
});

test('P0 audit source contract: automatic catalog kick removed, acceptance reminder graded, and non-engine state writes frozen by lifecycle',()=>{
  const index=fs.readFileSync(new URL('../index.js',import.meta.url),'utf8');
  const engine=fs.readFileSync(new URL('../lib/workflow-engine.mjs',import.meta.url),'utf8');
  assert.equal(/activeCatalogUpdates\.kick\(/.test(index),false,'workflow calls must not auto-fetch/write catalog cache');
  assert.match(index,/allowsExperienceProactiveReminder\(experienceAccess\)/);
  for(const label of ['清除家具偏好','修改家具偏好','登记采用参考','绑定项目参考','解除项目参考绑定','最终3D预览'])assert.ok(index.includes(label),'missing lifecycle action '+label);
  assert.equal((index.match(/ensureProjectLifecycleWritable\(/g)||[]).length>=6,true);
  const begin=engine.slice(engine.indexOf('  beginRevision(projectId, areaText) {'),engine.indexOf('  save(state) {',engine.indexOf('  beginRevision(projectId, areaText) {')));
  assert.ok(begin.indexOf("ensureProjectLifecycleWritable(state, '记录修订范围')")>=0);assert.ok(begin.indexOf("ensureProjectLifecycleWritable(state, '记录修订范围')")<begin.indexOf('this.revisionCandidates('),'revision scope must be lifecycle-checked before any candidate computation/write');
  assert.ok(index.includes('P0 audit disabled the automatic background refresh'));assert.ok(index.includes('pm_catalog_update without refresh only reports cached status and makes no network/write'));
});

test('P0 audit runtime: paused project rejects index-level furniture/reference/preview direct writers without changing state',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pm-p0-hook-audit-'));try{
    const id='p0-hook-audit';const dataDir=path.join(root,'data'),libraryDir=path.join(root,'maps'),referenceSettingsDir=path.join(root,'settings'),workspaceRoot=path.join(root,'workspace');fs.mkdirSync(workspaceRoot,{recursive:true});const engine=new WorkflowEngine(dataDir);engine.open({mapId:'hexia',area:'20,104-51,119',tileSize:16,projectId:id,theme:'审计',style:'自然',editAuthorization:{editLevel:'scoped_auto',saveMode:'explicit_final',grantedAt:new Date().toISOString(),grantedBy:'user-recorded',note:'P0 audit fixture'}});assert.equal(engine.load(id).id,id);const fakeFinal=path.join(root,'final-audit.json');fs.writeFileSync(fakeFinal,'{}');const st=engine.load(id);st.final={savePath:fakeFinal,saveHash:'audit'};engine.save(st);engine.setProjectLifecycle(id,{action:'pause',note:'P0审计暂停'});const before=fs.readFileSync(engine.statePath(id));
    const tools=new Map();const ctx={tools:{register:(t)=>tools.set(t.name,t)},systemPrompt:{section:()=>{}},effect:()=>{},get:()=>undefined,webServer:{register:()=>()=>{}}};apply(ctx,{dataDir,libraryDir,referenceSettingsDir,workspaceRoot,browserPath:path.join(root,'missing-browser.exe')});const call=(name,args)=>tools.get(name).execute({projectId:id,...args},{});
    for(const [name,args] of [['pm_furniture_preferences',{action:'set',soft:{materials:['wood']},hard:{}}],['pm_furniture_preferences',{action:'clear'}],['pm_reference_use',{ids:['ur-audit-missing'],note:'x'}],['pm_reference_pin',{ids:['ur-audit-missing'],note:'x',scope:'current'}],['pm_reference_unpin',{scope:'current'}]])await assert.rejects(call(name,args),e=>e.code==='E_PROJECT_PAUSED',name);
    await assert.rejects(tools.get('pm_preview_3d').execute({savePath:fakeFinal},{}),e=>e.code==='E_PROJECT_PAUSED','pm_preview_3d');
    assert.equal(fs.readFileSync(engine.statePath(id)).equals(before),true,'all rejected hooks must leave paused state bytes unchanged');assert.equal(engine.load(id).lifecycle.status,'paused');
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
