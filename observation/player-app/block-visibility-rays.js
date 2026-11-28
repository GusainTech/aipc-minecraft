import { cameraBasis, DEFAULT_CAMERA, NEARBY_BLOCK_DISTANCE, summarizeVisibleBlocks } from "./block-visibility.js";

const EPSILON = 1e-7;
const DISTANT_SAMPLE_WIDTH = 192;
const NEARBY_SAMPLE_WIDTH = 512;



export class VisibilityCache {
  constructor() {
    this.rayModels = [];
    this.rayCells = new Map();
    this.lastFrame = null;
    this.dirty = true;
  }

  block({ x, y, z }) {
    for (const [dx, dy, dz] of [[0, 0, 0], [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]])
      this.rayCells.delete(`${x + dx},${y + dy},${z + dz}`);


    if (!this.lastFrame || inCamera(this.lastFrame.view, x + .5, y + .5, z + .5, 3)) this.dirty = true;
  }

  column(key) {
    const [cx, cz] = key.split(",").map(Number);
    for (const [id, cell] of this.rayCells)
      if (Math.abs(Math.floor(cell.x / 16) - cx) + Math.abs(Math.floor(cell.z / 16) - cz) <= 1) this.rayCells.delete(id);
    this.dirty = true;
  }

  clear() {
    this.rayCells.clear();
    this.lastFrame = null;
    this.dirty = true;
  }
}

function inCamera(view, px, py, pz, radius) {
  const camera = { ...DEFAULT_CAMERA, ...view.camera }, basis = cameraBasis(view.yaw, view.pitch);
  if (Math.abs(Math.floor(px / 16) - Math.floor(view.origin.x / 16)) > camera.render_distance_chunks + 1 ||
      Math.abs(Math.floor(pz / 16) - Math.floor(view.origin.z / 16)) > camera.render_distance_chunks + 1) return false;
  const dx = px - view.origin.x, dy = py - view.origin.y, dz = pz - view.origin.z;
  const x = dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2];
  const y = dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2];
  const z = dx * basis.forward[0] + dy * basis.forward[1] + dz * basis.forward[2];
  const tanY = Math.tan(camera.vertical_fov_degrees * Math.PI / 360), tanX = tanY * camera.width / camera.height;
  return z + radius > .01 && z - radius < (camera.far_clip_blocks || camera.render_distance_chunks * 64) &&
    Math.abs(x) <= z * tanX + radius * Math.hypot(1, tanX) &&
    Math.abs(y) <= z * tanY + radius * Math.hypot(1, tanY);
}

function rayModel(model) {
  const faces = model.quads.map(quad => {
    const p = quad.points[0], a = quad.points[1].map((v,i) => v - p[i]), b = quad.points[3].map((v,i) => v - p[i]);
    const normal = [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
    const aa = a[0]**2+a[1]**2+a[2]**2, bb = b[0]**2+b[1]**2+b[2]**2, ab = a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
    return { p, a, b, normal, aa, bb, ab, inverse: 1/(aa*bb-ab*ab), quad,
      translucent: model.translucent || Boolean(quad.texture?.translucent) };
  });
  const planes = new Set();
  for (const { quad } of faces) {
    if (!quad.points.every(p => p.every(v => v === 0 || v === 1))) continue;
    for (let axis=0;axis<3;axis++) if (quad.points.every(p => p[axis] === quad.points[0][axis]) &&
      new Set(quad.points.map(p => p.join(','))).size === 4) planes.add(`${axis}:${quad.points[0][axis]}`);
  }
  return { ...model, faces, solidCube: model.opaqueCube && faces.length === 6 && planes.size === 6 };
}

function modelAt(frame, state) {
  return frame.cache.rayModels[state] ||= rayModel(frame.models.state(state));
}

function cellFaces(frame, model, x, y, z) {
  const key = `${x},${y},${z}`;
  let cell = frame.cache.rayCells.get(key);
  if (!cell || cell.stateId !== model.stateId) {
    const faces = model.faces.filter(({ quad }) => {
      if (!quad.cull) return true;
      const state = frame.world.stateAt(x+quad.cull[0],y+quad.cull[1],z+quad.cull[2]);
      if (state === null) return true;
      const neighbor = modelAt(frame,state);
      return !neighbor.opaqueCube && !((model.translucent || model.fluid) && neighbor.name === model.name);
    });
    cell = { x,z,stateId:model.stateId,faces }; frame.cache.rayCells.set(key,cell);
  }
  return cell.faces;
}

function record(frame, x,y,z,model,t,index,norm2,region,opaque) {
  if (frame.occlusionOnly) return;
  let id;
  if (frame.lastX === x && frame.lastY === y && frame.lastZ === z) id = frame.lastId;
  else {
    const key = `${x},${y},${z}`;
    id = frame.cells.get(key);
    if (!id) {
      id = frame.blocks.length; frame.cells.set(key,id);
      frame.blocks.push({ name:model.name, stateId:model.stateId, position:{x,y,z}, nearest:Infinity, regionMask:0 });
    }
    frame.lastX=x;frame.lastY=y;frame.lastZ=z;frame.lastId=id;
  }
  const block=frame.blocks[id], distance2=t*t*norm2;
  if(distance2<block.nearest)block.nearest=distance2;
  block.regionMask|=region;
  if(frame.ids) {
    const inverse=1/t;
    if(opaque){frame.ids[index]=id;frame.depth[index]=inverse;}
    if(inverse>frame.surfaceDepth[index]){frame.surfaceIds[index]=id;frame.surfaceDepth[index]=inverse;}
  }
}

function trace(frame,index,dx,dy,dz,norm2,region) {
  const { x:ox,y:oy,z:oz }=frame.view.origin;
  const ix=dx ? 1/dx : Infinity, iy=dy ? 1/dy : Infinity, iz=dz ? 1/dz : Infinity;
  const sx=dx>0?1:-1, sy=dy>0?1:-1, sz=dz>0?1:-1;
  const limit=frame.near ? Math.min(frame.distance,NEARBY_BLOCK_DISTANCE/Math.sqrt(norm2)) : frame.distance;
  let entry=.01, x=Math.floor(ox+entry*dx),y=Math.floor(oy+entry*dy),z=Math.floor(oz+entry*dz);
  let cx=frame.originCX,cz=frame.originCZ,column=frame.originColumn;
  let tx=dx ? (x+(sx>0?1:0)-ox)*ix : Infinity;
  let ty=dy ? (y+(sy>0?1:0)-oy)*iy : Infinity;
  let tz=dz ? (z+(sz>0?1:0)-oz)*iz : Infinity;
  for(let steps=0;steps<8192 && entry<=limit;steps++){
    if(y<frame.minY || y>=frame.maxY){
      if((y>=frame.maxY && dy>=0)||(y<frame.minY && dy<=0))return;
      const boundary=y>=frame.maxY?frame.maxY:frame.minY;
      entry=(boundary-oy)*iy;
      if(entry>limit)return;
      x=Math.floor(ox+(entry+EPSILON)*dx);y=Math.floor(oy+(entry+EPSILON)*dy);z=Math.floor(oz+(entry+EPSILON)*dz);
      tx=dx?(x+(sx>0?1:0)-ox)*ix:Infinity;ty=dy?(y+(sy>0?1:0)-oy)*iy:Infinity;tz=dz?(z+(sz>0?1:0)-oz)*iz:Infinity;
      continue;
    }
    const nextCX=Math.floor(x/16),nextCZ=Math.floor(z/16);
    if(Math.abs(nextCX-frame.originCX)>frame.renderChunks || Math.abs(nextCZ-frame.originCZ)>frame.renderChunks)return "unknown";
    if(nextCX!==cx || nextCZ!==cz){cx=nextCX;cz=nextCZ;column=frame.world.columns.get(`${cx},${cz}`);}
    if(!column){
      frame.unconfirmed=true;
      if(frame.ids){frame.ids[index]=-1;frame.depth[index]=1/entry;frame.surfaceIds[index]=-1;frame.surfaceDepth[index]=1/entry;}
      return "unknown";
    }
    const section=column.sections[(y-column.minY)>>4];
    if(!section){

      const ex=dx?((cx+(sx>0?1:0))*16-ox)*ix:Infinity;
      const ez=dz?((cz+(sz>0?1:0))*16-oz)*iz:Infinity;
      const sectionY=Math.floor((y-column.minY)/16)*16+column.minY;
      const ey=dy?(sectionY+(sy>0?16:0)-oy)*iy:Infinity;
      entry=Math.min(ex,ey,ez);
      if(entry>limit)return;
      x=Math.floor(ox+(entry+EPSILON)*dx);y=Math.floor(oy+(entry+EPSILON)*dy);z=Math.floor(oz+(entry+EPSILON)*dz);
      tx=dx?(x+(sx>0?1:0)-ox)*ix:Infinity;ty=dy?(y+(sy>0?1:0)-oy)*iy:Infinity;tz=dz?(z+(sz>0?1:0)-oz)*iz:Infinity;
      continue;
    }
    const state=section[((y-column.minY)&15)*256+(z&15)*16+(x&15)];
    const exit=Math.min(tx,ty,tz);
    if(state && exit>entry+1e-10){
      const model=modelAt(frame,state);
      if(model.solidCube){record(frame,x,y,z,model,entry,index,norm2,region,true);return "blocked";}
      let opaque=Infinity,translucent=Infinity;
      for(const face of cellFaces(frame,model,x,y,z)){
        const n=face.normal,den=n[0]*dx+n[1]*dy+n[2]*dz;
        if(den<=1e-10)continue; // Vanilla quads have clockwise outward winding.
        const p=face.p,t=(n[0]*(x+p[0]-ox)+n[1]*(y+p[1]-oy)+n[2]*(z+p[2]-oz))/den;
        if(t<entry-EPSILON || t>Math.min(exit,limit)+EPSILON)continue;
        const hx=ox+t*dx-x-p[0],hy=oy+t*dy-y-p[1],hz=oz+t*dz-z-p[2];
        const a=face.a,b=face.b,ha=hx*a[0]+hy*a[1]+hz*a[2],hb=hx*b[0]+hy*b[1]+hz*b[2];
        const u=(ha*face.bb-hb*face.ab)*face.inverse,v=(hb*face.aa-ha*face.ab)*face.inverse;
        if(u < -EPSILON || u > 1+EPSILON || v < -EPSILON || v > 1+EPSILON)continue;
        const texture=face.quad.texture;
        if(texture && !texture.opaque){
          const uv=face.quad.uv;
          const tu=uv[0][0]+u*(uv[1][0]-uv[0][0])+v*(uv[3][0]-uv[0][0]);
          const tv=uv[0][1]+u*(uv[1][1]-uv[0][1])+v*(uv[3][1]-uv[0][1]);
          const px=Math.max(0,Math.min(texture.width-1,Math.floor(tu/16*texture.width)));
          const py=Math.max(0,Math.min(texture.height-1,Math.floor(tv/16*texture.height)));
          if(texture.alpha[py*texture.width+px]<(face.translucent?1:26))continue;
        }
        if(face.translucent)translucent=Math.min(translucent,t);else opaque=Math.min(opaque,t);
      }
      if(translucent<=opaque && translucent<Infinity)record(frame,x,y,z,model,translucent,index,norm2,region,false);
      if(opaque<Infinity){record(frame,x,y,z,model,opaque,index,norm2,region,true);return "blocked";}
    }
    entry=exit;
    if(tx<=exit+1e-12){x+=sx;tx+=Math.abs(ix);}
    if(ty<=exit+1e-12){y+=sy;ty+=Math.abs(iy);}
    if(tz<=exit+1e-12){z+=sz;tz+=Math.abs(iz);}
  }
  return entry > limit ? "clear" : "unknown";
}




export function entityOutsideCamera(view, entity) {
  const { position: p, width, height } = entity;
  if (entity.unavailable || !p || ![p.x,p.y,p.z,width,height].every(Number.isFinite) || !(width>0&&height>0)) return false;
  return !inCamera(view, p.x, p.y+height/2, p.z, Math.hypot(width/Math.SQRT2,height/2));
}

export function computeEntityVisibility(world, models, view, entities, cache = new VisibilityCache()) {
  const camera = { ...DEFAULT_CAMERA, ...view.camera }, basis = cameraBasis(view.yaw, view.pitch);
  const dimension = world.columns.values().next().value;
  const tanY = Math.tan(camera.vertical_fov_degrees * Math.PI / 360), tanX = tanY * camera.width / camera.height;
  const pointInView = p => {
    const dx = p.x-view.origin.x, dy = p.y-view.origin.y, dz = p.z-view.origin.z;
    const x = dx*basis.right[0]+dy*basis.right[1]+dz*basis.right[2];
    const y = dx*basis.up[0]+dy*basis.up[1]+dz*basis.up[2];
    const z = dx*basis.forward[0]+dy*basis.forward[1]+dz*basis.forward[2];
    return z > .01 && z <= (camera.far_clip_blocks || camera.render_distance_chunks*64) &&
      Math.abs(x) <= z*tanX && Math.abs(y) <= z*tanY;
  };
  return entities.map(entity => {
    const result = { entity_id: entity.entity_id, visibility: "unknown", reason: entity.unavailable || "unreceived_world", samples: [] };
    if (entity.unavailable || !dimension) return result;
    const { position: p, width, height } = entity;
    if (entityOutsideCamera(view,entity))
      return { ...result, visibility: "not_visible", reason: "outside_camera" };
    const frame = { world, models, view, cache, occlusionOnly: true, near: false,
      originCX: Math.floor(view.origin.x/16), originCZ: Math.floor(view.origin.z/16),
      minY: dimension.minY, maxY: dimension.minY+dimension.worldHeight, renderChunks: camera.render_distance_chunks };
    frame.originColumn = world.columns.get(`${frame.originCX},${frame.originCZ}`);
    for (const y of [.9, .5, .1]) for (const side of [0, -.35, .35]) {
      const point = { x: p.x+side*width*basis.right[0], y: p.y+y*height, z: p.z+side*width*basis.right[2] };
      if (!pointInView(point)) continue;
      const dx = point.x-view.origin.x, dy = point.y-view.origin.y, dz = point.z-view.origin.z;
      const distance = Math.hypot(dx,dy,dz);
      frame.distance = Math.max(0, distance-1e-4);
      const sight = distance <= .01 ? "clear" : trace(frame, 0, dx/distance, dy/distance, dz/distance, 1, 0) || "clear";
      result.samples.push({ point, sight });
    }
    const clear = result.samples.filter(sample => sample.sight === "clear").length;
    const unknown = result.samples.some(sample => sample.sight === "unknown");
    return { ...result, visibility: clear ? "visible" : !result.samples.length || unknown ? "unknown" : "not_visible",
      reason: clear ? "body_sample_visible" : !result.samples.length ? "unsampled_camera_edge" : unknown ? "unreceived_world" : "occluded" };
  });
}

function pass(world,models,view,cache,maxWidth,near,inspect){
  const camera={...DEFAULT_CAMERA,...view.camera},scale=Math.min(1,maxWidth/camera.width,2160/camera.height);


  const oddSize = size => size > 1 && size % 2 === 0 ? size - 1 : size;
  const width=oddSize(Math.max(1,Math.round(camera.width*scale)));
  const height=oddSize(Math.max(1,Math.round(camera.height*scale)));
  const tanY=Math.tan(camera.vertical_fov_degrees*Math.PI/360),tanX=tanY*camera.width/camera.height;
  const basis=cameraBasis(view.yaw,view.pitch),dimension=world.columns.values().next().value;
  const originCX=Math.floor(view.origin.x/16),originCZ=Math.floor(view.origin.z/16);
  const frame={world,models,view,cache,width,height,near,originCX,originCZ,
    originColumn:world.columns.get(`${originCX},${originCZ}`),renderChunks:camera.render_distance_chunks,
    minY:dimension.minY,maxY:dimension.minY+dimension.worldHeight,
    distance:camera.far_clip_blocks || camera.render_distance_chunks*64,
    cells:new Map(),blocks:[null],unconfirmed:false};
  if(inspect){
    frame.ids=new Int32Array(width*height);frame.depth=new Float32Array(width*height);
    frame.surfaceIds=new Int32Array(width*height);frame.surfaceDepth=new Float32Array(width*height);
  }
  for(let y=0,index=0;y<height;y++){
    const ry=(1-(y+.5)*2/height)*tanY,rowRegion=Math.min(2,Math.floor(y/height*3))*3;
    for(let x=0;x<width;x++,index++){
      const rx=((x+.5)*2/width-1)*tanX;
      const dx=basis.forward[0]+rx*basis.right[0]+ry*basis.up[0];
      const dy=basis.forward[1]+rx*basis.right[1]+ry*basis.up[1];
      const dz=basis.forward[2]+rx*basis.right[2]+ry*basis.up[2];
      trace(frame,index,dx,dy,dz,1+rx*rx+ry*ry,1<<(rowRegion+Math.min(2,Math.floor(x/width*3))));
    }
  }
  inspect?.({...frame,kind:near?'near':'far'});
  return frame;
}




export function computeObservationVisibility(world,models,view,{cache=new VisibilityCache(),inspect=null,bypassFrameCache=false}={}){
  if(!cache)cache=new VisibilityCache();
  const key=JSON.stringify(view);
  if(!bypassFrameCache && !inspect && !cache.dirty && cache.lastFrame?.key===key)return cache.lastFrame.scene;
  const camera={...DEFAULT_CAMERA,...view.camera};
  if(!world.columns.size)return {groups:[],unconfirmed:true,camera:null};
  const far=pass(world,models,view,cache,DISTANT_SAMPLE_WIDTH,false,inspect);
  const near=pass(world,models,view,cache,NEARBY_SAMPLE_WIDTH,true,inspect);
  const cells=new Map();
  for(const frame of [far,near])for(const block of frame.blocks.slice(1)){
    const p=block.position,id=`${p.x},${p.y},${p.z}`,distance=+Math.sqrt(block.nearest).toFixed(2),old=cells.get(id);
    if(old){old.distance=Math.min(old.distance,distance);old.regionMask|=block.regionMask;}
    else cells.set(id,{name:block.name,stateId:block.stateId,position:p,distance,regionMask:block.regionMask});
  }
  const scene={groups:summarizeVisibleBlocks(cells.values(),view.origin,view.yaw),unconfirmed:far.unconfirmed,
    camera:{vertical_fov_degrees:camera.vertical_fov_degrees,
      horizontal_fov_degrees:+(Math.atan(Math.tan(camera.vertical_fov_degrees*Math.PI/360)*camera.width/camera.height)*360/Math.PI).toFixed(1),
      width:camera.width,height:camera.height,max_distance_blocks:camera.far_clip_blocks || camera.render_distance_chunks*64}};
  cache.lastFrame={key,view:structuredClone(view),scene};cache.dirty=false;
  return scene;
}
