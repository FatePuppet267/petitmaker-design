/**
 * Small, local-only image measurements for reference review. No network, no
 * external program, no model call. MVP supports non-interlaced 8-bit RGB/RGBA
 * PNG, sufficient for our own generated previews/audit images.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { findBrowser } from '../../lib/preview-browser.mjs';

const PNG = Buffer.from([137,80,78,71,13,10,26,10]);
const MAX_PIXELS = 25_000_000;
function crc32(buf) { let c=0xffffffff; for(const b of buf){c^=b; for(let k=0;k<8;k++) c=(c>>>1)^((c&1)?0xedb88320:0);} return (c^0xffffffff)>>>0; }
function chunk(type,data){const t=Buffer.from(type);const out=Buffer.alloc(12+data.length);out.writeUInt32BE(data.length,0);t.copy(out,4);data.copy(out,8);out.writeUInt32BE(crc32(Buffer.concat([t,data])),8+data.length);return out;}
/** Decode PNG to tightly packed RGBA. Reject malformed/unsupported images rather than guessing. */
export function decodePng(bytes){
 const b=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes); if(b.length<33||!b.subarray(0,8).equals(PNG))throw new Error('not a PNG');
 let p=8,w=0,h=0,channels=0,type=0; const idat=[];
 while(p+12<=b.length){const len=b.readUInt32BE(p),kind=b.toString('ascii',p+4,p+8);if(p+12+len>b.length)throw new Error('truncated PNG chunk');const data=b.subarray(p+8,p+8+len);if(kind==='IHDR'){w=data.readUInt32BE(0);h=data.readUInt32BE(4);const depth=data[8];type=data[9];if(depth!==8||![2,6].includes(type)||data[12]!==0)throw new Error('only non-interlaced 8-bit RGB/RGBA PNG is supported');channels=type===6?4:3;if(!w||!h||w*h>MAX_PIXELS)throw new Error('invalid or too-large PNG dimensions');}else if(kind==='IDAT')idat.push(data);else if(kind==='IEND')break;p+=12+len;}
 if(!w||!channels||!idat.length)throw new Error('incomplete PNG'); const raw=zlib.inflateSync(Buffer.concat(idat)); const stride=w*channels;if(raw.length!==(stride+1)*h)throw new Error('unexpected PNG scanline size');const rgba=Buffer.alloc(w*h*4);let prev=Buffer.alloc(stride);
 for(let y=0;y<h;y++){const off=y*(stride+1),f=raw[off];if(f>4)throw new Error('unsupported PNG filter');const row=Buffer.alloc(stride);for(let x=0;x<stride;x++){const a=x>=channels?row[x-channels]:0,bb=prev[x],c=x>=channels?prev[x-channels]:0;let v=raw[off+1+x];if(f===1)v+=a;else if(f===2)v+=bb;else if(f===3)v+=Math.floor((a+bb)/2);else if(f===4){const pa=Math.abs(bb-c),pb=Math.abs(a-c),pc=Math.abs(a+bb-2*c);v+=pa<=pb&&pa<=pc?a:pb<=pc?bb:c;}row[x]=v&255;}for(let x=0;x<w;x++){const s=x*channels,d=(y*w+x)*4;rgba[d]=row[s];rgba[d+1]=row[s+1];rgba[d+2]=row[s+2];rgba[d+3]=channels===4?row[s+3]:255;}prev=row;}
 return {width:w,height:h,rgba};
}
export function encodePng({width,height,rgba}){if(!width||!height||width*height>MAX_PIXELS||rgba.length!==width*height*4)throw new Error('invalid RGBA image dimensions');const stride=width*4,raw=Buffer.alloc((stride+1)*height);for(let y=0;y<height;y++){raw[y*(stride+1)]=0;rgba.copy(raw,y*(stride+1)+1,y*stride,(y+1)*stride);}const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;return Buffer.concat([PNG,chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);}
function hex(r,g,b){return '#'+[r,g,b].map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');}
/** Dominant opaque colours with deterministic 5-bit RGB bucket averaging; returns auto-measurement candidates, not taste. */
export function measurePalette(image,{top=8,exclude=[]}={}){
  const {width,height,rgba}=image; if(top<1||top>32)throw new Error('top must be 1–32');
  if(!Array.isArray(exclude))throw new Error('exclude must be an array of hex colors');
  const excludedKeys=new Set(exclude.map((x)=>{const m=/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(x)); if(!m)throw new Error('exclude colors must be #rrggbb'); const r=parseInt(m[1],16),g=parseInt(m[2],16),b=parseInt(m[3],16); return ((r>>3)<<10)|((g>>3)<<5)|(b>>3);}));
  const buckets=new Map(); let opaque=0,excludedSamples=0; const step=Math.max(1,Math.floor(Math.sqrt(width*height/65536)));
  for(let y=0;y<height;y+=step)for(let x=0;x<width;x+=step){const i=(y*width+x)*4,a=rgba[i+3];if(a<128)continue;const r=rgba[i],g=rgba[i+1],b=rgba[i+2],key=((r>>3)<<10)|((g>>3)<<5)|(b>>3);if(excludedKeys.has(key)){excludedSamples++;continue;}let q=buckets.get(key);if(!q){q={count:0,r:0,g:0,b:0};buckets.set(key,q);}q.count++;q.r+=r;q.g+=g;q.b+=b;opaque++;}
  const total=opaque+excludedSamples; return {method:'rgb-5bit-bucket-average',sampleStep:step,opaqueSamples:total,excludedSamples,excludedColors:[...new Set(exclude.map((x)=>String(x).toLowerCase()))],quantized:true,colors:opaque?[...buckets.values()].sort((a,b)=>b.count-a.count).slice(0,top).map(q=>({hex:hex(q.r/q.count,q.g/q.count,q.b/q.count),share:Number((q.count/opaque).toFixed(4))})):[]};
}
/** Crop to half-open pixel box [x1,x2) × [y1,y2); x2/y2 are exclusive. */
export function cropRgba(image,{x1,y1,x2,y2}){for(const [n,v] of Object.entries({x1,y1,x2,y2}))if(!Number.isInteger(v))throw new Error(n+' must be an integer');if(x1<0||y1<0||x2<=x1||y2<=y1||x2>image.width||y2>image.height)throw new Error('crop box outside image or empty');const w=x2-x1,h=y2-y1,out=Buffer.alloc(w*h*4);for(let y=0;y<h;y++)image.rgba.copy(out,y*w*4,((y+y1)*image.width+x1)*4,((y+y1)*image.width+x2)*4);return {width:w,height:h,rgba:out};}
/** Per-channel threshold pixel diff + worst cells in a fixed 8×8 grid. Not a semantic image-quality judgement. */
export function pixelDiff(original,rebuilt,{threshold=16}={}){if(original.width!==rebuilt.width||original.height!==rebuilt.height)throw new Error('images must have identical dimensions');if(!(threshold>=0&&threshold<=255))throw new Error('threshold must be 0–255');const {width:w,height:h}=original;const cols=8,rows=8,cells=Array.from({length:cols*rows},(_,i)=>({i,differing:0,total:0}));let differing=0;for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;const d=Math.max(Math.abs(original.rgba[i]-rebuilt.rgba[i]),Math.abs(original.rgba[i+1]-rebuilt.rgba[i+1]),Math.abs(original.rgba[i+2]-rebuilt.rgba[i+2]),Math.abs(original.rgba[i+3]-rebuilt.rgba[i+3]));const cell=cells[Math.min(rows-1,Math.floor(y*rows/h))*cols+Math.min(cols-1,Math.floor(x*cols/w))];cell.total++;if(d>threshold){differing++;cell.differing++;}}return {threshold,width:w,height:h,differingPixels:differing,totalPixels:w*h,diffRatio:Number((differing/(w*h)).toFixed(6)),worstRegions:cells.filter(c=>c.differing).sort((a,b)=>b.differing/b.total-a.differing/a.total||b.differing-a.differing).slice(0,5).map(c=>({x1:Math.floor((c.i%cols)*w/cols),y1:Math.floor(Math.floor(c.i/cols)*h/rows),x2:Math.floor(((c.i%cols)+1)*w/cols),y2:Math.floor((Math.floor(c.i/cols)+1)*h/rows),ratio:Number((c.differing/c.total).toFixed(4)),differing:c.differing,total:c.total}))};}
export function readLocalPng(filePath){return decodePng(fs.readFileSync(filePath));}
function mimeFor(filePath){return ({'.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.png':'image/png'})[path.extname(filePath).toLowerCase()]||null;}
/** General image input: PNG uses the pure decoder; other formats use the already-installed local Edge canvas (no network/model). */
export function decodeImageBytes(bytes,mime='image/png'){
 const b=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes); if(mime==='image/png'||b.subarray(0,8).equals(PNG))return decodePng(b);
 if(!['image/jpeg','image/webp','image/gif'].includes(mime))throw new Error('unsupported image type: '+mime);
 if(b.length>25*1024*1024)throw new Error('image too large for local canvas decoding');
 const html='<!doctype html><meta charset="utf-8"><body><img id="i"><pre id="out">PENDING</pre><script>const i=document.getElementById("i"),o=document.getElementById("out");i.onload=()=>{try{const c=document.createElement("canvas");c.width=i.naturalWidth;c.height=i.naturalHeight;const g=c.getContext("2d");g.drawImage(i,0,0);o.textContent=c.toDataURL("image/png");}catch(e){o.textContent="ERROR:"+e.message;}};i.onerror=()=>{o.textContent="ERROR:image load failed"};i.src="data:'+mime+';base64,'+b.toString('base64')+'";</script></body>';
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pm-local-vision-profile-')); const file=path.join(dir,'decode.html'); fs.writeFileSync(file,html,'utf8');
 try{const res=spawnSync(findBrowser(),['--headless=new','--disable-gpu','--no-sandbox','--disable-background-networking','--no-first-run','--hide-scrollbars',`--user-data-dir=${path.join(dir,'profile')}`,'--virtual-time-budget=8000','--dump-dom',new URL('file:///'+file.replace(/\\/g,'/')).href],{timeout:30000,encoding:'utf8',maxBuffer:160*1024*1024,windowsHide:true});
  const stdout=String(res.stdout||''); const m=/<pre id="out">([\s\S]*?)<\/pre>/.exec(stdout); const val=m?m[1].trim():''; if(val.startsWith('ERROR:'))throw new Error('local canvas decode failed: '+val.slice(6,240)); const data=/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(val); if(!data)throw new Error('local canvas decode produced no PNG (Edge '+String(res.status??'null')+(res.error?' '+res.error.message:'')+')'); return decodePng(Buffer.from(data[1],'base64'));
 }finally{try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}
}
export function readLocalImage(filePath){const bytes=fs.readFileSync(filePath);const mime=mimeFor(filePath);if(!mime)throw new Error('unsupported image extension');return decodeImageBytes(bytes,mime);}
/** Local diff visualization: changed pixels red, unchanged context dimmed. Visual QA aid only. */
export function renderDiffHeatmap(original,rebuilt,{threshold=16}={}){
 if(original.width!==rebuilt.width||original.height!==rebuilt.height)throw new Error('images must have identical dimensions');
 if(!(threshold>=0&&threshold<=255))throw new Error('threshold must be 0–255');
 const {width:w,height:h}=original; const out=Buffer.alloc(w*h*4);
 for(let i=0;i<w*h;i++){const s=i*4;const d=Math.max(Math.abs(original.rgba[s]-rebuilt.rgba[s]),Math.abs(original.rgba[s+1]-rebuilt.rgba[s+1]),Math.abs(original.rgba[s+2]-rebuilt.rgba[s+2]),Math.abs(original.rgba[s+3]-rebuilt.rgba[s+3]));if(d>threshold){out[s]=230;out[s+1]=Math.max(0,160-Math.min(140,d));out[s+2]=30;out[s+3]=255;}else{const gray=Math.round((original.rgba[s]*0.299+original.rgba[s+1]*0.587+original.rgba[s+2]*0.114)*0.42+125);out[s]=gray;out[s+1]=gray;out[s+2]=gray;out[s+3]=255;}}
 return {width:w,height:h,rgba:out};
}
/** Write a crop only beneath an already-authorized library directory. */
export function writePngFile(filePath,image){const out=path.resolve(filePath);fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,encodePng(image));return out;}