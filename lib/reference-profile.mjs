/** Orthogonal reference profile. Classification guides usage; it never grants visibility or approval. */
export const REFERENCE_PROFILE_VERSION = 1;
export const PROFILE_DOMAINS = Object.freeze(['game-blueprint','game-schematic','game-screenshot','real-landscape','illustration','graphic-design','diagram','unknown']);
export const PROFILE_VIEWS = Object.freeze(['orthographic-topdown','isometric','perspective','eye-level','mixed','non-spatial','unknown']);
export const PROFILE_TRANSFERS = Object.freeze(['direct-game-blueprint','schematic','inspirational','visual-only','unknown']);
export const PROFILE_SOURCES = Object.freeze(['known-origin','model-vision','user-stated','user-override','legacy-unknown']);
const DEFAULT_VIEW = { 'game-blueprint':'orthographic-topdown','game-schematic':'orthographic-topdown','game-screenshot':'perspective','real-landscape':'perspective',diagram:'orthographic-topdown',illustration:'non-spatial','graphic-design':'non-spatial',unknown:'unknown' };
const DEFAULT_TRANSFER = { 'game-blueprint':'direct-game-blueprint','game-schematic':'schematic','game-screenshot':'inspirational','real-landscape':'inspirational',diagram:'schematic',illustration:'visual-only','graphic-design':'visual-only',unknown:'unknown' };
const TRANSFER_PURPOSES = {
  'direct-game-blueprint':['layout','palette','planting','materials','furnitureDensity','terrain','localFeature'],
  schematic:['layout','palette','planting','materials','furnitureDensity','terrain','localFeature'],
  inspirational:['palette','planting','materials','localFeature'],
  'visual-only':['palette'],
  unknown:[],
};
const BOUNDARIES = {
  'direct-game-blueprint':'游戏原生授权蓝图：可参考真实格子/物件组合；仍需考虑版本、可建性和实际质量，不能自动视为最佳布局。',
  schematic:'游戏俯视示意：可参考分区与相对关系；不是可直接施工的完整蓝图，面积/密度须另用真实引擎数据核对。',
  inspirational:'启发型参考（如3D截图/现实照片）：可借鉴配色、材质、植物或局部氛围；透视、遮挡与现实规则不能直接换算成游戏格子、面积、精确密度或完整布局。',
  'visual-only':'仅视觉参考（如角色插画/平面设计）：可借鉴配色、母题或氛围；不得据此推断地图布局、地形、家具密度或可施工性。',
  unknown:'未分类参考：只可作一般灵感，不应据此推断精确空间布局/面积/密度；用户可纠正类型。',
};
const clean=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
export function makeProfile(domain='unknown',{view,confidence='medium',evidence=[],source='model-vision',userOverride=false}={}){
  if(!PROFILE_DOMAINS.includes(domain)) throw Object.assign(new Error('invalid reference profile domain'),{code:'E_PROFILE_INVALID'});
  const inferredView=DEFAULT_VIEW[domain]; const resolvedView=view||inferredView;
  if(!PROFILE_VIEWS.includes(resolvedView)) throw Object.assign(new Error('invalid reference profile view'),{code:'E_PROFILE_INVALID'});
  if(!['high','medium','low'].includes(confidence)) throw Object.assign(new Error('invalid profile confidence'),{code:'E_PROFILE_INVALID'});
  if(!Array.isArray(evidence)||evidence.length>3||evidence.some(x=>typeof x!=='string'||[...x.trim()].length>160)) throw Object.assign(new Error('profile evidence must be up to 3 short strings'),{code:'E_PROFILE_INVALID'});
  const transfer=DEFAULT_TRANSFER[domain];
  // Perspective/eye-level evidence is never direct even if someone proposes direct. Domain rules are authoritative.
  return {schemaVersion:REFERENCE_PROFILE_VERSION,domain,view:resolvedView,spatialTransfer:transfer,confidence,evidence:evidence.map(x=>x.trim()).filter(Boolean),source,userOverride:!!userOverride,allowedPurposes:[...(TRANSFER_PURPOSES[transfer]||[])],usageBoundary:BOUNDARIES[transfer]};
}
export function normalizeProfileInput(input,{source='model-vision'}={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Object.assign(new Error('profile must be an object'),{code:'E_PROFILE_INVALID'});
  if(!PROFILE_DOMAINS.includes(input.domain))throw Object.assign(new Error('invalid reference profile domain'),{code:'E_PROFILE_INVALID'});
  return makeProfile(input.domain,{view:input.view,confidence:input.confidence||'medium',evidence:input.evidence||[],source:input.source||source,userOverride:source==='user-override'});
}
export function knownStarterProfile(){return makeProfile('game-blueprint',{confidence:'high',evidence:['授权内置蓝图记录与俯视预览'],source:'known-origin'});}
export function knownWorkProfile(){return makeProfile('game-schematic',{confidence:'medium',evidence:['归档作品的概念示意/审计图'],source:'known-origin'});}
export function legacyUnknownProfile(){return {...makeProfile('unknown',{confidence:'low',evidence:[],source:'legacy-unknown'}),usageBoundary:BOUNDARIES.unknown};}
/** Missing purpose = general lookup (boundary still returned). Explicit purpose requires compatible profile OR an explicit user-approved aspect of that purpose. */
export function profileAllowsPurpose(profile,purpose,{approvedAspect=false,pinned=false}={}){
  if(!purpose)return {allowed:true,basis:'general'};
  if(approvedAspect)return {allowed:true,basis:'user-approved-aspect'};
  if(pinned)return {allowed:true,basis:'explicit-task-pin',caveat:'固定参考不等于可直接量测；仍须遵守用途边界。'};
  if((profile?.allowedPurposes||[]).includes(purpose))return {allowed:true,basis:'profile'};
  return {allowed:false,basis:'profile-incompatible',reason:`该参考画像为 ${profile?.spatialTransfer||'unknown'}，不适用于 ${purpose} 精确用途；可查其允许的 ${profile?.allowedPurposes?.join('/')||'无'} 或让用户明确审批某个方面。`};
}
