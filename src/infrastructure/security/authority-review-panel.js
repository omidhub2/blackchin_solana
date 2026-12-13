let csrf='',username='',canApprove=false;
const localInput=ms=>new Date(ms-new Date(ms).getTimezoneOffset()*60000).toISOString().slice(0,19);
const $=id=>document.getElementById(id);
const message=value=>{$('message').textContent=value;};
async function api(path,body){
  const response=await fetch('./'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},credentials:'same-origin',body:body?JSON.stringify(body):undefined});
  const result=await response.json();if(!response.ok)throw new Error(result.error??'Request failed');return result;
}
async function refresh(){
  const result=await api('requests');$('requests').replaceChildren();
  for(const row of result.items){
    const selected=new URLSearchParams(location.search).get('reference');
    if(selected&&row.reference!==selected)continue;
    const article=document.createElement('article'),title=document.createElement('h2');title.textContent=row.reference;article.append(title);
    const c=row.context,dl=document.createElement('dl');
    for(const [label,value] of Object.entries({Operation:c.operation,Network:c.network,Tenant:c.tenantId,'HD wallet':c.hdWalletId,'Child index':c.accountIndex,Source:c.publicKey,Destination:c.toPublicKey,'Amount (lamports)':c.lamports,'Fee ceiling (lamports)':row.max_fee_lamports,'Intent ID':c.intentId,Status:row.status,Reviewers:row.reviewers.join(', ')||'None','Request deadline':row.expires_at,'Grant expires':row.grant_expires_at??'Not approved'})){
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=String(value);dl.append(dt,dd);
    }article.append(dl);
    if(canApprove&&row.status==='pending'&&Date.parse(row.expires_at)>Date.now()){
      const label=document.createElement('label'),expiry=document.createElement('input');
      label.textContent='Signing permission expires (your local time)';
      expiry.type='datetime-local';expiry.required=true;expiry.step='1';
      expiry.min=localInput(Date.now()+31000);expiry.max=localInput(Math.min(Date.now()+900000,Date.parse(row.expires_at)));
      expiry.value=localInput(Math.min(Date.now()+900000,Date.parse(row.expires_at)));
      label.append(expiry);article.append(label);
      const hint=document.createElement('p');hint.textContent='Choose 30 seconds to 15 minutes, within the request deadline. The tenant approval must also remain valid.';article.append(hint);
      for(const action of ['approve','reject']){const button=document.createElement('button');button.textContent=action==='approve'?(c.operation==='lookup-intent'?'Approve recovery':'Approve signing'):'Reject';
        button.onclick=async()=>{if(action==='approve'&&!expiry.reportValidity())return;button.disabled=true;try{const result=await api('requests/'+encodeURIComponent(row.reference)+'/'+action,action==='approve'?{expiresAt:new Date(expiry.value).toISOString()}:{});message('Review saved: '+result.status+'. The server continues approved withdrawals automatically; check withdrawal status.');await refresh();}catch(error){message(error.message);}finally{button.disabled=false;}};article.append(button);}
    }$('requests').append(article);
  }if(!result.items.length)message('No Authority requests.');
}
$('login').onsubmit=async event=>{event.preventDefault();const form=new FormData(event.target);try{const result=await api('login',Object.fromEntries(form));csrf=result.csrf;username=result.username;canApprove=result.canApprove===true;event.target.reset();$('login').hidden=true;$('controls').hidden=false;$('reviewer').textContent='Signed in: '+username+(canApprove?' (second approver)':' (view only)');message('Signed in.');await refresh();}catch(error){message(error.message);}};
$('refresh').onclick=()=>refresh().catch(error=>message(error.message));
$('logout').onclick=async()=>{try{await api('logout',{});}finally{csrf='';username='';canApprove=false;$('requests').replaceChildren();$('login').hidden=false;$('controls').hidden=true;message('Signed out.');}};
