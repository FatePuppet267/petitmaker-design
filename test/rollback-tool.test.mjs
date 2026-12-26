import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { WorkflowEngine } from '../lib/workflow-engine.mjs';

test('pm_rollback_to_concept host gate needs a literal latest-user message containing both rollback intent and keep/discard choice', async (t) => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pm-rollback-tool-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dataDir=path.join(root,'data'),libraryDir=path.join(root,'maps'),referenceSettingsDir=path.join(root,'settings'),workspaceRoot=path.join(root,'workspace');fs.mkdirSync(workspaceRoot,{recursive:true});
  const engine=new WorkflowEngine(dataDir);engine.open({mapId:'hexia',area:'20,104-51,119',tileSize:16,projectId:'rollback-gate-test',theme:'回退归因测试',style:'自然'});
  const s=engine.load('rollback-gate-test');s.phase='tiles';s.plan={title:'旧方案'};s.planApproval={approved:true,approvedAt:new Date().toISOString()};engine.save(s);
  const tools=new Map();const ctx={tools:{register:(tool)=>tools.set(tool.name,tool)},systemPrompt:{section:()=>{}},effect:()=>{},get:()=>undefined,webServer:{register:()=>()=>{}}};
  apply(ctx,{dataDir,libraryDir,referenceSettingsDir,workspaceRoot,browserPath:path.join(root,'missing.exe')});
  const tool=tools.get('pm_rollback_to_concept');assert.ok(tool,'rollback tool must be registered');
  assert.ok(tool.parameters.properties.confirmed&&tool.parameters.properties.retainCurrent&&tool.parameters.properties.userConfirmationQuote);
  let events=[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'这个成品我不满意。'}]}}];const exec={agent:{id:'rollback-test-session',session:{readEvents:async()=>events}}};
  let r=await tool.execute({projectId:'rollback-gate-test'},exec);assert.equal(r.needsUserChoice,true);assert.equal(engine.load('rollback-gate-test').phase,'tiles');
  r=await tool.execute({projectId:'rollback-gate-test',confirmed:true,retainCurrent:true,userConfirmationQuote:'这个成品我不满意。'},exec);assert.equal(r.code,'E_ROLLBACK_USER_CHOICE_INCOMPLETE');assert.equal(engine.load('rollback-gate-test').phase,'tiles');
  await assert.rejects(()=>tool.execute({projectId:'rollback-gate-test',confirmed:true,retainCurrent:true,userConfirmationQuote:'不是用户说的这句'},exec),e=>e.code==='E_ROLLBACK_USER_CONFIRMATION_MISMATCH');
  events=[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'重新开始，不保留当前版本。'}]}}];
  r=await tool.execute({projectId:'rollback-gate-test',confirmed:true,retainCurrent:true,userConfirmationQuote:'重新开始，不保留当前版本。'},exec);assert.equal(r.code,'E_ROLLBACK_USER_CHOICE_INCOMPLETE','requesting keep when user said discard must not mutate');
  assert.equal(engine.load('rollback-gate-test').phase,'tiles');
  r=await tool.execute({projectId:'rollback-gate-test',confirmed:true,retainCurrent:false,userConfirmationQuote:'重新开始，不保留当前版本。'},exec);assert.equal(r.ok,true);assert.equal(r.retainedCurrent.retained,false);assert.equal(engine.load('rollback-gate-test').phase,'concept');
});
