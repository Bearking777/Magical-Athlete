import test from "node:test";
import assert from "node:assert/strict";
import { planPixiMoves } from "./pixi-move-planner.mjs";

const racer=(id,pos,extra={})=>({id,pos,finished:false,eliminated:false,...extra});
test("plans only position changes for existing active racers",()=>{
 const moves=planPixiMoves([racer("baby",2),racer("hare",5)],
  [racer("baby",7),racer("hare",5)]);
 assert.deepEqual(moves,[{id:"baby",from:2,to:7,warp:false}]);
});
test("uses the matching authoritative move event to identify warps",()=>{
 const moves=planPixiMoves([racer("baby",2)],[racer("baby",8)],[
  {type:"move",data:{racer:"baby",from:2,to:8,warp:true}},
 ]);
 assert.deepEqual(moves,[{id:"baby",from:2,to:8,warp:true}]);
});
test("does not animate new racers, finishes, or eliminations",()=>{
 const moves=planPixiMoves([racer("baby",2),racer("hare",5)],
  [racer("baby",30,{finished:true}),racer("hare",9,{eliminated:true}),racer("coach",4)]);
 assert.deepEqual(moves,[]);
});
test("rejects malformed snapshot containers",()=>{
 assert.throws(()=>planPixiMoves(null,[]),/arrays/);
 assert.throws(()=>planPixiMoves([],{}),/arrays/);
});
