export const RACERS={
 alchemist:{name:"Alchemist",power:"Roll 1–2? You may move 4 instead.",rating:6},
 baby:{name:"Huge Baby",power:"Nobody else can stop on her space (except Start) — they stop behind her.",rating:7},
 banana:{name:"Banana",power:"Anyone who passes Banana trips after their move.",rating:7},
 centaur:{name:"Centaur",power:"Racers he passes get knocked back 2 spaces.",rating:8},
 cheerleader:{name:"Cheerleader",power:"Before her move, she may rally: last-place racer(s) move 2, then she moves 1.",rating:5},
 coach:{name:"Coach",power:"Everyone on his space (including him) gets +1 to their main move.",rating:6},
 duelist:{name:"Duelist",power:"Sharing a space? He may duel: both roll, higher moves 2. He wins ties.",rating:7},
 flipflop:{name:"Flip Flop",power:"May skip the roll and swap spaces with another racer.",rating:8},
 gunk:{name:"Gunk",power:"Every other racer gets −1 to their main move.",rating:7},
 hare:{name:"Hare",power:"+2 to her main move — but she skips it if she starts alone in the lead.",rating:8},
 hypnotist:{name:"Hypnotist",power:"Before his move, he may warp a racer onto his space.",rating:7},
 legs:{name:"Legs",power:"May skip the roll and move 5.",rating:8},
 mouth:{name:"M.O.U.T.H.",power:"If he stops sharing a space with exactly one other racer… that racer is eaten. Eliminated!",rating:8},
 rocket:{name:"Rocket Scientist",power:"May move double the roll — then he trips.",rating:8},
 romantic:{name:"Romantic",power:"Whenever another racer stops as part of a pair, she moves 2.",rating:6},
 scoocher:{name:"Scoocher",power:"Moves 1 whenever another racer's power fires.",rating:7},
 suckerfish:{name:"Suckerfish",power:"When a racer on his space moves, he may move along with them.",rating:6},
};
export const PLAYER_NAMES=["Hunter","Bea","Milo","Pippa"];
export const GOLD=[3,4,4,5], SILVER=[1,2,2,3];
export const FINISH=30;
export const WILD_SPECIALS={4:{type:"star"},6:{type:"arrow",d:2},9:{type:"rock"},12:{type:"star"},14:{type:"arrow",d:-2},
 17:{type:"rock"},19:{type:"arrow",d:2},21:{type:"star"},23:{type:"rock"},25:{type:"arrow",d:-2},27:{type:"star"}};
const shuffle=(a,random=Math.random)=>{a=[...a];for(let i=a.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;};
export const nm=id=>RACERS[id].name;

export class Engine{
 constructor(hooks){
  this.h=hooks;
  // Optional injected RNG keeps bot decisions reproducible in hosted matches.
  // Existing single-player callers retain Math.random behavior unchanged.
  this.rng=typeof hooks.random==="function"?null:(hooks.rng&&typeof hooks.rng.next==="function"?hooks.rng:null);
  this.random=typeof hooks.random==="function"?hooks.random:(this.rng?this.rng.next.bind(this.rng):Math.random);
  this.scores=[0,0,0,0];
  this.teams=[[],[],[],[]];
  this.used=[[],[],[],[]];       // racer ids already raced, per player
  this.log=[];
  this.raceIndex=0;
  this.racers=[];                // current race: {id,owner,pos,tripped,finished,eliminated,place}
  this.finished=[];              // racer objects in finish order
  this.raceOver=false;
  this.chain=0;                  // trigger-chain guard, reset each turn
  this.scoochQueue=0;
  this.duelsThisTurn=0;
  // Durable execution cursor. Only "between-turns" and "race-ready" are
  // safe restart boundaries; "turn-running" deliberately fails closed.
  this.execution={phase:"idle",raceIndex:null,nextSeat:null,turnNumber:0,activeRacerId:null};
 }
 say(t){this.log.push(t);this.h.say(t);}
 async ev(type,data){await this.h.event(type,data||{});}
 byId(id){return this.racers.find(r=>r.id===id);}
 isHuman(playerIdx){return typeof this.h.isHumanPlayer==="function"?!!this.h.isHumanPlayer(playerIdx):playerIdx===0;}
 active(){return this.racers.filter(r=>!r.finished&&!r.eliminated);}
 trackType(){return this.raceIndex%2===0?"mild":"wild";}
 specials(){return this.trackType()==="wild"?WILD_SPECIALS:{};}

 /* ---------- draft ---------- */
 async draft(){
  const pool=shuffle(Object.keys(RACERS),this.random);   // 17 racers
  const rounds=[
    {reveal:pool.slice(0,8),  order:[0,1,2,3,3,2,1,0]},
    {reveal:pool.slice(8,16), order:[3,2,1,0,0,1,2,3]},
  ];
  this.leftover=pool[16];
  for(let round=0;round<2;round++){
   const {reveal,order}=rounds[round];
   let available=[...reveal];
   await this.ev("draftReveal",{round,reveal,available:[...available],teams:this.teams});
   this.say(`Draft ${round+1}: ${reveal.map(nm).join(", ")} are on the table!`);
   for(const p of order){
    let pick;
    if(this.isHuman(p)){
      pick=await this.h.askPick(p,[...available],{kind:"draft",round,teams:this.teams});
      if(!available.includes(pick))pick=available[0];
    }else{
      await this.h.wait(650);
      pick=[...available].sort((a,b)=>(RACERS[b].rating+this.random()*3)-(RACERS[a].rating+this.random()*3))[0];
    }
    available=available.filter(x=>x!==pick);
    this.teams[p].push(pick);
    this.say(`${PLAYER_NAMES[p]} drafts ${nm(pick)}!`);
    await this.ev("draftPick",{round,player:p,pick,available:[...available],teams:this.teams});
   }
  }
  this.say(`${nm(this.leftover)} sits this cup out. Teams are set!`);
  await this.ev("draftDone",{teams:this.teams,leftover:this.leftover});
 }

 /* ---------- secret pick + race setup ---------- */
 async pickRacers(){
  const picks=[null,null,null,null];
  for(let p=0;p<4;p++){
   const left=this.teams[p].filter(id=>!this.used[p].includes(id));
   if(this.isHuman(p)){
    picks[p]=await this.h.askPick(p,left,{kind:"racePick",raceIndex:this.raceIndex,scores:this.scores});
    if(!left.includes(picks[p]))picks[p]=left[0];
   }else{
    // bots: slight preference for strong racers in later (higher-value) races
    picks[p]=[...left].sort((a,b)=>(RACERS[b].rating*(0.6+this.raceIndex*0.25)+this.random()*4)
                                  -(RACERS[a].rating*(0.6+this.raceIndex*0.25)+this.random()*4))[0];
   }
  }
  for(let p=0;p<4;p++)this.used[p].push(picks[p]);
  this.racers=picks.map((id,owner)=>({id,owner,pos:0,tripped:false,finished:false,eliminated:false,place:0}));
  this.finished=[];this.raceOver=false;
  await this.ev("reveal",{raceIndex:this.raceIndex,picks,racers:this.racers});
  this.say(`Race ${this.raceIndex+1} on the ${this.trackType()==="mild"?"Mild Mile":"Wild Wilds"}: `+
           picks.map((id,p)=>`${PLAYER_NAMES[p]} sends ${nm(id)}`).join(" • "));
 }

 async runRace(){
  const startPlayer=this.raceIndex%4;
  const canResume = this.execution.raceIndex===this.raceIndex &&
    ["race-ready","between-turns"].includes(this.execution.phase) &&
    Number.isInteger(this.execution.nextSeat);
  let turn=canResume?this.execution.nextSeat:startPlayer;
  let guard=canResume?this.execution.turnNumber:0;
  if(!canResume){
   this.execution={phase:"race-ready",raceIndex:this.raceIndex,nextSeat:startPlayer,turnNumber:0,activeRacerId:null};
   await this.ev("raceReady",{raceIndex:this.raceIndex,nextSeat:startPlayer});
  }
  while(!this.raceOver){
   if(++guard>400){this.say("The officials call the race — too many laps!");break;}
   const seat=turn%4;
   const r=this.racers[seat]; turn++;
   if(r.finished||r.eliminated) {
    this.execution={...this.execution,phase:"between-turns",nextSeat:turn%4,turnNumber:guard,activeRacerId:null};
    await this.ev("turnComplete",{raceIndex:this.raceIndex,completedSeat:seat,nextSeat:turn%4,turnNumber:guard,skipped:true});
    continue;
   }
   if(this.active().length<=1)break;
   this.execution={...this.execution,phase:"turn-running",nextSeat:seat,activeRacerId:r.id};
   await this.takeTurn(r);
   this.execution={...this.execution,phase:"between-turns",nextSeat:turn%4,turnNumber:guard,activeRacerId:null};
   await this.ev("turnComplete",{raceIndex:this.raceIndex,completedSeat:seat,nextSeat:turn%4,turnNumber:guard});
  }
  this.execution={...this.execution,phase:"race-finishing",activeRacerId:null};
  // edge case: eliminations left one racer standing
  if(this.finished.length===1&&this.active().length===1){
    const last=this.active()[0]; last.finished=true; last.place=2; this.finished.push(last);
    this.say(`${nm(last.id)} is the last one standing and takes second!`);
  }else if(this.finished.length===0&&this.active().length===1){
    const last=this.active()[0]; last.finished=true; last.place=1; this.finished.push(last);
    this.say(`${nm(last.id)} wins by survival!`);
  }
  const awards=[];
  if(this.finished[0]){const r=this.finished[0];this.scores[r.owner]+=GOLD[this.raceIndex];
    awards.push({player:r.owner,racer:r.id,place:1,points:GOLD[this.raceIndex]});}
  if(this.finished[1]){const r=this.finished[1];this.scores[r.owner]+=SILVER[this.raceIndex];
    awards.push({player:r.owner,racer:r.id,place:2,points:SILVER[this.raceIndex]});}
  this.execution={...this.execution,phase:"race-complete",activeRacerId:null};
  await this.ev("raceEnd",{raceIndex:this.raceIndex,awards,scores:[...this.scores],finished:this.finished});
  return awards;
 }

 /* ---------- helpers ---------- */
 async ask(r,title,body,botDecision){
  if(this.isHuman(r.owner))return await this.h.askYesNo(r.owner,title,body);
  await this.h.wait(350);
  return botDecision();
 }
 async askTarget(r,title,candidates,botPick){
  if(!candidates.length)return null;
  if(this.isHuman(r.owner)){
    const t=await this.h.askTarget(r.owner,title,candidates.map(c=>c.id));
    return candidates.find(c=>c.id===t)||null;
  }
  await this.h.wait(350);
  return botPick();
 }
 async powerFired(source){
  const sc=this.byId("scoocher");
  if(!sc||sc===source||sc.finished||sc.eliminated||this.raceOver)return;
  this.scoochQueue++;
  if(this.scoochQueue>24)return;
  this.say(`Scoocher scooches 1! (${nm(source.id)}'s power fired)`);
  await this.ev("power",{racer:sc.id,text:"scooch!",fx:"stars"});
  await this.moveRacer(sc,1,{cause:"scoocher"});
 }
 guardChain(){
  if(++this.chain>80){if(this.chain===81)this.say("⚠️ Power chain capped by the officials!");return false;}
  return true;
 }

 /* ---------- movement core ----------
    opts: {cause, warp} — warp ignores passing and Suckerfish.          */
 async moveRacer(r,delta,opts={}){
  if(this.raceOver||r.finished||r.eliminated||delta===0)return;
  const from=r.pos;
  let dest=Math.max(0,Math.min(FINISH,from+delta));
  const crossing=from+delta>=FINISH;
  // Huge Baby blocks stopping on her space (except Start / Finish)
  const baby=this.byId("baby");
  if(baby&&baby!==r&&!baby.finished&&!baby.eliminated&&dest===baby.pos&&dest>0&&dest<FINISH){
    dest=Math.max(0,baby.pos-1);
    this.say(`Huge Baby blocks ${nm(r.id)} — stop behind her!`);
    await this.ev("power",{racer:"baby",text:"NOPE! 👶",fx:"hearts"});
    await this.powerFired(baby);
    if(this.raceOver)return;
  }
  if(dest===from&&!crossing){
    await this.ev("bump",{racer:r.id});
    return;
  }
  const sucker=this.byId("suckerfish");
  const suckerCanFollow=!opts.warp&&sucker&&sucker!==r&&!sucker.finished&&!sucker.eliminated&&sucker.pos===from;
  r.pos=dest;
  await this.ev("move",{racer:r.id,from,to:dest,warp:!!opts.warp,cause:opts.cause||"move"});
  if(crossing||dest>=FINISH){await this.finishRacer(r);if(this.raceOver)return;}
  // Suckerfish follows along
  if(suckerCanFollow&&!this.raceOver){
    const yes=await this.ask(sucker,"Suckerfish 🐠",
      `${nm(r.id)} moved from Suckerfish's space to ${dest>=FINISH?"the finish":dest}. Follow along?`,
      ()=>dest>sucker.pos);
    if(yes){
      this.say(`Suckerfish sticks to ${nm(r.id)} and follows!`);
      await this.ev("power",{racer:"suckerfish",text:"stick! 🐠",fx:"bubbles"});
      const sFrom=sucker.pos; sucker.pos=dest;
      await this.ev("move",{racer:"suckerfish",from:sFrom,to:dest,warp:true,cause:"suckerfish"});
      await this.powerFired(sucker);
      if(dest>=FINISH){await this.finishRacer(sucker);if(this.raceOver)return;}
      else await this.resolveStop(sucker,{cause:"suckerfish"});
      if(this.raceOver)return;
    }
  }
  // passing triggers (forward movement only, warps never pass)
  if(!opts.warp&&dest>from&&!r.finished){
    const passed=this.active().filter(o=>o!==r&&from<o.pos&&dest>o.pos);
    // current player's power first: Centaur knockback
    if(r.id==="centaur"&&passed.length&&this.guardChain()){
      this.say(`Centaur hoofwhacks ${passed.map(o=>nm(o.id)).join(", ")} back 2!`);
      await this.ev("power",{racer:"centaur",text:"HOOFWHACK! 🐴",fx:"stars"});
      for(const o of passed){await this.moveRacer(o,-2,{cause:"centaur"});if(this.raceOver)return;}
      await this.powerFired(r);
    }
    // then others: Banana trips the passer
    const banana=this.byId("banana");
    if(banana&&banana!==r&&!banana.finished&&!banana.eliminated&&from<banana.pos&&dest>banana.pos&&this.guardChain()){
      r.tripped=true;
      this.say(`${nm(r.id)} passed Banana and TRIPPED! 🍌`);
      await this.ev("trip",{racer:r.id,text:"SLIP! 🍌"});
      await this.powerFired(banana);
      if(this.raceOver)return;
    }
  }
  if(!r.finished&&!r.eliminated)await this.resolveStop(r,opts);
 }

 async finishRacer(r){
  if(r.finished)return;
  r.finished=true; r.place=this.finished.length+1; this.finished.push(r);
  this.say(`${nm(r.id)} (${PLAYER_NAMES[r.owner]}) crosses ${r.place===1?"FIRST! 🏆":"SECOND! 🥈"}`);
  await this.ev("finish",{racer:r.id,place:r.place});
  if(this.finished.length>=2)this.raceOver=true;
 }

 /* on-stop resolution: track space -> share triggers */
 async resolveStop(r,opts={}){
  if(this.raceOver||r.finished||r.eliminated||!this.guardChain())return;
  // track space first
  const sp=this.specials()[r.pos];
  if(sp&&opts.cause!=="arrow"){
    if(sp.type==="star"){
      this.scores[r.owner]+=1;
      this.say(`${nm(r.id)} lands on a star — +1 point for ${PLAYER_NAMES[r.owner]}! ⭐`);
      await this.ev("star",{racer:r.id,scores:[...this.scores]});
    }else if(sp.type==="rock"){
      if(!r.tripped){r.tripped=true;
        this.say(`${nm(r.id)} trips on a rock! 🪨`);
        await this.ev("trip",{racer:r.id,text:"TRIP! 🪨"});}
    }else if(sp.type==="arrow"){
      this.say(`${nm(r.id)} hits an arrow — ${sp.d>0?"forward":"back"} ${Math.abs(sp.d)}!`);
      await this.ev("power",{racer:r.id,text:sp.d>0?"➡️ +2":"⬅️ −2",fx:"speed"});
      await this.moveRacer(r,sp.d,{cause:"arrow"});
      return; // the arrow move resolves its own stop
    }
  }
  if(this.raceOver||r.finished||r.eliminated)return;
  const sharing=this.active().filter(o=>o!==r&&o.pos===r.pos);
  // M.O.U.T.H. eats a lone companion
  if(r.id==="mouth"&&sharing.length===1){
    const victim=sharing[0];
    victim.eliminated=true;
    this.say(`M.O.U.T.H. stops with ${nm(victim.id)}… CHOMP! ${nm(victim.id)} is eliminated! 👄`);
    await this.ev("eliminate",{racer:victim.id,by:"mouth"});
    await this.powerFired(r);
    if(this.raceOver)return;
  }
  // Romantic moves when another racer stops as part of a pair
  const romantic=this.byId("romantic");
  if(romantic&&romantic!==r&&!romantic.finished&&!romantic.eliminated&&sharing.length===1&&r.pos>0){
    this.say(`${nm(r.id)} stopped as part of a pair — Romantic swoons forward 2! 💘`);
    await this.ev("power",{racer:"romantic",text:"swoon! 💘",fx:"hearts"});
    await this.moveRacer(romantic,2,{cause:"romantic"});
    await this.powerFired(romantic);
    if(this.raceOver)return;
  }
  // Duelist may duel a racer sharing his space
  const duelist=this.byId("duelist");
  if(duelist&&!duelist.finished&&!duelist.eliminated&&this.duelsThisTurn<3){
    const foes=this.active().filter(o=>o!==duelist&&o.pos===duelist.pos);
    const involved=r===duelist||foes.includes(r);
    if(foes.length&&involved){
      const yes=await this.ask(duelist,"Duelist ⚔️",
        `Duelist shares a space with ${foes.map(o=>nm(o.id)).join(", ")}. Duel? Both roll — higher moves 2, Duelist wins ties.`,
        ()=>true);
      if(yes&&!this.raceOver){
        this.duelsThisTurn++;
        const foe=await this.askTarget(duelist,"Duel whom?",foes,
          ()=>[...foes].sort((a,b)=>b.pos-a.pos)[0]);
        if(foe){
          const dRoll=await this.h.roll(duelist.owner,"duelist");
          const fRoll=await this.h.roll(foe.owner,foe.id);
          const winner=dRoll>=fRoll?duelist:foe;
          this.say(`⚔️ Duel! Duelist rolls ${dRoll}, ${nm(foe.id)} rolls ${fRoll} — ${nm(winner.id)} moves 2!`);
          await this.ev("power",{racer:"duelist",text:`⚔️ ${dRoll} vs ${fRoll}`,fx:"stars"});
          await this.moveRacer(winner,2,{cause:"duel"});
          await this.powerFired(duelist);
        }
      }
    }
  }
 }

 /* ---------- a turn ---------- */
 async takeTurn(r){
  this.chain=0; this.scoochQueue=0; this.duelsThisTurn=0;
  await this.ev("turn",{racer:r.id,owner:r.owner});
  // before-main-move powers (fire even if tripped)
  if(r.id==="cheerleader"&&!this.raceOver){
    const act=this.active(); const minPos=Math.min(...act.map(o=>o.pos));
    const last=act.filter(o=>o.pos===minPos);
    const yes=await this.ask(r,"Cheerleader 📣",
      `Rally? Last-place racer(s) (${last.map(o=>nm(o.id)).join(", ")}) move 2, then Cheerleader moves 1.`,
      ()=>last.includes(r)||this.random()<0.3);
    if(yes){
      this.say(`Cheerleader rallies the back of the pack! 📣`);
      await this.ev("power",{racer:"cheerleader",text:"GO GO GO! 📣",fx:"hearts"});
      for(const o of last){if(o!==r)await this.moveRacer(o,2,{cause:"cheerleader"});if(this.raceOver)return;}
      if(last.includes(r))await this.moveRacer(r,2,{cause:"cheerleader"});
      if(this.raceOver||r.finished||r.eliminated)return;
      await this.moveRacer(r,1,{cause:"cheerleader"});
      await this.powerFired(r);
      if(this.raceOver||r.finished||r.eliminated)return;
    }
  }
  if(r.id==="hypnotist"&&!this.raceOver){
    const targets=this.active().filter(o=>o!==r&&o.pos!==r.pos);
    if(targets.length){
      const leader=[...targets].sort((a,b)=>b.pos-a.pos)[0];
      const want=await this.ask(r,"Hypnotist 🌀",
        "Warp a racer onto Hypnotist's space before moving?",
        ()=>leader.pos>r.pos+2);
      if(want){
        const t=await this.askTarget(r,"Hypnotize whom?",targets,()=>leader);
        if(t){
          this.say(`Hypnotist warps ${nm(t.id)} back to his space! 🌀`);
          await this.ev("power",{racer:"hypnotist",text:"look into my eyes… 🌀",fx:"swirl"});
          const from=t.pos; t.pos=r.pos;
          await this.ev("move",{racer:t.id,from,to:t.pos,warp:true,cause:"hypnotist"});
          await this.powerFired(r);
          await this.resolveStop(t,{cause:"hypnotist"});
          if(this.raceOver||r.finished||r.eliminated)return;
        }
      }
    }
  }
  // trip: skip main move
  if(r.tripped){
    r.tripped=false;
    this.say(`${nm(r.id)} is tripped and skips the main move. 💫`);
    await this.ev("untrip",{racer:r.id});
    return;
  }
  // skip-roll powers
  if(r.id==="flipflop"){
    const targets=this.active().filter(o=>o!==r);
    const best=[...targets].sort((a,b)=>b.pos-a.pos)[0];
    const want=await this.ask(r,"Flip Flop 🩴",
      "Skip the roll and swap spaces with another racer?",
      ()=>best&&best.pos>=r.pos+4);
    if(want){
      const t=await this.askTarget(r,"Swap with whom?",targets,()=>best);
      if(t){
        this.say(`Flip Flop swaps spaces with ${nm(t.id)}! 🩴`);
        await this.ev("power",{racer:"flipflop",text:"SWAP! 🩴",fx:"swirl"});
        const a=r.pos,b=t.pos; r.pos=b; t.pos=a;
        await this.ev("move",{racer:r.id,from:a,to:b,warp:true,cause:"flipflop"});
        await this.ev("move",{racer:t.id,from:b,to:a,warp:true,cause:"flipflop"});
        await this.powerFired(r);
        if(b>=FINISH)await this.finishRacer(r);
        await this.resolveStop(t,{cause:"flipflop"});
        if(!this.raceOver)await this.resolveStop(r,{cause:"flipflop"});
        return;
      }
    }
  }
  if(r.id==="legs"){
    const want=await this.ask(r,"Legs 🦵","Skip the roll and move exactly 5?",()=>true);
    if(want){
      this.say(`Legs strides out — move 5, no roll! 🦵`);
      await this.ev("power",{racer:"legs",text:"STRIDE! 🦵",fx:"speed"});
      await this.moveRacer(r,5,{cause:"legs"});
      await this.powerFired(r);
      return;
    }
  }
  // Hare skips when alone in the lead
  if(r.id==="hare"){
    const others=this.active().filter(o=>o!==r);
    if(others.length&&others.every(o=>o.pos<r.pos)){
      this.say(`Hare is alone in the lead… and naps. Main move skipped! 🐰💤`);
      await this.ev("power",{racer:"hare",text:"nap time 💤",fx:"bubbles"});
      return;
    }
  }
  // roll
  const roll=await this.h.roll(r.owner,r.id);
  let move=roll, notes=[];
  if(r.id==="alchemist"&&roll<=2){
    const yes=await this.ask(r,"Alchemist ⚗️",`Rolled ${roll}. Move 4 instead?`,()=>true);
    if(yes){move=4;notes.push("Alchemist transmutes it to 4! ⚗️");
      await this.ev("power",{racer:"alchemist",text:"transmuted! ⚗️",fx:"bubbles"});
      await this.powerFired(r); if(this.raceOver)return;}
  }
  let rocketTrip=false;
  if(r.id==="rocket"){
    const yes=await this.ask(r,"Rocket Scientist 🚀",
      `Rolled ${roll}. Move double (${roll*2}) and then trip?`,
      ()=>roll>=3||r.pos<10);
    if(yes){move=roll*2;rocketTrip=true;notes.push("Rocket Scientist doubles it! 🚀");
      await this.ev("power",{racer:"rocket",text:"KABLOOEY! 🚀",fx:"fire"});
      await this.powerFired(r); if(this.raceOver)return;}
  }
  if(r.id==="hare"){move+=2;notes.push("Hare +2! 🐰");}
  const coach=this.byId("coach");
  if(coach&&!coach.finished&&!coach.eliminated&&coach.pos===r.pos){move+=1;notes.push("Coach +1! 📋");}
  const gunk=this.byId("gunk");
  if(gunk&&gunk!==r&&!gunk.finished&&!gunk.eliminated){move-=1;notes.push("Gunk −1… 🟢");}
  move=Math.max(0,move);
  this.say(`${nm(r.id)} (${PLAYER_NAMES[r.owner]}) rolls ${roll}${notes.length?" — "+notes.join(" "):""} Move ${move}.`);
  if(move>0)await this.moveRacer(r,move,{cause:"main"});
  else await this.ev("bump",{racer:r.id});
  if(rocketTrip&&!r.finished&&!r.eliminated&&!this.raceOver){
    r.tripped=true;
    this.say(`Rocket Scientist trips after the blast! 💫`);
    await this.ev("trip",{racer:r.id,text:"crash! 💫"});
  }
 }

 standings(){
  return [0,1,2,3].map(p=>({player:p,name:PLAYER_NAMES[p],score:this.scores[p]}))
                   .sort((a,b)=>b.score-a.score);
 }
}
