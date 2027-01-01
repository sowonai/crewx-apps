// The producer script the App puts into each document it builds. The client program is the generated, frozen copy of the
// verified producer; this file only serialises the identity the same way the producer does. Advisory only: nothing here
// grants capture, calls the Host or changes the frame's sandbox, CSP or assets.

import { MEASUREMENT_CLIENT_SOURCE } from './measurement-producer.generated';

const DOCUMENT_ID = /^doc_[0-9a-f]{32}$/u;
const EPOCH = /^[0-9a-f]{32}$/u;
const NAVIGATION_CLIENT_SOURCE = `
const NAVIGATION_NAMESPACE='crewx:html-viewer-navigation';
const pendingLinks=new WeakMap();
document.addEventListener('click',event=>{
  const target=event.target;
  const anchor=target instanceof Element?target.closest('a[href]'):null;
  if(!anchor)return;
  const href=anchor.getAttribute('href');
  if(href===null)return;
  pendingLinks.set(event,{href});
},true);
const installLinkClickHandler=()=>window.addEventListener('click',event=>{
  const request=pendingLinks.get(event);
  if(!request||event.defaultPrevented)return;
  if(event.cancelable)event.preventDefault();
  if(typeof request.href!=='string'||request.href.length>2048)return;
  const href=request.href.trim();
  if(href.startsWith('#')){window.location.hash=href;return;}
  window.parent.postMessage({namespace:NAVIGATION_NAMESPACE,version:1,type:'link',documentId:CONFIG.documentId,documentEpoch:CONFIG.documentEpoch,href:request.href},'*');
},false);
if(document.readyState==='complete')window.setTimeout(installLinkClickHandler,0);
else window.addEventListener('load',()=>window.setTimeout(installLinkClickHandler,0),{once:true});
document.addEventListener('submit',event=>{if(event.cancelable)event.preventDefault();},true);
window.addEventListener('message',event=>{
  if(event.source!==window.parent)return;
  const data=event.data;
  if(!data||typeof data!=='object'||Array.isArray(data))return;
  const keys=Object.keys(data).sort();
  if(keys.length!==6||keys.join(',')!=='documentEpoch,documentId,fragment,namespace,type,version'
    ||data.namespace!==NAVIGATION_NAMESPACE||data.version!==1||data.type!=='set-fragment'
    ||data.documentId!==CONFIG.documentId||data.documentEpoch!==CONFIG.documentEpoch
    ||typeof data.fragment!=='string'||data.fragment.length>1024
    ||(data.fragment!==''&&!data.fragment.startsWith('#')))return;
  if(data.fragment){
    const fragmentLink=Array.from(document.querySelectorAll('a[href]')).find(anchor=>anchor.getAttribute('href')?.trim()===data.fragment);
    if(fragmentLink){fragmentLink.click();return;}
  }
  window.location.hash=data.fragment;
});
window.addEventListener('message',event=>{
  if(event.source!==window.parent)return;
  const data=event.data;
  if(!data||typeof data!=='object'||Array.isArray(data))return;
  if(Object.keys(data).sort().join(',')!=='documentEpoch,documentId,namespace,type,version,x,y'
    ||data.namespace!==NAVIGATION_NAMESPACE||data.version!==1||data.type!=='set-scroll'
    ||data.documentId!==CONFIG.documentId||data.documentEpoch!==CONFIG.documentEpoch
    ||!Number.isFinite(data.x)||!Number.isFinite(data.y))return;
  const root=document.scrollingElement||document.documentElement;
  window.scrollTo({left:Math.min(Math.max(data.x,0),Math.max(0,root.scrollWidth-window.innerWidth)),
    top:Math.min(Math.max(data.y,0),Math.max(0,root.scrollHeight-window.innerHeight)),behavior:'instant'});
});
`;

/** The attribute the producer script carries, as the verified producer writes it. */
export const MEASUREMENT_SCRIPT_ATTRIBUTE = ['data-crewx-html-viewer-measurement', 'v1'] as const;

/**
 * The text of the producer's script element for one document: `(()=>{const CONFIG=<json>;<client>})();`. The config is the same
 * JSON the producer writes, with every `<` escaped, so the script never closes early inside srcdoc.
 */
export function measurementScriptBody(documentId: string, documentEpoch: string): string {
  if (!DOCUMENT_ID.test(documentId) || !EPOCH.test(documentEpoch)) throw new Error('The measurement identity is not valid.');
  const config = JSON.stringify({ documentId, documentEpoch }).replace(/</g, '\\u003c');
  return `(()=>{const CONFIG=${config};${MEASUREMENT_CLIENT_SOURCE}${NAVIGATION_CLIENT_SOURCE}})();`;
}

/** A fresh 128-bit lowercase hex epoch for one successful view build. */
export function randomDocumentEpoch(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}
