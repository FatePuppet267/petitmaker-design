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
import { findBrowser } from './preview-browser.mjs';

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
/** Crop to half-open pixel box [x1,x2) × [y1,y2); x2/y2 are exclusive. */
export function cropRgba(image,{x1,y1,x2,y2}){for(const [n,v] of Object.entries({x1,y1,x2,y2}))if(!Number.isInteger(v))throw new Error(n+' must be an integer');if(x1<0||y1<0||x2<=x1||y2<=y1||x2>image.width||y2>image.height)throw new Error('crop box outside image or empty');const w=x2-x1,h=y2-y1,out=Buffer.alloc(w*h*4);for(let y=0;y<h;y++)image.rgba.copy(out,y*w*4,((y+y1)*image.width+x1)*4,((y+y1)*image.width+x2)*4);return {width:w,height:h,rgba:out};}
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
/** Write a crop only beneath an already-authorized library directory. */
export function writePngFile(filePath,image){const out=path.resolve(filePath);fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,encodePng(image));return out;}
