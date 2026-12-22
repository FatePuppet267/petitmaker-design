import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import { apply } from '../index.js';
import { ReferenceSettingsStore } from '../lib/reference-settings.mjs';
import { CapabilitySettingsStore } from '../lib/capability-settings.mjs';
import { ReferenceLibrary } from '../lib/reference-library.mjs';

test('dedicated pm_reference_completion is registered/allowlisted, attaches a real image, delegates capability + anti-repeat + explicit skip/revisit semantics',async(t)=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pm-completion-tool-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dataDir=path.join(root,'data'),libraryDir=path.join(root,'maps'),referenceSettingsDir=path.join(root,'settings'),workspaceRoot=path.join(root,'workspace');fs.mkdirSync(workspaceRoot,{recursive:true});
  const store=new ReferenceSettingsStore({settingsDir:referenceSettingsDir,workspaceRoot});store.write({allowReferenceLibrary:true,autoUpdateReferenceLibrary:false,referenceLibraryPath:''});
  const caps=new CapabilitySettingsStore({settingsDir:referenceSettingsDir});caps.write({...caps.read(),profileAspectCompletion:'manual'});
  const seedLibrary=new ReferenceLibrary({store,capabilityStore:caps});seedLibrary.ensureOnToolCall();const image=new URL('../starter-pack/previews/example-bee-garden.flat.png',import.meta.url);const added=seedLibrary.addUserReference({filePath:fileURLToPathSafe(image),title:'Dedicated completion tool fixture'}).reference;
  const tools=new Map();const ctx={tools:{register:(tool)=>tools.set(tool.name,tool)},systemPrompt:{section:()=>{}},effect:()=>{},get:(name)=>name==='attachments'?{saveImages:async(images)=>images.map((im,i)=>({id:'fake-attachment-'+i,mediaType:im.mediaType,name:im.name}))}:undefined,webServer:{register:()=>()=>{}}};
  apply(ctx,{dataDir,libraryDir,referenceSettingsDir,workspaceRoot,browserPath:path.join(root,'missing-browser.exe')});const tool=tools.get('pm_reference_completion');assert.ok(tool,'dedicated completion tool must be registered');assert.ok(fs.readFileSync(new URL('../cordis.patch.yml',import.meta.url),'utf8').includes('- pm_reference_completion'));
  const first=await tool.execute({action:'next',mode:'random',kinds:['user-references']},{});assert.equal(first.ok,true);assert.equal(first.mode,'random');assert.equal(first.item.id,added.id);assert.equal(first.item.imageAttached,true);assert.equal(first.attachments.length,1);assert.equal(first.attachments[0].attachment.id,'fake-attachment-0');
  const repeated=await tool.execute({action:'next',mode:'random',kinds:['user-references']},{});assert.equal(repeated.exhausted,true);assert.equal(repeated.item,null);assert.equal(repeated.reason,'only_offered_candidate');assert.match(repeated.note,/不会自动重复推荐/);
  const specified=await tool.execute({action:'next',id:added.id},{});assert.equal(specified.item.id,added.id);assert.equal(specified.mode,'specified');assert.equal(specified.attachments.length,1);
  const skipped=await tool.execute({action:'skip',id:added.id},{});assert.equal(skipped.skipped,true);
  const reopened=await tool.execute({action:'next',mode:'random',kinds:['user-references']},{});assert.equal(reopened.exhausted,true,'skip without includeSkipped leaves empty pool');
  const explicitlyIncluded=await tool.execute({action:'next',mode:'random',kinds:['user-references'],includeSkipped:true},{});assert.equal(explicitlyIncluded.item.id,added.id);
  caps.write({...caps.read(),profileAspectCompletion:'off'});await assert.rejects(()=>tool.execute({action:'next',mode:'random',kinds:['user-references']},{}),error=>error.code==='E_CAPABILITY_DISABLED');
  await assert.rejects(()=>tool.execute({action:'bad'},{}),/action must be "next" or "skip"/);
});

function fileURLToPathSafe(url){return decodeURIComponent(new URL(url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));}
