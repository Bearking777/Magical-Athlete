import test from "node:test";
import assert from "node:assert/strict";
import { formatPromptBody, formatPromptChoice, formatPromptHeading } from "./lobby-view.mjs";

test("formats draft and race pick prompts with round context",()=>{
 assert.equal(formatPromptHeading({type:"draft.pick",metadata:{round:1}}),"Draft round 2: choose a racer");
 assert.equal(formatPromptHeading({type:"race.pick",metadata:{raceIndex:2}}),"Choose a racer for race 3");
});
test("uses engine power title and body for ability prompts",()=>{
 const prompt={type:"power.confirm",metadata:{title:"Duelist",body:"Duel the racers sharing this space?"}};
 assert.equal(formatPromptHeading(prompt),"Duelist");
 assert.equal(formatPromptBody(prompt),"Duel the racers sharing this space?");
});
test("labels racer IDs and boolean actions in plain language",()=>{
 assert.equal(formatPromptChoice({type:"draft.pick"},"baby"),"Huge Baby");
 assert.equal(formatPromptChoice({type:"power.confirm"},true),"YES");
 assert.equal(formatPromptChoice({type:"power.confirm"},false),"NO");
 assert.equal(formatPromptChoice({type:"roll.request"},true),"ROLL");
});
