(function(){
var EYE='<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
var OFF='<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
function setup(inp){
  if(inp.dataset.pwToggle)return; inp.dataset.pwToggle='1';
  var w=document.createElement('div'); w.className='pw-wrap';
  inp.parentNode.insertBefore(w,inp); w.appendChild(inp);
  var b=document.createElement('button'); b.type='button'; b.className='pw-eye';
  b.setAttribute('aria-label','Show password'); b.setAttribute('aria-pressed','false'); b.innerHTML=EYE;
  w.appendChild(b);
  b.addEventListener('mousedown',function(e){e.preventDefault()});
  b.addEventListener('pointerdown',function(e){e.preventDefault()});
  b.addEventListener('click',function(e){
    e.preventDefault(); e.stopPropagation();
    var show=inp.type==='password', hadFocus=document.activeElement===inp, s=null, t=null;
    try{s=inp.selectionStart;t=inp.selectionEnd}catch(x){}
    inp.type=show?'text':'password';
    b.innerHTML=show?OFF:EYE; b.setAttribute('aria-label',show?'Hide password':'Show password'); b.setAttribute('aria-pressed',show?'true':'false');
    b.classList.toggle('on',show);
    if(hadFocus){try{inp.focus({preventScroll:true});if(s!=null)inp.setSelectionRange(s,t)}catch(x){}}
  });
}
function init(){var l=document.querySelectorAll('input[type=password],input[data-pw-toggle]');for(var i=0;i<l.length;i++)setup(l[i])}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();