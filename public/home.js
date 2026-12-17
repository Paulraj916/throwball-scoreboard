(function(){
var list=document.getElementById('list'),err=document.getElementById('err');
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function render(ms,offline){
  if(!ms.length){list.innerHTML='<div class="sub">'+(offline?'Offline – showing nothing saved on this phone.':'No matches yet. Create one above.')+'</div>';return}
  list.innerHTML=(offline?'<div class="err">Offline – showing matches opened on this phone.</div>':'')+ms.map(function(m){
    var d=m.updated_at?new Date(m.updated_at).toLocaleString():'';
    return '<a href="/m/'+encodeURIComponent(m.key)+'">'+esc(m.name)+'<small>'+(d?'Last saved '+esc(d):'')+'</small></a>'}).join('')}
function load(){
  fetch('/api/matches',{cache:'no-store'}).then(function(r){if(!r.ok)throw 0;return r.json()}).then(function(j){render(j.matches,false)})
  .catch(function(){var rec=[];try{rec=JSON.parse(localStorage.getItem('tb:recent')||'[]')}catch(e){};render(rec,true);setTimeout(load,4000)})}
load();
document.getElementById('f').addEventListener('submit',function(e){
  e.preventDefault();err.textContent='';var name=document.getElementById('n').value.trim();
  if(!name){err.textContent='Type a match name';return}
  fetch('/api/matches',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name})})
  .then(function(r){if(!r.ok)throw 0;return r.json()}).then(function(j){location.href='/m/'+encodeURIComponent(j.key)})
  .catch(function(){err.textContent='Could not reach the server. Check internet and try again (the server may take ~1 minute to wake up).'})});
})();