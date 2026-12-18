import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
globalThis.location = {search:'',pathname:'/'};
globalThis.window = {location};
const {default:App} = await import('../node_modules/.cache/desk/App.js');
const now=Date.now();
const market={symbol:'BTC',price:100,priceObservedAt:now,priceReceivedAt:now,changePct:1,candles:[]};
const data={ts:now,receivedOnClient:now,assets:{BTC:market},opportunities:{BTC:{filterGates:[]}},setups:[]};
globalThis.sessionStorage={getItem:()=>JSON.stringify(data)};
for(const proMode of [true,false]){
 globalThis.localStorage={getItem:key=>key.includes('prefs')?JSON.stringify({onboarded:true,proMode}):null};
 for(const state of ['Waiting','Forming','Confirmed','Blocked']){
   const s={id:'s',asset:'BTC',direction:'long',entry:100,stop:98.6,target:103.64,expiresAt:new Date(now+60000).toISOString(),feeCheck:{safeMaxLeverage:20}};
   data.stalkingSetups=state==='Forming'?[s]:[];
   data.setups=['Blocked','Confirmed'].includes(state)?[s]:[];
   market.stale=state==='Blocked';
   const html=renderToStaticMarkup(React.createElement(App));
   assert.ok(html.includes(state),state);
   assert.equal(html.includes(proMode?'Log paper setup':'Track My Trade'),state==='Confirmed');
   console.log(proMode,state,'OK');
 }
}