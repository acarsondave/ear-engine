// Fits the moved-note logistic and prints held-out rates (GuitarSet: one player left out at a time).
//   node scripts/moved-note/fit.mjs train.jsonl dev.jsonl [weights.json]
// The weights in strings-model.ts were fitted before moved() stopped trying notes above the chord's top one, so a refit differs slightly.
import {readFileSync,writeFileSync} from 'node:fs';
import {GUITAR_SHAPES as G,STANDARD_TUNING as O} from '../../packages/ear-engine/dist/index.js';
const SH={...G,G6:[3,2,0,0,0,0],Cmaj7:[-1,3,2,0,0,0],Bb:[-1,1,3,3,3,1]};
const L=f=>readFileSync(f,'utf8').trim().split('\n').map(JSON.parse);
const tr=L(process.argv[2]),te=L(process.argv[3]);const real=te.filter(r=>r.set==='real'),syn=te.filter(r=>r.set==='syn');
const X=(m)=>m.slice(3);
function rows(rs){const o=[];for(const r of rs){
  if(r.set==='syn'){ if(r.name===r.T){for(const m of r.m)o.push([X(m),0,1]);continue;}
    if(!r.foreign||r.drop)continue; const a=SH[r.name],b=SH[r.T];const df=a.map((x,i)=>x!==b[i]?i:-1).filter(i=>i>=0); if(df.length>2)continue;
    for(const m of r.m){const s=m[0];if(df.includes(s)&&a[s]>=0&&O[s]+a[s]===m[2])o.push([X(m),1,3]);} }
  else if(r.kind==='honest'){for(const m of r.m)o.push([X(m),0,1]);}
  else for(const m of r.m) if(m[1]===r.want&&m[2]===r.got)o.push([X(m),1,.3]);
 }return o;}
const sig=z=>1/(1+Math.exp(-z));
function fit(R,l2=1e-3,it=400){const n=R[0][0].length;const mu=Array(n).fill(0),sd=Array(n).fill(0);for(const [x] of R)x.forEach((v,i)=>mu[i]+=v/R.length);for(const [x] of R)x.forEach((v,i)=>sd[i]+=(v-mu[i])**2/R.length);mu[0]=0;sd[0]=1;for(let i=1;i<n;i++)sd[i]=Math.sqrt(sd[i])||1;
 const Z=R.map(([x,y,w])=>[x.map((v,i)=>(v-mu[i])/sd[i]),y,w]);let w=Array(n).fill(0);const W=R.reduce((s,r)=>s+r[2],0);const m=Array(n).fill(0),v=Array(n).fill(0);
 for(let t=1;t<=it;t++){const g=Array(n).fill(0);for(const [x,y,q] of Z){let z=0;for(let i=0;i<n;i++)z+=w[i]*x[i];const e=(sig(z)-y)*q/W;for(let i=0;i<n;i++)g[i]+=e*x[i];}
  for(let i=0;i<n;i++){g[i]+=i?l2*w[i]:0;m[i]=.9*m[i]+.1*g[i];v[i]=.999*v[i]+.001*g[i]**2;w[i]-=.05*(m[i]/(1-.9**t))/(Math.sqrt(v[i]/(1-.999**t))+1e-8);}}
 const o=w.map((a,i)=>a/sd[i]);o[0]=w[0]-w.slice(1).reduce((s,a,i)=>s+a*mu[i+1]/sd[i+1],0);return o;}
const score=(w,r)=>Math.max(0,...r.m.map(m=>sig(X(m).reduce((s,v,i)=>s+v*w[i],0))));
const pct=(a,t)=>`${a.filter(v=>v>=t).length}/${a.length}`;
const sr=rows(tr);const w=fit([...sr,...rows(real)]);const wsyn=fit(sr);
const pl=[...new Set(real.map(r=>r.id.slice(0,2)))];const lo=new Map();for(const p of pl){const ww=fit([...sr,...rows(real.filter(r=>r.id.slice(0,2)!==p))]);for(const r of real)if(r.id.slice(0,2)===p)lo.set(r,score(ww,r));}
console.log('rows',sr.length,rows(real).length,'players',pl.length);
for(const t of [.3,.4,.5,.6,.7,.8,.9]){
 const S=(f)=>syn.filter(f).map(r=>score(w,r)), Sy=(f)=>syn.filter(f).map(r=>score(wsyn,r)),Q=f=>real.filter(f).map(r=>lo.get(r)),Qs=f=>real.filter(f).map(r=>score(wsyn,r));
 const wr=r=>r.acc&&r.foreign>0,ho=r=>r.acc&&r.name===r.T;
 console.log(t,'both: syn caught',pct(S(wr),t),'honest lost',pct(S(ho),t),'| real(LOPO) caught acc',pct(Q(r=>r.kind==='moved'&&r.acc),t),'honest acc lost',pct(Q(r=>r.kind==='honest'&&r.acc),t),'honest any',pct(Q(r=>r.kind==='honest'),t),'|| syn-only: ',pct(Sy(wr),t),pct(Sy(ho),t),'real',pct(Qs(r=>r.kind==='moved'&&r.acc),t),pct(Qs(r=>r.kind==='honest'&&r.acc),t));
}
const miss={};for(const r of syn)if(r.acc&&r.foreign>0&&score(w,r)<.6){const k=`${r.name}/${r.drop}->${r.T}`;miss[k]=(miss[k]??0)+1;}console.log('missed@.6',miss);
for(const r of syn)if(r.acc&&r.name===r.T&&score(w,r)>=.5)console.log('lost',r.T,r.drop,r.seed,score(w,r).toFixed(2),r.grade);
writeFileSync(process.argv[4]??'moved-weights.json',JSON.stringify(w.map(v=>+v.toFixed(4))));console.log(w.map(v=>+v.toFixed(3)).join(' '));
