let csrf='',username='';
const $=id=>document.getElementById(id);
const message=value=>{$('message').textContent=value;};
async function api(path,body){
  const response=await fetch('./'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},credentials:'same-origin',body:body?JSON.stringify(body):undefined});
  const result=await response.json();if(!response.ok)throw new Error(result.error??'Request failed');return result;
}
async function refresh(){
  const result=await api('requests');$('requests').replaceChildren();
  for(const row of result.items){
    const article=document.createElement('article'),title=document.createElement('h2');title.textContent=row.reference;article.append(title);
    const c=row.context,dl=document.createElement('dl');
    for(const [label,value] of Object.entries({Operation:c.operation,Network:c.network,Tenant:c.tenantId,'HD wallet':c.hdWalletId,'Child index':c.accountIndex,Source:c.publicKey,Destination:c.toPublicKey,'Amount (lamports)':c.lamports,'Fee ceiling (lamports)':row.max_fee_lamports,'Intent ID':c.intentId,Status:row.status,Reviewers:row.reviewers.join(', ')||'None',Expires:row.expires_at})){
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=String(value);dl.append(dt,dd);
    }article.append(dl);
    if(row.status==='pending'&&Date.parse(row.expires_at)>Date.now()&&!row.reviewers.includes(username)){
      for(const action of ['approve','reject']){const button=document.createElement('button');button.textContent=action==='approve'?(row.reviewers.length?'Approve as second administrator':'Record first administrator review'):'Reject';
        button.onclick=async()=>{button.disabled=true;try{const result=await api('requests/'+encodeURIComponent(row.reference)+'/'+action,{});message('Review saved: '+result.status+'. Resume the same withdrawal key only after approval.');await refresh();}catch(error){message(error.message);}finally{button.disabled=false;}};article.append(button);}
    }$('requests').append(article);
  }if(!result.items.length)message('No Authority requests.');
}
$('login').onsubmit=async event=>{event.preventDefault();const form=new FormData(event.target);try{const result=await api('login',Object.fromEntries(form));csrf=result.csrf;username=result.username;event.target.reset();$('login').hidden=true;$('controls').hidden=false;$('reviewer').textContent='Signed in: '+username;message('Signed in.');await refresh();}catch(error){message(error.message);}};
$('refresh').onclick=()=>refresh().catch(error=>message(error.message));
$('logout').onclick=async()=>{try{await api('logout',{});}finally{csrf='';username='';$('requests').replaceChildren();$('login').hidden=false;$('controls').hidden=true;message('Signed out.');}};
