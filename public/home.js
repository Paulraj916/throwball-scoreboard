(function(){
var list=document.getElementById('list'),err=document.getElementById('err'),pwBox=document.getElementById('pwBox'),goBtn=document.getElementById('goBtn');
var pendingName=null;
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function setMsg(t,ok){err.textContent=t||'';err.className='msg '+(ok?'ok':'err')}
function when(d){try{return new Date(d).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'})+' IST'}catch(e){return ''}}
function render(ms,offline){
  if(!ms.length){list.innerHTML='<div class="sub">'+(offline?'Offline – no matches saved on this phone.':'No matches yet. Create one above.')+'</div>';return}
  list.innerHTML=(offline?'<div class="msg err">Offline – showing matches opened on this phone.</div>':'')+ms.map(function(m){
    var d=m.updated_at?when(m.updated_at):'';
    return '<a href="/m/'+encodeURIComponent(m.key)+'"><span class="ic">🏐</span><span class="nm">'+esc(m.name)+'<small>'+(d?'Last saved '+esc(d):'')+'</small></span><span class="lock">🔒</span></a>'}).join('')}
function load(){
  fetch('/api/matches',{cache:'no-store'}).then(function(r){if(!r.ok)throw 0;return r.json()}).then(function(j){render(j.matches,false)})
  .catch(function(){var rec=[];try{rec=JSON.parse(localStorage.getItem('tb:recent')||'[]')}catch(e){};render(rec,true);setTimeout(load,4000)})}
load();
function netErr(){setMsg('Could not reach the server. Check internet and try again (the server may take ~1 minute to wake up).')}
document.getElementById('f').addEventListener('submit',function(e){
  e.preventDefault();setMsg('');var name=document.getElementById('n').value.trim();
  if(!name){setMsg('Type a match name');return}
  if(pendingName!==null&&pendingName===name){
    var pw=document.getElementById('pw').value,pw2=document.getElementById('pw2').value;
    if(pw.length<4){setMsg('Password must be at least 4 characters');return}
    if(pw!==pw2){setMsg('Passwords do not match');return}
    goBtn.disabled=true;
    fetch('/api/matches',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name,password:pw,confirm:pw2})})
    .then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
    .then(function(x){goBtn.disabled=false;
      if(x.j.created){location.href='/m/'+encodeURIComponent(x.j.key);return}
      if(x.j.exists){location.href='/m/'+encodeURIComponent(x.j.key);return}
      setMsg(x.j.message||'Could not create match')})
    .catch(function(){goBtn.disabled=false;netErr()});
    return}
  goBtn.disabled=true;
  fetch('/api/lookup?name='+encodeURIComponent(name),{cache:'no-store'}).then(function(r){if(!r.ok)throw 0;return r.json()}).then(function(j){
    goBtn.disabled=false;
    if(j.exists){location.href='/m/'+encodeURIComponent(j.key);return}
    pendingName=name;pwBox.classList.remove('hidden');goBtn.textContent='Create match';document.getElementById('pw').focus();
  }).catch(function(){goBtn.disabled=false;netErr()})});
document.getElementById('n').addEventListener('input',function(){if(pendingName!==null&&this.value.trim()!==pendingName){pendingName=null;pwBox.classList.add('hidden');goBtn.textContent='Create / Open';setMsg('')}});
})();