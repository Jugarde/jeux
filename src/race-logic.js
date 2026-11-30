/* Pure race rules and traffic planning, shared by browser and Node tests. */
(function (root) {
  'use strict';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const deltaT = (from, to) => ((to - from + 1.5) % 1) - 0.5;

  function formatTime(sec) {
    if(!Number.isFinite(sec)||sec<0)return '—';
    const ticks=Math.round(sec*10),minutes=Math.floor(ticks/600);
    return `${minutes}:${String(Math.floor(ticks/10)%60).padStart(2,'0')}.${ticks%10}`;
  }
  function planTraffic({ t, lane, speed, idealLane, desiredSpeed, traffic, length, halfWidth, previousLane = lane }) {
    const nearby = traffic.map(car => ({ ...car, gap: deltaT(t, car.t) * length })).filter(car => Math.abs(car.gap) < 120);
    const front = nearby.filter(car => car.gap > 0 && Math.abs(car.lane - lane) < 2.5).sort((a,b) => a.gap-b.gap)[0];
    const limit = halfWidth - 1.5;
    const choices = [idealLane, previousLane, idealLane - 3.4, idealLane + 3.4, -3.4, 3.4, 0].map(v => clamp(v, -limit, limit));
    const crowded = front && front.gap < Math.max(24, speed * 1.35) && front.speed < desiredSpeed + 2.5;
    let bestLane = clamp(idealLane, -limit, limit), bestCost = Infinity;
    for (const candidate of choices) {
      let cost = Math.abs(candidate - idealLane) * 0.42 + Math.abs(candidate - previousLane) * 0.65;
      for (const other of nearby) {
        const lateral = Math.abs(candidate-other.lane);
        const crosses = (other.lane-lane)*(other.lane-candidate) <= 0;
        if (Math.abs(other.gap) < 7 && (lateral < 2.5 || crosses)) cost += 200;
        if (other.gap < 0 && other.gap > -25 && other.speed > speed + 3 && lateral < 2.6) cost += 70;
        if (other.gap > 0 && other.gap < Math.max(18, speed * 1.5) && lateral < 2.8) {
          cost += (1 - other.gap / Math.max(18, speed * 1.5)) * 58;
        }
      }
      if (cost < bestCost) { bestCost = cost; bestLane = candidate; }
    }
    if (!crowded && !nearby.some(car => Math.abs(car.gap)<8)) bestLane = clamp(idealLane, -limit, limit);
    let targetSpeed = desiredSpeed;
    for (const other of nearby) {
      // Follow the current corridor while changing lane; keep momentum longer when pulling out into an open lane.
      const overlap = Math.min(Math.abs(lane-other.lane), Math.abs(bestLane-other.lane));
      if (other.gap > 0 && overlap < 2.5) {
        const pullingOut = Math.abs(bestLane - other.lane) >= 2.5;
        const safetyGap = pullingOut
          ? 6.2 + speed * 0.22 + Math.max(0, speed - other.speed) * 0.55
          : 5.3 + speed * 0.42 + Math.max(0, speed - other.speed) * 0.85;
        if (other.gap < safetyGap) targetSpeed = Math.min(targetSpeed, Math.max(0, other.speed + (other.gap-safetyGap)*0.65));
      }
    }
    return { lane: bestLane, speed: Math.max(0,targetSpeed), overtaking: !!(crowded && Math.abs(bestLane-idealLane)>1.2) };
  }

  class LapTracker {
    constructor() { this.reset(); }
    reset() { this.next = 1; this.valid = true; }
    invalidate() { this.valid = false; }
    update(from, to) {
      const d = deltaT(from,to);
      if (d <= 0) return null;
      if (d > 0.08) { this.valid = false; return null; }
      const crosses = gate => from < gate && to >= gate;
      if (this.next < 4 && crosses(this.next * 0.25)) this.next++;
      if (from > 0.8 && to < 0.2) {
        const result = this.next === 4 ? { complete: true, valid: this.valid } : null;
        this.reset();
        return result;
      }
      return null;
    }
  }

  function resolveContacts(bodies) {
    let contacts = 0;
    for (let i=0;i<bodies.length;i++) for(let j=i+1;j<bodies.length;j++) {
      const a=bodies[i], b=bodies[j], A=a.P, B=b.P;
      const dx=B.x-A.x,dz=B.z-A.z;
      if (dx*dx+dz*dz > 30) continue;
      const af={x:-Math.sin(A.yaw),z:-Math.cos(A.yaw)}, ar={x:Math.cos(A.yaw),z:-Math.sin(A.yaw)};
      const bf={x:-Math.sin(B.yaw),z:-Math.cos(B.yaw)}, br={x:Math.cos(B.yaw),z:-Math.sin(B.yaw)};
      let depth=Infinity, normal=null;
      for(const axis of [af,ar,bf,br]) {
        const ra=2.25*Math.abs(af.x*axis.x+af.z*axis.z)+0.97*Math.abs(ar.x*axis.x+ar.z*axis.z);
        const rb=2.25*Math.abs(bf.x*axis.x+bf.z*axis.z)+0.97*Math.abs(br.x*axis.x+br.z*axis.z);
        const projection=dx*axis.x+dz*axis.z, overlap=ra+rb-Math.abs(projection);
        if(overlap<=0) {normal=null;break;}
        if(overlap<depth) {depth=overlap; const sign=projection>=0?1:-1;normal={x:axis.x*sign,z:axis.z*sign};}
      }
      if(!normal)continue;
      contacts++;
      const invA=1/a.mass,invB=1/b.mass,total=invA+invB;
      const correction=Math.max(0,depth-0.01)*0.85;
      A.x-=normal.x*correction*invA/total;A.z-=normal.z*correction*invA/total;
      B.x+=normal.x*correction*invB/total;B.z+=normal.z*correction*invB/total;
      const va={x:af.x*A.u-ar.x*A.v,z:af.z*A.u-ar.z*A.v};
      const vb={x:bf.x*B.u-br.x*B.v,z:bf.z*B.u-br.z*B.v};
      const closing=(vb.x-va.x)*normal.x+(vb.z-va.z)*normal.z;
      if(closing<0) {
        const impulse=-(1.05)*closing/total;
        va.x-=impulse*normal.x*invA;va.z-=impulse*normal.z*invA;
        vb.x+=impulse*normal.x*invB;vb.z+=impulse*normal.z*invB;
        A.u=va.x*af.x+va.z*af.z;A.v=-(va.x*ar.x+va.z*ar.z);
        B.u=vb.x*bf.x+vb.z*bf.z;B.v=-(vb.x*br.x+vb.z*br.z);
        A.hit=B.hit=Math.min(1,-closing/10);
      }
      A.px=A.x;A.pz=A.z;B.px=B.x;B.pz=B.z;
    }
    return contacts;
  }
  const api={clamp,deltaT,formatTime,planTraffic,LapTracker,resolveContacts};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.GTRaceLogic=api;
})(typeof window!=='undefined'?window:globalThis);
