import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {inspectPrivateState, inspectVisible} from './page.mjs';

test('outcome assertions require rendered visibility through every ancestor',async()=>{
  const inspect = (styles={}, ancestorStyles={}, options={}) => {
    const ancestor={style:ancestorStyles};
    const element={textContent:'Confirmed',parentElement:ancestor,style:styles,
      getBoundingClientRect:()=>({width:100,height:30}),...options};
    return inspectVisible(expression=>runInNewContext(expression,{
      document:{querySelector:()=>element},
      getComputedStyle:node=>({display:'block',visibility:'visible',opacity:'1',contentVisibility:'visible',...node.style}),
    }),'h1','Confirmed');
  };
  assert.equal(await inspect(),true);
  for (const style of [{visibility:'hidden'},{visibility:'collapse'},{opacity:'0'},
    {display:'none'},{contentVisibility:'hidden'}]) {
    assert.equal(await inspect(style),false);
    assert.equal(await inspect({},style),false);
  }
  assert.equal(await inspect({},{},{getBoundingClientRect:()=>({width:0,height:30})}),false);
  assert.equal(await inspect({},{},{textContent:'Pending'}),false);
  assert.equal(await inspect({},{},{checkVisibility:()=>false}),false);
});

const phase = {privateSelectors:['.private'],storageKeys:['test-private']};
function inspect({cookies=[], caches=[], databases=[], stored=false, element=false, cacheAvailable=true}={}) {
  return inspectPrivateState(async(method,params)=>{
    assert.equal(method,'Storage.getCookies');
    assert.equal(params,undefined);
    return {cookies};
  },expression=>runInNewContext(expression, {
    caches:cacheAvailable ? {keys:async()=>caches} : undefined,
    indexedDB:{databases:async()=>databases},
    document:{querySelector:()=>element},
    localStorage:{getItem:()=>stored ? 'test-private-value':null},
    sessionStorage:{getItem:()=>null},
  }), 'http://127.0.0.1:3000',phase);
}
test('private-state inspection includes HttpOnly cookies and offline stores',async()=>{
  assert.equal(await inspect(),true);
  for (const state of [
    {cookies:[{name:'test-session',domain:'127.0.0.1',path:'/',httpOnly:true}]},
    {caches:['test-private-cache']}, {databases:[{name:'test-private-database'}]},
    {stored:true}, {element:true}, {cacheAvailable:false},
  ]) assert.equal(await inspect(state),false);
});

test('private-state inspection rejects host cookies across every path',async()=>{
  for (const domain of ['127.0.0.1','.127.0.0.1']) {
    for (const path of ['/account','/account/private','/unvisited']) {
      assert.equal(await inspect({cookies:[{name:'test-session',domain,path,httpOnly:true,secure:true}]}),false);
    }
  }
  assert.equal(await inspect({cookies:[{name:'test-unrelated',domain:'127.0.0.2',path:'/account',httpOnly:true}]}),true);
});
