// Read-only deployment diagnostics. Never emit error messages, URLs or credentials.
export async function runCoreProbe(createCoreClient,env,emit=value=>console.log(JSON.stringify(value))){
 const errorCode=error=>typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)?error.code:'PROBE_FAILED';
 const failure=(check,networkId,error)=>emit({check,...(networkId?{networkId}:{}),ok:false,error:errorCode(error),...(Number.isInteger(error?.statusCode)&&error.statusCode>=100&&error.statusCode<=599?{httpStatus:error.statusCode}:{})});
 let core;
 try{
  core=createCoreClient({baseUrl:env.WALWEL_CORE_URL,apiKey:env.WALWEL_CORE_API_KEY});
  const identity=await core.request('GET','/identity');
  if(identity.purpose!=='walwel'||identity.tenantId!==env.WALWEL_TENANT_ID||identity.network!=='mainnet-beta'||identity.remoteCustody!==true)throw {code:'DEDICATED_WALWEL_TENANT_REQUIRED'};
  emit({check:'tenant_identity',ok:true});
 }catch(error){failure('tenant_identity',null,error);return 1;}
 let failures=0;
 for(const [networkId,chain] of [['bsc-mainnet','56'],['ethereum-mainnet','1'],['tron-mainnet','tron-mainnet'],['polygon-mainnet','137']]){
  try{
   const health=await core.request('GET','/networks/'+networkId+'/health');
   const identityValid=health.networkId===networkId&&health.chainId===chain;
   const ok=identityValid&&health.ready===true&&health.executionReady===true;
   emit({check:'network_health',networkId,ok,identityValid,ready:health.ready===true,executionReady:health.executionReady===true});
   if(!ok)failures++;
   const assets=await core.request('GET','/networks/'+networkId+'/assets');
   const catalogOk=Array.isArray(assets.items)&&assets.items.some(row=>row.kind==='native'&&row.enabled===true);
   emit({check:'asset_catalog',networkId,ok:catalogOk});if(!catalogOk)failures++;
  }catch(error){failures++;failure('network_probe',networkId,error);}
 }
 return failures?1:0;
}
