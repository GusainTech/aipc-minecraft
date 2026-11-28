const WINDOW = 60000, PENDING = 2000, LOOT_WAIT = 1500, OWN = 30000, OWN_DROP = 2500;
const AIR = new Set(["air", "cave_air", "void_air"]);
const FLUID = new Set(["water", "lava"]);
const CROPS = new Set(["wheat", "carrots", "potatoes", "beetroots", "nether_wart", "cocoa",
  "sweet_berry_bush", "melon_stem", "pumpkin_stem", "torchflower_crop", "pitcher_crop"]);
const xyz = p => ({ x:p.x, y:p.y, z:p.z });
const center = p => ({ x:p.x+.5, y:p.y+.5, z:p.z+.5 });
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const cell = p => `${p.x},${p.y},${p.z}`;

export class InferredActivities {
  constructor(now=Date.now) { this.now=now; this.clear(); }
  clear() { this.resetSight(); this.signals=[]; this.ownCells=new Map(); this.ownDropAt=null; }
  resetSight() { this.pending=[]; this.swings=new Map(); this.blockLoot=[]; this.deaths=[]; }
  swing(entity) {
    this.swings.set(entity.id,this.now());
    while(this.swings.size>256)this.swings.delete(this.swings.keys().next().value);
  }

  own(position) {
    if(!position||![position.x,position.y,position.z].every(Number.isFinite))return;
    this.ownCells.set(cell(xyz(position)),this.now());
    while(this.ownCells.size>256)this.ownCells.delete(this.ownCells.keys().next().value);
  }

  ownDrop() { this.ownDropAt=this.now(); }
  ownChange(p,at) {

    return [p,{x:p.x,y:p.y-1,z:p.z}].some(q=>{const since=this.ownCells.get(cell(q));return since!==undefined&&at-since<=OWN;});
  }
  death(entity) {
    if(entity.position)this.deaths.push({at:this.now(),position:xyz(entity.position)});
    if(this.deaths.length>128)this.deaths.shift();
  }
  candidates(bot,p,radius) {
    return Object.values(bot.entities||{}).filter(e=>e.id!==bot.entity?.id&&e.type==="player"&&e.isValid!==false&&e.position&&
      Object.values(xyz(e.position)).every(Number.isFinite)&&distance(e.position,p)<=radius)
      .map(e=>({name:e.username||Object.entries(bot.players||{}).find(([,player])=>player.entity?.id===e.id)?.[0],
        id:e.id, held:(e.equipment||[]).slice(0,2).filter(Boolean).map(item=>item.name).filter(name=>typeof name==="string"), swing:this.swings.get(e.id)}))
      .filter(e=>e.name).sort((a,b)=>a.name.localeCompare(b.name));
  }
  enqueue(signal) {
    if(!signal.candidates.length)return;
    this.pending.push({at:this.now(),...signal});
    if(this.pending.length>256)this.pending.shift();
  }
  block(bot,previous,block,before) {
    if(!previous||!block||previous.stateId===block.stateId)return;
    const old=previous.name,name=block.name,p=xyz(block.position),at=this.now();
    if(!old||!name)return;
    const previousAge=Number(previous.getProperties?.().age),age=Number(block.getProperties?.().age);
    const cropReset=CROPS.has(name)&&old===name&&Number.isFinite(previousAge)&&Number.isFinite(age)&&age<previousAge;
    if((!AIR.has(old)&&AIR.has(name))||cropReset) {
      this.blockLoot.push({at,position:center(p)});if(this.blockLoot.length>256)this.blockLoot.shift();
    }
    let action,clue,target=name,held=[];
    if(name==="farmland"&&old!==name){action="farming";clue="farmland_created";held=["_hoe"];} else
    if(CROPS.has(name)&&AIR.has(old)){action="farming";clue="crop_planted";held=["seeds",name];} else
    if(CROPS.has(old)&&AIR.has(name)){action="farming";clue="crop_removed";target=old;} else
    if(cropReset){action="farming";clue="crop_age_reset";held=[name];} else
    if(old!==name&&!AIR.has(name)&&!FLUID.has(name)&&!FLUID.has(old)&&!CROPS.has(name)){
      action="building";clue="block_appeared_or_replaced";held=[name];
    }
    if(!action)return; // Same-type growth, moisture and redstone state changes are not actions.
    if(this.ownChange(p,at))return;
    const beforeVisible=(before?.visible_blocks||[]).some(group=>group.nearby?.some(hit=>cell(hit.position)===cell(p)));
    this.enqueue({action,clue,position:p,target:{kind:"block",type:target},held,
      beforeVisible:AIR.has(name)&&beforeVisible,candidates:this.candidates(bot,center(p),6)});
  }
  item(bot,packet) {
    if(packet.type!==bot.registry?.entitiesByName?.item?.id)return;
    const p={x:packet.x,y:packet.y,z:packet.z};
    const self=bot.entity?.position;
    if(this.ownDropAt!==null&&this.now()-this.ownDropAt<=OWN_DROP&&self&&distance(self,p)<=4)return;
    this.enqueue({action:"dropping",clue:"item_appeared",entityId:packet.entityId,position:p,
      candidates:this.candidates(bot,p,3)});
  }
  collect(bot,details) {
    const now=this.now();
    this.signals=this.signals.filter(signal=>now-signal.at<WINDOW);
    this.blockLoot=this.blockLoot.filter(signal=>now-signal.at<PENDING+LOOT_WAIT);
    this.deaths=this.deaths.filter(signal=>now-signal.at<PENDING+LOOT_WAIT);
    for(const [id,at] of this.swings)if(now-at>PENDING)this.swings.delete(id);
    const visibleCells=new Set((details.visible_blocks||[]).flatMap(group=>group.nearby||[]).map(hit=>cell(hit.position)));
    const visibleEntities=new Set((details.visible_entities||[]).map(entity=>entity.entity_id));
    const waiting=[];
    for(const signal of this.pending){
      if(now-signal.at>(signal.verified?PENDING+LOOT_WAIT:PENDING))continue;
      let target=signal.verified?.target||signal.target,held=signal.held||[],actor_candidates=signal.verified?.actor_candidates;
      if(signal.action==="dropping"){
        if(this.blockLoot.some(source=>Math.abs(signal.at-source.at)<=LOOT_WAIT&&distance(signal.position,source.position)<=1.75)||
          this.deaths.some(source=>Math.abs(signal.at-source.at)<=LOOT_WAIT&&distance(signal.position,source.position)<=2))continue;
        if(!signal.verified){
          const item=bot.entities?.[signal.entityId],stack=item?.getDroppedItem?.();
          if(!stack||!visibleEntities.has(signal.entityId)){waiting.push(signal);continue;}
          target={kind:"item",type:stack.name};held=[stack.name];
        }
      }else if(!signal.beforeVisible&&!visibleCells.has(cell(signal.position))){waiting.push(signal);continue;}
      actor_candidates ||= signal.candidates.map(candidate=>({name:candidate.name,clues:["nearby_received_position",
        ...(visibleEntities.has(candidate.id)?["visible_when_checked",
          ...(candidate.swing!==undefined&&signal.at-candidate.swing<=1000?["recent_arm_swing_received"]:[]),
          ...(candidate.held.some(name=>held.some(match=>name.includes(match)))?["matching_held_item"]:[])]:[])]}));
      if(signal.action==="dropping"){


        signal.verified={target,actor_candidates};
        if(now-signal.at<LOOT_WAIT){waiting.push(signal);continue;}
      }
      this.signals.push({at:signal.at,action:signal.action,target,clue:signal.clue,actor_candidates});
      if(this.signals.length>256)this.signals.shift();
    }
    this.pending=waiting;
    const groups=new Map();
    for(const signal of this.signals){
      const key=JSON.stringify([signal.action,signal.actor_candidates.map(c=>c.name)]);
      let group=groups.get(key);
      if(!group){group={action:signal.action,inferred:true,signal_count_last_60:0,
        actor_candidates:signal.actor_candidates.map(c=>({name:c.name,clues:[]})),clues:[],targets:[]};groups.set(key,group);}
      group.signal_count_last_60++;
      if(!group.clues.includes(signal.clue))group.clues.push(signal.clue);
      if(!group.targets.some(target=>target.kind===signal.target.kind&&target.type===signal.target.type))group.targets.push(signal.target);
      signal.actor_candidates.forEach((candidate,i)=>{for(const clue of candidate.clues)
        if(!group.actor_candidates[i].clues.includes(clue))group.actor_candidates[i].clues.push(clue);});
    }
    return [...groups.values()];
  }
}
