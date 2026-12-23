// Fits the moved-note logistic and prints held-out rates (one GuitarSet player left out at a time).
//   node scripts/moved-note/fit.mjs train.jsonl dev.jsonl app.jsonl [weights.json]
//   UP=1 WA=4 node scripts/moved-note/fit.mjs ...                                fits the notes above the chord's top one instead
// Paste the written weights into `moved` (UP=1: `movedUp`) in packages/ear-engine/src/chords/strings-model.ts.
import {readFileSync,writeFileSync} from 'node:fs';
import {GUITAR_SHAPES as G,STANDARD_TUNING as O} from '../../packages/ear-engine/dist/index.js';
const SH={...G,G6:[3,2,0,0,0,0],Cmaj7:[-1,3,2,0,0,0],Bb:[-1,1,3,3,3,1],
  A7top:[-1,0,2,2,2,3],A6:[-1,0,2,2,2,2],Am7top:[-1,0,2,2,1,3],Am6:[-1,0,2,2,1,2],Eadd9:[0,2,2,1,0,2],Etop:[0,2,2,1,0,3],Em9:[0,2,2,0,0,2],Ctop2:[-1,3,2,0,1,2],Gtop:[3,2,0,0,0,5],Fadd9:[1,3,3,2,1,3],Dtop4:[-1,-1,0,2,3,4],Dtop5:[-1,-1,0,2,3,5]};
const WA=+(process.env.WA??1);const UP=process.env.UP==='1';
// Keep only the notes this model scores: above the target's top one, or the rest.
const L=f=>readFileSync(f,'utf8').trim().split('\n').map(JSON.parse).map(r=>({...r,m:r.m.filter(m=>(m[2]>r.top)===UP)}));
const tr=L(process.argv[2]),te=L(process.argv[3]);
const app=L(process.argv[4]).filter(r=>r.set==='app');
const real=te.filter(r=>r.set==='real'),syn=te.filter(r=>r.set==='syn');
const X=(m)=>m.slice(3);
function rows(rs){const o=[];for(const r of rs){ if(r.set==='app'){for(const m of r.m)o.push([X(m),0,WA]);continue;}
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

const sr=rows(tr),P=[...new Set([...real,...app].map(r=>r.id.slice(0,2)))],lo=new Map();
for(const p of P){const o=r=>r.id.slice(0,2)!==p;const w=fit([...sr,...rows(real.filter(o)),...rows(app.filter(o))]);for(const r of [...real,...app])if(r.id.slice(0,2)===p)lo.set(r,score(w,r));}
const w=fit([...sr,...rows(real),...rows(app)]);
const pct=(a,t)=>`${a.filter(v=>v>=t).length}/${a.length}`;
console.log('WA',WA,'thr | syn wrong caught | syn right lost | real moved caught (LOPO) | app right lost (LOPO)');
for(const t of [.5,.6,.7,.8,.9,.95,.98])console.log(t,'|',pct(syn.filter(r=>r.acc&&r.foreign>0).map(r=>score(w,r)),t),'|',pct(syn.filter(r=>r.acc&&r.name===r.T).map(r=>score(w,r)),t),'|',pct(real.filter(r=>r.kind==='moved'&&r.acc).map(r=>lo.get(r)),t),'|',pct(app.filter(r=>r.acc).map(r=>lo.get(r)),t));
writeFileSync(process.argv[5]??'moved-weights.json',JSON.stringify(w.map(v=>+v.toFixed(4))));
