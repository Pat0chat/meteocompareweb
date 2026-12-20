// MCX2: one authenticated response, fixed header + changed frame payloads.
// Stable numeric IDs are append-only and match the firmware PAGES array.
import {DISPLAY_PAGES} from './display-contracts.js';
import {FRAME_BYTES} from './display-renderer.js';
export const MAX_PAGES=6,MANIFEST_BYTES=1+MAX_PAGES*33,HEADER_BYTES=4+MANIFEST_BYTES+MAX_PAGES*5;
export const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
export const shaTag=async bytes=>'"'+hex(await crypto.subtle.digest('SHA-256',bytes))+'"';
export function makeManifest(pages,tags){
  if(!pages.length||pages.length>MAX_PAGES||new Set(pages).size!==pages.length)throw Error('INVALID_PAGES');
  const bytes=new Uint8Array(MANIFEST_BYTES);bytes[0]=pages.length;
  pages.forEach((page,i)=>{
    const id=DISPLAY_PAGES.findIndex(p=>p.id===page),tag=tags[page];
    if(id<0||!/^"[a-f0-9]{64}"$/.test(tag||''))throw Error('INVALID_MANIFEST');
    bytes[1+i*33]=id;bytes.set(Uint8Array.from(tag.slice(1,-1).match(/../g),b=>parseInt(b,16)),2+i*33);
  });
  return bytes;
}
export function parseHave(header){
  const found=new Map();if(!header)return found;
  if(header.length>MAX_PAGES*68)throw Error('INVALID_HAVE');
  for(const entry of header.split(',')){
    const match=/^([0-5]):([a-f0-9]{64})$/.exec(entry);
    if(!match||found.has(+match[1]))throw Error('INVALID_HAVE');
    found.set(+match[1],'"'+match[2]+'"');
  }
  return found;
}
// Byte RLE/PackBits variant: 0..127 => next n+1 literal bytes;
// 128..255 => repeat following byte (n&127)+1 times.
// Only send compressed representation when it is strictly smaller than raw.
export function encodeRle(bytes){
  const out=[];let i=0;
  const runAt=j=>{let n=1;while(n<128&&j+n<bytes.length&&bytes[j+n]===bytes[j])n++;return n;};
  while(i<bytes.length){
    const run=runAt(i);
    if(run>=3){out.push(127+run,bytes[i]);i+=run;continue;}
    const start=i;i+=run;
    while(i<bytes.length&&i-start<128){const n=runAt(i);if(n>=3)break;i+=Math.min(n,128-(i-start));}
    out.push(i-start-1);for(let j=start;j<i;j++)out.push(bytes[j]);
  }
  return Uint8Array.from(out);
}
export function decodeRle(bytes,size=FRAME_BYTES){
  const out=new Uint8Array(size);let i=0,j=0;
  while(i<bytes.length){const control=bytes[i++],n=(control&127)+1;if(j+n>size)throw Error('RLE_OVERFLOW');
    if(control>=128){if(i>=bytes.length)throw Error('RLE_TRUNCATED');out.fill(bytes[i++],j,j+n);}
    else{if(i+n>bytes.length)throw Error('RLE_TRUNCATED');out.set(bytes.subarray(i,i+n),j);i+=n;}
    j+=n;
  }
  if(j!==size)throw Error('RLE_LENGTH');return out;
}
export function makeSyncBody(manifest,frames,have){
  const head=new Uint8Array(HEADER_BYTES);head.set([77,67,88,50]);head.set(manifest,4);
  const dv=new DataView(head.buffer),payloads=[];
  let length=HEADER_BYTES;
  for(let i=0;i<manifest[0];i++){
    const id=manifest[1+33*i],tag='"'+hex(manifest.subarray(2+33*i,34+33*i))+'"',raw=frames[i];
    if(raw.byteLength!==FRAME_BYTES)throw Error('INVALID_FRAME');
    if(have.get(id)===tag)continue; // codec 0 len 0: reuse verified local frame
    const compressed=encodeRle(raw),use=compressed.length<raw.length,data=use?compressed:raw;
    const offset=4+MANIFEST_BYTES+i*5;head[offset]=use?2:1;dv.setUint32(offset+1,data.length);
    payloads.push(data);length+=data.length;
  }
  const bytes=new Uint8Array(length);bytes.set(head);let offset=HEADER_BYTES;
  for(const p of payloads){bytes.set(p,offset);offset+=p.length;}
  return bytes;
}
