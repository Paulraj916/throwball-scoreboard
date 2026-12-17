(function(){
var KEY=decodeURIComponent(location.pathname.replace(/^\/m\//,'').replace(/\/$/,''));
var LS='tb:m:'+KEY, DUR=300000, ROUNDS=['r1','r2','r3','gp'], LABEL={r1:'Round 1',r2:'Round 2',r3:'Round 3',gp:'Golden Pt'};
var HINT={r1:'Round 1: girls-only serve.',r2:'Round 2: boys may serve now.',r3:'Round 3: one boy substitution allowed (player off can\'t return).',gp:'Golden Point: first point wins. Stopwatch counts up.'};
var state=null, rev=0, dirty=false, saving=false, offset=0, cur='r1', saveTimer=null, retryTimer=null, lastRem={}, actx=null, wake=null;
var $=function(id){return document.getElementById(id)};
function now(){return Date.now()+offset}
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function setStatus(cls,txt){var s=$('status');s.className='pill '+cls;s.textContent=txt}
function persistLocal(){try{localStorage.setItem(LS,JSON.stringify({state:state,dirty:dirty,rev:rev,at:Date.now()}));
  var rec=JSON.parse(localStorage.getItem('tb:recent')||'[]').filter(function(m){return m.key!==KEY});rec.unshift({key:KEY,name:state.name||KEY});localStorage.setItem('tb:recent',JSON.stringify(rec.slice(0,30)))}catch(e){}}
function readLocal(){try{return JSON.parse(localStorage.getItem(LS)||'null')}catch(e){return null}}
function fixState(s){s.timers=s.timers||{};ROUNDS.forEach(function(r){if(!s.timers[r])s.timers[r]={startedAt:null,elapsed:0}});s.log=s.log||[];return s}

// ---------- saving ----------
function mutate(fn){fn(state);dirty=true;persistLocal();setStatus('busy','Saving…');render();clearTimeout(saveTimer);saveTimer=setTimeout(save,60)}
function save(){
  if(saving||!dirty)return; saving=true; clearTimeout(retryTimer); setStatus('busy','Saving…');
  var snap=JSON.stringify(state);
  fetch('/api/matches/'+encodeURIComponent(KEY),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:state}),keepalive:snap.length<60000})
  .then(function(r){if(r.status===401){saving=false;dirty=true;persistLocal();return r.json().catch(function(){return {}}).then(function(j){showGate(j);setStatus('busy','Locked – unsaved changes kept')});return null}if(!r.ok)throw new Error('HTTP '+r.status);return r.json()})
  .then(function(j){if(!j)return;rev=j.rev; if(JSON.stringify(state)===snap)dirty=false; persistLocal(); saving=false;
     if(dirty){save()}else setStatus('ok','Saved ✓')})
  .catch(function(){saving=false;setStatus('bad','Offline – will retry');persistLocal();retryTimer=setTimeout(save,2500)})}
window.addEventListener('online',function(){if(dirty)save()});
window.addEventListener('pagehide',function(){if(dirty&&!saving){try{fetch('/api/matches/'+encodeURIComponent(KEY),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:state}),keepalive:true})}catch(e){}}});
window.addEventListener('beforeunload',function(e){if(dirty){persistLocal();e.preventDefault();e.returnValue=''}});

var locked=false, started=false;
function showGate(j){locked=true;$('app').style.visibility='hidden';var g=$('gate');g.classList.remove('hidden');
  var setup=!!(j&&j.needsSetup);$('gateTitle').textContent=setup?'Set a password':'Enter password';
  $('gateName').textContent=(j&&j.name)||KEY;
  $('gateHint').textContent=setup?'This match was created before passwords. Set one now (at least 4 characters). It will be needed to open it.':'This match is password protected.';
  $('gateConfirmBox').className=setup?'':'hidden';$('gateBtn').textContent=setup?'Set password & open':'Unlock';g.dataset.setup=setup?'1':'';
  setTimeout(function(){try{$('gatePw').focus()}catch(e){}},50)}
function hideGate(){locked=false;$('gate').classList.add('hidden');$('app').style.visibility=''}
$('gateForm').addEventListener('submit',function(e){e.preventDefault();var setup=$('gate').dataset.setup==='1';var pw=$('gatePw').value,pw2=$('gatePw2').value;var m=$('gateMsg');m.textContent='';
  if(setup){if(pw.length<4){m.textContent='Password must be at least 4 characters';return}if(pw!==pw2){m.textContent='Passwords do not match';return}}
  else if(!pw){m.textContent='Type the password';return}
  $('gateBtn').disabled=true;
  fetch('/api/matches/'+encodeURIComponent(KEY)+(setup?'/set-password':'/auth'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:pw,confirm:pw2})})
  .then(function(r){return r.json().catch(function(){return {}}).then(function(j){return {ok:r.ok,status:r.status,j:j}})})
  .then(function(x){$('gateBtn').disabled=false;
    if(x.ok){$('gatePw').value='';$('gatePw2').value='';hideGate();load(true);return}
    if(x.status===409&&x.j.needsSetup){showGate({needsSetup:true,name:KEY});return}
    if(x.status===409){m.textContent=x.j.message||'Password already set';showGate({name:KEY});return}
    m.textContent=x.j.message||(x.status===401?'Wrong password':'Could not unlock')})
  .catch(function(){$('gateBtn').disabled=false;m.textContent='Could not reach the server. Check internet and try again.'})});

function load(first){
  fetch('/api/matches/'+encodeURIComponent(KEY),{cache:'no-store'}).then(function(r){if(r.status===404)throw new Error('404');if(r.status===401)return r.json().then(function(j){var e=new Error('401');e.info=j;throw e});if(!r.ok)throw new Error('net');return r.json()})
  .then(function(j){if(locked)hideGate();offset=j.now-Date.now(); var loc=readLocal();
    if(first&&loc&&loc.dirty&&loc.state){state=fixState(loc.state);rev=j.rev;dirty=true;render();save()}
    else if(first||(!dirty&&!saving&&j.rev>rev)){state=fixState(j.state);rev=j.rev;persistLocal();render();if(!dirty)setStatus('ok','Saved ✓')}})
  .catch(function(e){
    if(e.message==='401'){showGate(e.info);setStatus('busy','Locked');return}
    if(e.message==='404'&&!readLocal()){document.querySelector('.wrap').innerHTML='<h1>Match not found</h1><p><a href="/">← Back to matches</a></p>';return}
    if(first){var loc=readLocal(); if(loc&&loc.state){state=fixState(loc.state);rev=loc.rev||0;dirty=!!loc.dirty;render()} setStatus('bad','Offline – will retry'); setTimeout(function(){load(!state)},3000); if(state&&dirty)retryTimer=setTimeout(save,2500)}
  })}
setInterval(function(){if(state&&!dirty&&!saving&&document.visibilityState==='visible')load(false)},4000);
document.addEventListener('visibilitychange',function(){if(document.visibilityState==='visible'&&state){if(dirty)save();else load(false)}});

// ---------- timers ----------
function el(r){var t=state.timers[r];return t.elapsed+(t.startedAt?Math.max(0,now()-t.startedAt):0)}
function fmt(ms){ms=Math.max(0,ms);var s=Math.ceil(ms/1000);if(ms===0)s=0;return Math.floor(s/60)+':'+('0'+(s%60)).slice(-2)}
function fmtUp(ms){var s=Math.floor(Math.max(0,ms)/1000);return Math.floor(s/60)+':'+('0'+(s%60)).slice(-2)}
function remaining(r){return r==='gp'?null:Math.max(0,DUR-el(r))}
function clockText(r){return r==='gp'?fmtUp(el(r)):fmt(remaining(r))}
function isUp(r){return r!=='gp'&&el(r)>=DUR}
function unlockAudio(){try{if(!actx)actx=new (window.AudioContext||window.webkitAudioContext)();if(actx.state==='suspended')actx.resume();
  var o=actx.createOscillator(),g=actx.createGain();g.gain.value=0.0001;o.connect(g);g.connect(actx.destination);o.start();o.stop(actx.currentTime+0.02)}catch(e){}}
function beep(){try{if(!actx)return;var t=actx.currentTime;for(var i=0;i<4;i++){var o=actx.createOscillator(),g=actx.createGain();o.type='square';o.frequency.value=i%2?660:880;
  g.gain.setValueAtTime(0.0001,t+i*0.35);g.gain.exponentialRampToValueAtTime(0.5,t+i*0.35+0.02);g.gain.exponentialRampToValueAtTime(0.0001,t+i*0.35+0.3);o.connect(g);g.connect(actx.destination);o.start(t+i*0.35);o.stop(t+i*0.35+0.32)}}catch(e){}
  try{if(navigator.vibrate)navigator.vibrate([400,150,400,150,600])}catch(e){}}
function keepAwake(){try{if('wakeLock' in navigator&&!wake)navigator.wakeLock.request('screen').then(function(w){wake=w;w.addEventListener('release',function(){wake=null})}).catch(function(){})}catch(e){}}
$('startBtn').addEventListener('click',function(){unlockAudio();keepAwake();var r=cur,t=state.timers[r];
  if(t.startedAt){mutate(function(s){var tt=s.timers[r];tt.elapsed=el(r);tt.startedAt=null})}
  else{if(isUp(r))return;lastRem[r]=remaining(r);mutate(function(s){s.timers[r].startedAt=now()})}});
$('resetBtn').addEventListener('click',function(){var r=cur;if(el(r)===0&&!state.timers[r].startedAt)return;
  if(!confirm('Reset the '+LABEL[r]+' stopwatch to '+(r==='gp'?'0:00':'5:00')+'? (Scores are NOT changed.)'))return;
  mutate(function(s){s.timers[r]={startedAt:null,elapsed:0}});lastRem[r]=null});
function tick(){if(!state)return;
  ROUNDS.forEach(function(r){if(r==='gp')return;var t=state.timers[r];if(t.startedAt&&el(r)>=DUR){
     var wasRunningHere=lastRem[r]!=null&&lastRem[r]>0; lastRem[r]=0;
     mutate(function(s){s.timers[r].elapsed=DUR;s.timers[r].startedAt=null}); if(wasRunningHere)beep()}
   else if(t.startedAt)lastRem[r]=remaining(r)});
  renderClock()}
setInterval(tick,250);

// ---------- scores ----------
function sc(r,team){var n=0;state.log.forEach(function(e){if(e.round===r&&e.team===team)n+=e.delta});return Math.max(0,n)}
function gpWinner(){var w=null;state.log.forEach(function(e){if(e.round==='gp'){var a=sc('gp','A'),b=sc('gp','B')}});var a=sc('gp','A'),b=sc('gp','B');if(a>0&&b===0)return 'A';if(b>0&&a===0)return 'B';
  if(a>0&&b>0){var c={A:0,B:0};for(var i=0;i<state.log.length;i++){var e=state.log[i];if(e.round!=='gp')continue;c[e.team]+=e.delta;if(c[e.team]>0&&c[e.team==='A'?'B':'A']===0)return e.team}}return null}
function addPoint(team,delta){var r=cur;if(delta<0&&sc(r,team)<=0)return;if(delta>0&&r==='gp'&&gpWinner())return;
  var clk=clockText(r);mutate(function(s){s.log.push({id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),at:now(),round:r,team:team,delta:delta,clock:clk})});
  try{if(navigator.vibrate)navigator.vibrate(30)}catch(e){}}
$('plusA').addEventListener('click',function(){addPoint('A',1)});$('plusB').addEventListener('click',function(){addPoint('B',1)});
$('minusA').addEventListener('click',function(){addPoint('A',-1)});$('minusB').addEventListener('click',function(){addPoint('B',-1)});
$('undoBtn').addEventListener('click',function(){if(!state.log.length)return;var e=state.log[state.log.length-1];var nm=e.team==='A'?state.teamA:state.teamB;
  if(!confirm('Undo last: '+(e.delta>0?'+1':'−1')+' '+nm+' ('+LABEL[e.round]+')?'))return;mutate(function(s){s.log.pop()})});
function teamInput(id,field){var i=$(id),t=null;i.addEventListener('input',function(){clearTimeout(t);var v=i.value;t=setTimeout(function(){mutate(function(s){s[field]=v.trim()||(field==='teamA'?'Team A':'Team B')})},400)});
  i.addEventListener('blur',function(){if(!i.value.trim())i.value=state[field]})}
teamInput('teamA','teamA');teamInput('teamB','teamB');

// ---------- render ----------
function renderTabs(){$('tabs').innerHTML=ROUNDS.map(function(r){var t=state.timers[r],cls='tab'+(r===cur?' on':'')+(t.startedAt?' run':'')+(isUp(r)?' done':'');
  var sub=r==='gp'?(t.startedAt||el(r)?fmtUp(el(r)):'—'):(isUp(r)?'TIME UP':clockText(r));
  return '<button class="'+cls+'" data-r="'+r+'">'+LABEL[r]+'<small>'+(t.startedAt?'▶ ':'')+sub+'</small></button>'}).join('')}
$('tabs').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;cur=b.getAttribute('data-r');render()});
function renderClock(){if(!state)return;var c=$('clock'),t=state.timers[cur];c.textContent=clockText(cur);c.className='clock'+(isUp(cur)?' up':t.startedAt?' run':'');
  $('banner').className='banner'+(isUp(cur)?' show':'');
  var sb=$('startBtn');if(t.startedAt){sb.textContent='Pause';sb.className='btn amber'}else if(isUp(cur)){sb.textContent='Time up';sb.className='btn gray'}else{sb.textContent=el(cur)>0?'Resume':'Start';sb.className='btn green'}
  renderTabs()}
function render(){if(!state)return;$('mname').textContent=state.name||KEY;document.title=(state.name||KEY)+' – Throwball';
  if(document.activeElement!==$('teamA'))$('teamA').value=state.teamA;if(document.activeElement!==$('teamB'))$('teamB').value=state.teamB;
  $('nA').textContent=state.teamA;$('nB').textContent=state.teamB;$('hint').textContent=HINT[cur];$('roundTag').textContent=cur==='gp'?'Golden Point · count up':'Stopwatch · '+LABEL[cur];
  $('roundTitle').textContent=LABEL[cur]+(cur==='gp'?' – first point wins':' score');
  var a=sc(cur,'A'),b=sc(cur,'B');$('pA').textContent=a;$('pB').textContent=b;$('minusA').disabled=a<=0;$('minusB').disabled=b<=0;
  var gw=gpWinner();$('plusA').disabled=$('plusB').disabled=(cur==='gp'&&!!gw);
  var tA=sc('r1','A')+sc('r2','A')+sc('r3','A'),tB=sc('r1','B')+sc('r2','B')+sc('r3','B');
  function row(team,name,tot){return '<tr><td>'+esc(name)+'</td><td>'+sc('r1',team)+'</td><td>'+sc('r2',team)+'</td><td>'+sc('r3',team)+'</td><td><b>'+tot+'</b></td><td>'+(gw===team?'🏆':sc('gp',team)||'')+'</td></tr>'}
  $('tot').innerHTML=row('A',state.teamA,tA)+row('B',state.teamB,tB);
  var done=isUp('r3'),w;
  if(gw&&tA===tB)w='🏆 WINNER: '+(gw==='A'?state.teamA:state.teamB)+' (Golden Point)';
  else if(tA!==tB){var lead=tA>tB?state.teamA:state.teamB,d=Math.abs(tA-tB);w=(done?'🏆 WINNER: ':'Leading: ')+lead+' (by '+d+')'}
  else w=done?'TIE – play Golden Point':(tA===0?'Not started':'Level – '+tA+' : '+tB);
  $('win').textContent=w;
  $('log').innerHTML=state.log.length?state.log.slice().reverse().map(function(e){var d=new Date(e.at);
    return '<div class="'+(e.delta<0?'neg':'')+'">'+d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})+' · '+LABEL[e.round]+(e.clock?' ('+e.clock+')':'')+' · '+esc(e.team==='A'?state.teamA:state.teamB)+' <b>'+(e.delta>0?'+1':'−1')+'</b></div>'}).join(''):'<div class="sub">No points yet.</div>';
  $('undoBtn').disabled=!state.log.length;
  renderClock()}
function download(kind){var m=$('repMsg');m.className='msg';m.textContent='Preparing '+kind.toUpperCase()+'…';
  if(dirty)save();
  fetch('/api/matches/'+encodeURIComponent(KEY)+'/report.'+kind,{cache:'no-store'}).then(function(r){if(r.status===401)return r.json().then(function(j){showGate(j);throw new Error('locked')});if(!r.ok)throw new Error('HTTP '+r.status);
    var cd=r.headers.get('Content-Disposition')||'',mm=/filename="([^"]+)"/.exec(cd);return r.blob().then(function(b){return {b:b,fn:mm?mm[1]:'report.'+kind}})})
  .then(function(x){var u=URL.createObjectURL(x.b),a=document.createElement('a');a.href=u;a.download=x.fn;document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(u);a.remove()},4000);m.className='msg ok';m.textContent=x.fn+' downloaded'+(dirty?' (some changes not yet saved – download again after "Saved ✓")':'')})
  .catch(function(e){if(e.message!=='locked'){m.className='msg err';m.textContent='Download failed. Check internet and try again.'}else m.textContent=''})}
$('pdfBtn').addEventListener('click',function(){download('pdf')});$('csvBtn').addEventListener('click',function(){download('csv')});
load(true);
})();