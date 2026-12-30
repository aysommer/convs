import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parsePeople, parseLists, parseRelationship, peoplePath } from "../src/services/connections.ts";
const id="11111111-1111-4111-8111-111111111111";
test("connection data excludes unexpected private fields",()=>{
  assert.deepEqual(parsePeople({items:[{id,handle:"fixture",display_name:null,email:"secret"}],next_offset:50}),{items:[{id,handle:"fixture"}],next_offset:50});
  assert.equal(parsePeople({items:[{id:"bad",handle:"fixture"}]}),undefined);
  assert.equal(parsePeople({items:[{id,handle:"../account"}]}),undefined);
  assert.equal(parsePeople({items:Array(51).fill({id,handle:"fixture"})}),undefined);
});
test("friend lists and relationship state validate server data",()=>{
  assert.deepEqual(parseLists({items:[{id,name:"Close",owner:"secret"}]}),[{id,name:"Close"}]);
  assert.equal(parseLists({items:[{id:"bad",name:"Close"}]}),undefined);
  assert.deepEqual(parseRelationship({relationship:"incoming",following:false,muted:false,blocked:false}),{relationship:"incoming",following:false,muted:false,blocked:false});
  assert.equal(parseRelationship({relationship:"bogus",following:false,muted:false,blocked:false}),undefined);
  assert.equal(peoplePath("me/connections","friends","a&kind=blocked"),"me/connections?kind=friends&q=a%26kind%3Dblocked&offset=0");
});
