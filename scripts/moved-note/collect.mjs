// Strums for the moved-note model (strings.ts moved()) and its before/after check. Build both packages first.
//   N=30 BASE=50000 OUT=train.jsonl node scripts/moved-note/collect.mjs          training strums
//   REAL=1 N=12 BASE=1000 OUT=dev.jsonl node scripts/moved-note/collect.mjs      synthetic check strums + GuitarSet (the GuitarSet rows are also fitted)
//   APP=1 N=1 OUT=app.jsonl node scripts/moved-note/collect.mjs                 right chords in running playing
//   REAL=1 N=20 BASE=3000000 MOVED=2|0.9 OUT=x.jsonl ...                        verdicts with the check off | on (UP=0 MOVED=0.9: on, but not above the top note)
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
const E=await import('../../packages/ear-engine/dist/index.js');
const {StrumListener,StringVeto,STRING_MODEL,StrumDecider,targetFromName,GUITAR_SHAPES,decodeWav,toMono,gradeStrum,STANDARD_TUNING}=E;
if(process.env.UP==='0')delete STRING_MODEL.movedUp;
const S=await import('../../packages/bench/dist/src/synth-guitar.js');
const DATA=process.env.EAR_ENGINE_DATA??homedir()+'/.cache/ear-engine-data';
const DRILL=['A','Am','C','D','Dm','E','Em','F','G'];
const POOL=DRILL.map(n=>targetFromName(n,{anyVoicing:true}));
const out=[];
function listen(x,sr){const l=new StrumListener({sampleRate:sr});const ev=[];for(let i=0;i<x.length;i+=1024)ev.push(...l.push(x.subarray(i,i+1024)));ev.push(...l.flush());return {ev,fs:l.fsInt};}
const vetos=new Map();const veto=fs=>{if(!vetos.has(fs))vetos.set(fs,new StringVeto(fs,STRING_MODEL));return vetos.get(fs)};
function run(ev,fs,tg,pool,meta){
  const d=new StrumDecider(tg,{pool,stringVeto:{movedAt:+(process.env.MOVED??2)}},veto(fs));let v=null,at=null;
  for(const e of ev){v=d.add(e);if(v){at=e;break;}}
  const acc=v?.verdict==='accept'; if(!v)v=d.finish();
  const e=at??ev[ev.length-1];
  const rows=(e2)=>e2.spec?veto(fs).moved(e2.spec,e2.specL,tg).map(m=>[m.string,m.midi,m.alt,...m.f.map(z=>+z.toFixed(4))]):[];
  out.push(JSON.stringify({...meta,acc,cp:e.checkpoint,conf:v.confidence,reason:v.reason,top:Math.max(...tg.voicing),grade:gradeStrum(v),m:rows(e),last:e===ev[ev.length-1]?null:rows(ev[ev.length-1])}));
}
// synthetic: every drill chord + every near neighbour
const SH={...GUITAR_SHAPES,G6:[3,2,0,0,0,0],Cmaj7:[-1,3,2,0,0,0],Bb:[-1,1,3,3,3,1],
  // the high e on a note above the chord's top one
  A7top:[-1,0,2,2,2,3],A6:[-1,0,2,2,2,2],Am7top:[-1,0,2,2,1,3],Am6:[-1,0,2,2,1,2],Eadd9:[0,2,2,1,0,2],Etop:[0,2,2,1,0,3],Em9:[0,2,2,0,0,2],Ctop2:[-1,3,2,0,1,2],Gtop:[3,2,0,0,0,5],Fadd9:[1,3,3,2,1,3],Dtop4:[-1,-1,0,2,3,4],Dtop5:[-1,-1,0,2,3,5]};
const N=+process.env.N||12, base=+process.env.BASE||1000; let seed=base;
for(const [name,fr] of Object.entries(SH)) for(let i=0;i<N;i++){
  seed++; const r=S.rng(seed*7919); const f=[...fr]; const on=f.map((x,i)=>x<0?-1:i).filter(i=>i>=0);
  const drop=i%3===2?1:0; if(drop)f[on[Math.floor(r()*on.length)]]=-1;
  const col=S.randomColour(r,i%4===3?'hard':'typical'); const prev=i%2?S.shapeNotes(GUITAR_SHAPES[DRILL[Math.floor(r()*9)]]):null;
  const st=[]; if(prev)st.push({t0:0.4,notes:prev,down:true,stopAt:1.35+r()*0.1}); st.push({t0:1.4,notes:S.shapeNotes(f),down:r()<0.7,gain:f.map(()=>0.6+0.8*r())});
  const x=S.renderStrums(st,2.8,44100,seed,col); const {ev,fs}=listen(x,44100); const mine=ev.filter(e=>Math.abs(e.onsetTime-1.4)<0.12&&!e.sustain); if(!mine.length)continue;
  const pcs=new Set(S.shapeNotes(f).filter(x=>x!==null).map(m=>m%12));
  for(const T of DRILL){const tg=targetFromName(T);run(mine,fs,tg,POOL,{set:'syn',name,T,drop,seed,foreign:[...pcs].filter(p=>!tg.pcs.includes(p)).length});}
}
// real: GuitarSet with string-level annotations. target = what was played (honest), or the same with one string's expected note moved
const sub=JSON.parse(readFileSync(DATA+'/guitarset/subset.json')).excerpts, str=JSON.parse(readFileSync(DATA+'/guitarset/strings.json'));
if(process.env.REAL) for(const e of sub){ if(!e.id.includes('_comp')||!str[e.id])continue;
  const a=decodeWav(readFileSync(DATA+'/guitarset/audio/'+e.file)); const {ev,fs}=listen(toMono(a.channels),a.sampleRate);
  const ns=[...str[e.id]].sort((p,q)=>p.onset-q.onset); let i=0;
  while(i<ns.length){const c=[ns[i]];let j=i+1;while(j<ns.length&&ns[j].onset-c[0].onset<=0.05)c.push(ns[j++]);i=j;
    if(c.length<3)continue; const t0=c[0].onset; const strs=c.map(n=>n.s); if(new Set(strs).size!==strs.length)continue;
    if(ns.some(n=>!c.includes(n)&&n.onset<t0+0.35&&n.offset>t0+0.03))continue; // nothing else sounding
    c.sort((p,q)=>p.s-q.s); const midi=c.map(n=>Math.round(n.midi)); if(midi.some(m=>m<36||m>85))continue;
    const mine=ev.filter(z=>Math.abs(z.onsetTime-t0)<0.08&&!z.sustain); if(!mine.length)continue;
    const mk=(v)=>({name:'x',root:v[0]%12,pcs:[...new Set(v.map(m=>m%12))],voicing:v,strings:c.map(n=>n.s)});
    run(mine,fs,mk(midi),[],{set:'real',id:e.id,t:t0,kind:'honest',n:midi.length});
    midi.forEach((m,k)=>{for(const d of [-3,-2,2,3]){const v=[...midi];v[k]=m+d;const tg=mk(v);if(tg.pcs.includes(m%12)||new Set(v).size<v.length)continue;run(mine,fs,tg,[],{set:'real',id:e.id,t:t0,kind:'moved',n:midi.length,k:c[k].s,want:m+d,got:m});}});
  }}
// Running playing: GuitarSet strums where the notes annotated as sounding, new or still ringing, are exactly the chord's three. A strum with a
// foreign note left over from the chord before is dropped. Isolated strums hide false alarms this set shows, so never judge a change without it.
if(process.env.APP){
const APP=['C','A','G','E','D','Am','Em','Dm','F'];
for(const e of sub){ if(!e.id.includes('_comp')||!str[e.id])continue;
  const a=decodeWav(readFileSync(DATA+'/guitarset/audio/'+e.file)); const {ev,fs}=listen(toMono(a.channels),a.sampleRate);
  const by=new Map(); for(const z of ev){ if(z.sustain)continue; const k=z.onsetTime.toFixed(3); if(!by.has(k))by.set(k,[]); by.get(k).push(z);}
  for(const mine of by.values()){ const t0=mine[0].onsetTime;
    const snd=str[e.id].filter(n=>n.onset<t0+0.3&&n.offset>t0+0.03); const fresh=snd.filter(n=>Math.abs(n.onset-t0)<0.08); if(fresh.length<2)continue;
    const pcs=new Set(snd.map(n=>Math.round(n.midi)%12)); if(pcs.size!==3)continue;
    let hit=null; for(let capo=0;capo<8&&!hit;capo++)for(const n of APP){const t=E.targetFromName(n,{capo}); if(t.pcs.length===3&&t.pcs.every(p=>pcs.has(p))){hit=[n,capo,t];break;}}
    if(!hit)continue; const [n,capo,tg]=hit;
    const pool=APP.map(x=>E.targetFromName(x,{capo,anyVoicing:true}));
    run(mine,fs,tg,pool,{set:'app',id:e.id,t:t0,kind:'honest',T:n,capo,fresh:fresh.length});
  }}
}
writeFileSync(process.env.OUT,out.join('\n')+'\n');console.log(out.length);
