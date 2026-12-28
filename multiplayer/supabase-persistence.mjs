import { createHash } from "node:crypto";
const RPC = Object.freeze({ room:"persist_room_state", createMatch:"create_match_record", prompt:"set_match_pending_prompt", checkpoint:"commit_match_checkpoint" });
function required(value,name){if(typeof value!=="string"||!value.trim())throw new TypeError(name+" must be a non-empty string.");return value.trim();}
function canonicalAction(action){if(!action||typeof action!=="object"||Array.isArray(action))throw new TypeError("action must be an object.");return {version:action.version,actionId:required(action.actionId,"action.actionId"),type:required(action.type,"action.type"),playerId:required(action.playerId,"action.playerId"),turnId:required(action.turnId,"action.turnId"),value:action.value};}
export function hashPlayerAction(action){return createHash("sha256").update(JSON.stringify(canonicalAction(action))).digest("hex");}
export function createSupabasePersistence({projectUrl,serviceRoleKey,fetchImpl=globalThis.fetch}){
 const base=required(projectUrl,"projectUrl").replace(/\\/+$/,""),key=required(serviceRoleKey,"serviceRoleKey");
 if(!/^https:\\/\\//i.test(base))throw new TypeError("projectUrl must use HTTPS.");
 if(typeof fetchImpl!=="function")throw new TypeError("fetchImpl must be a function.");
 async function rpc(name,args){
  const response=await fetchImpl(base+"/rest/v1/rpc/"+name,{method:"POST",headers:{apikey:key,authorization:"Bearer "+key,"content-type":"application/json",accept:"application/json"},body:JSON.stringify(args),redirect:"error",cache:"no-store"});
  const raw=await response.text();let data=null;if(raw){try{data=JSON.parse(raw);}catch{data=raw;}}
  if(!response.ok){const error=new Error(data&&typeof data==="object"&&typeof data.message==="string"?data.message:"Supabase RPC "+name+" failed with HTTP "+response.status+".");error.name="SupabasePersistenceError";error.status=response.status;error.code=data&&typeof data==="object"?data.code??null:null;throw error;}
  return data;
 }
 return Object.freeze({
  persistRoomState(room){
   if(!room||typeof room!=="object")throw new TypeError("room is required.");
   const members=Array.isArray(room.players)?room.players.map(p=>({user_id:p.playerId,display_name:p.displayName,seat:p.seat,ready:!!p.ready,connected:!!p.connected,disconnected_at:p.disconnectedAt??null,reconnect_expires_at:p.reconnectExpiresAt==null?null:new Date(p.reconnectExpiresAt).toISOString(),joined_at:p.joinedAt==null?null:new Date(p.joinedAt).toISOString()})):[];
   return rpc(RPC.room,{p_room_id:room.roomId,p_room_code:room.code,p_host_user_id:room.hostPlayerId,p_status:room.status,p_room_state:room,p_state_version:Number.isSafeInteger(room.stateVersion)&&room.stateVersion>0?room.stateVersion:1,p_members:members});
  },
  createMatchRecord(roomId,engineStateVersion=1){return rpc(RPC.createMatch,{p_room_id:required(roomId,"roomId"),p_engine_state_version:engineStateVersion});},
  setMatchPendingPrompt(matchId,prompt){return rpc(RPC.prompt,{p_match_id:required(matchId,"matchId"),p_pending_prompt:prompt??null});},
  commitMatchCheckpoint({matchId,expectedSequence,event,engineSnapshot,pendingPrompt=null,action=null,actionOutcome=null}){
   if(!event||typeof event!=="object"||typeof event.type!=="string")throw new TypeError("event with a type is required.");
   const receipt=action?canonicalAction(action):null;
   return rpc(RPC.checkpoint,{p_match_id:required(matchId,"matchId"),p_expected_sequence:expectedSequence,p_event_type:event.type,p_event_data:event.data??{},p_engine_snapshot:engineSnapshot,p_pending_prompt:pendingPrompt,p_action_id:receipt?.actionId??null,p_action_user_id:receipt?.playerId??null,p_request_hash:receipt?hashPlayerAction(receipt):null,p_action_outcome:receipt?(actionOutcome??{accepted:true}):null});
  }
 });
}
