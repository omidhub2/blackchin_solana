"""Guarded Walwel user-MFA integration. No provisioning or policy mutation."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import shutil
import subprocess
import tempfile

PROOF='src/infrastructure/security/walwel-transfer-proof.js'
PRIVATE='blackchin-dashboard-authority-review'
CORE='blackchin-api'


def prepare_adapter(previous,commit,unit,content,replace):
    # A scanner-only upgrade can change the immutable base between attempts.
    # Keep the earlier prepared adapter; never resume it over a newer runtime.
    base_id=hashlib.sha256(str(previous).encode()).hexdigest()[:16]
    legacy=previous.parent/(commit+'-walwel-'+unit.replace('@','-'))
    target=legacy.with_name(legacy.name+'-'+base_id)
    if legacy.exists() or legacy.is_symlink():
        if legacy.is_symlink() or legacy.stat().st_uid!=0 or legacy.stat().st_mode&0o022:
            raise RuntimeError('Unsafe prepared core adapter: '+unit)
        if (legacy/'WALWEL_CORE_BASE').read_text().strip()==str(previous):target=legacy
    if target.exists() or target.is_symlink():
        if target.is_symlink() or target.stat().st_uid!=0 or target.stat().st_mode&0o022 or (target/'WALWEL_CORE_BASE').read_text().strip()!=str(previous) or any((target/name).read_bytes()!=data for name,data in content.items()):
            raise RuntimeError('Prepared core adapter mismatch: '+unit)
    else:
        with tempfile.TemporaryDirectory(prefix='.walwel-core-',dir=previous.parent) as temp:
            stage=Path(temp)/'release'
            shutil.copytree(previous,stage,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
            for name,data in content.items():replace(stage/name,data)
            replace(stage/'WALWEL_CORE_BASE',(str(previous)+'\n').encode())
            stage.chmod(0o755);stage.rename(target)
    return target


def patch_engine(source):
    # Apply only these exact edits to each running engine; retain its existing
    # policy mode, scanner, token and reconciliation implementation.
    def once(old,new):
        nonlocal source
        if source.count(old)!=1:raise RuntimeError('Running engine does not match the reviewed patch.')
        source=source.replace(old,new)
    source="import {walwelTransferFeeCeiling} from '../../src/infrastructure/security/walwel-transfer-proof.js';\n"+source
    once("if (!destination) throw fail('DESTINATION_NOT_APPROVED');", "if (!destination && requester?.purpose!=='walwel') throw fail('DESTINATION_NOT_APPROVED');")
    # The original BSC runtime declares a per-asset const; newer engines use let.
    source=source.replace("const policy = (await client.query('SELECT * FROM evm_policies", "let policy = (await client.query('SELECT * FROM evm_policies")
    once("const withdrawalId = randomUUID(), expiresAt = now() + 900000;", """if(requester?.purpose==='walwel') {
          const ceiling=walwelTransferFeeCeiling(requester.walwelProof);
          if(BigInt(estimate.maxFeeAtomic)>BigInt(ceiling))throw fail('WALWEL_FEE_REVIEW_REQUIRED');
          policy={...policy,max_fee:(BigInt(policy.max_fee)<BigInt(ceiling)?String(policy.max_fee):ceiling)};
        }
        const withdrawalId = randomUUID(), expiresAt = now() + 900000;""")
    once('accountIndex: Number(owned.account_index), from: owned.address, to, asset: selected, amountAtomic: atomic,', "accountIndex: Number(owned.account_index), from: owned.address, to, asset: selected, amountAtomic: atomic,\n          ...(requester?.purpose==='walwel'?{accountId:owned.id,idempotencyKey:key}:{}),")
    if 'if (!destinationActive) continue;' in source:
        once('if (!destinationActive) continue;', "if (!destinationActive && !(context.requester?.purpose==='walwel' && grant.walwelAuthorized===true)) continue;")
    once("return { ...publicWithdrawal(row), requiresAuthorityApproval: true };", "return { ...publicWithdrawal(row), requiresAuthorityApproval: requester?.purpose!=='walwel' };")
    return source


class CoreIntegration:
    def __init__(self,overlay,commit,tenant_id,replace,backup):
        self.replace=replace;self.backup=backup;self.targets={};self.drops={};self.original={};self.changed=False
        baseline=json.loads((overlay/'infra/walwel/multichain-host-baseline.json').read_text())
        for unit,files in baseline.items():
            previous=Path(subprocess.check_output(['systemctl','show',unit,'--value','-p','WorkingDirectory'],text=True).strip()).resolve(strict=True)
            if previous.parent not in [Path('/opt/blackchin-production/releases'),Path('/opt/blackchin-evm/releases'),Path('/opt/blackchin-tron/releases')] or previous.stat().st_uid!=0 or previous.stat().st_mode&0o022:raise RuntimeError('Unexpected running core release.')
            for name,expected in files.items():
                if hashlib.sha256((previous/name).read_bytes()).hexdigest()!=expected:raise RuntimeError('Core source changed since review: '+unit+' / '+name)
            units=[unit]
            if unit.startswith('blackchin-evm-api@'):units.append(unit.replace('-api@','-worker@'))
            if unit=='blackchin-tron-api':units.append('blackchin-tron-worker')
            for peer in units:
                if subprocess.check_output(['systemctl','show',peer,'--value','-p','WorkingDirectory'],text=True).strip()!=str(previous):raise RuntimeError('API/worker source mismatch.')
                subprocess.run(['systemctl','is-active','--quiet',peer],check=True)
                drop=Path('/etc/systemd/system')/(peer+'.service.d/zzzzzz-walwel-user-mfa.conf')
                if drop.exists() or drop.is_symlink():raise RuntimeError('Existing Walwel core override preserved.')
                self.drops[peer]=drop
            def replacements():
                result={PROOF:(overlay/PROOF).read_bytes()}
                for name in files:
                    result[name]=(patch_engine((previous/name).read_text()).encode() if name.endswith('/engine.mjs') else (overlay/name).read_bytes())
                return result
            content=replacements()
            target=prepare_adapter(previous,commit,unit,content,replace)
            for peer in units:self.targets[peer]=target
        # Reuse the same dedicated Walwel key, with a different protocol domain.
        proof=Path('/etc/walwel/authority-proof.key');info=proof.lstat()
        if proof.is_symlink() or info.st_uid!=pwd.getpwnam('walwel-api').pw_uid or info.st_mode&0o077:raise RuntimeError('Unexpected Walwel proof key permissions.')
        self.key=proof.read_bytes()
        import re
        if not re.fullmatch(rb'[a-f0-9]{64}\n?',self.key):raise RuntimeError('Invalid Walwel proof key format.')
        self.key_path=Path('/etc/blackchin-authority-review/walwel-transfer.key')
        if self.key_path.exists() or self.key_path.is_symlink():raise RuntimeError('Existing transfer key preserved.')
        self.registries={}
        for family,ids in [('evm',{'bsc-mainnet','ethereum-mainnet','polygon-mainnet'}),('tron',{'tron-mainnet'})]:
            path=Path('/etc/blackchin-'+family+'/review.json');stat=path.lstat()
            if path.is_symlink() or stat.st_uid!=0 or stat.st_mode&0o007:raise RuntimeError('Unsafe private review registry.')
            original=path.read_bytes();data=json.loads(original)
            if {r['networkId'] for r in data['networks']}!=ids:raise RuntimeError('Expected only the existing Mainnet review entries.')
            for entry in data['networks']:
                if entry.get('autoTenantSetup') is not True or not entry.get('authorizationKeyFile'):raise RuntimeError('Fresh tenant authorization is required.')
                entry.update(walwelTransferTenantId=str(tenant_id),walwelTransferProofKeyFile=str(self.key_path))
            self.original[path]=(original,stat.st_mode&0o777,stat.st_gid)
            self.registries[path]=(json.dumps(data,indent=2)+'\n').encode()
        self.units=list(self.targets)

    def activate(self):
        self.changed=True
        for index,(path,(data,mode,gid)) in enumerate(self.original.items()):self.replace(self.backup/('core-registry-'+str(index)+'.json'),data,0o600)
        subprocess.run(['systemctl','stop',*self.units],check=True,timeout=90)
        self.replace(self.key_path,self.key,0o640,pwd.getpwnam('blackchin-authority-review').pw_gid)
        for path,data in self.registries.items():
            _,mode,gid=self.original[path];self.replace(path,data,mode,gid)
        for unit,target in self.targets.items():self.replace(self.drops[unit],('[Service]\nWorkingDirectory='+str(target)+'\n').encode())
        subprocess.run(['systemctl','daemon-reload'],check=True)
        subprocess.run(['systemctl','start',CORE,PRIVATE,*[u for u in self.units if u not in [CORE,PRIVATE]]],check=True,timeout=90)

    def rollback(self):
        if not self.changed:return
        for path,(data,mode,gid) in self.original.items():self.replace(path,data,mode,gid)
        for path in self.drops.values():path.unlink(missing_ok=True)
        self.key_path.unlink(missing_ok=True)
        subprocess.run(['systemctl','daemon-reload'],check=True)
        subprocess.run(['systemctl','restart',*self.units],check=True,timeout=90)

    def verify(self):
        for unit,target in self.targets.items():
            actual=subprocess.check_output(['systemctl','show',unit,'--value','-p','WorkingDirectory'],text=True).strip()
            if actual!=str(target):raise RuntimeError('A later service override superseded the reviewed adapter.')
        # Authenticated health probes from the private review service identity.
        code="""import {readFileSync} from 'node:fs';
const root=process.cwd();
for(const family of ['evm','tron']){
 const {privateClient}=await import(root+'/services/'+family+'/transport.mjs');
 const registry=JSON.parse(readFileSync('/etc/blackchin-'+family+'/review.json','utf8'));
 for(const c of registry.networks){
  const call=privateClient({networkId:c.networkId,key:readFileSync(c.transportKeyFile,'utf8').trim(),audience:'authority',url:'http://127.0.0.1:'+c.port+'/'});
  const result=await call('/health',{});if(result.ready!==true||result.walwelUserMfa!==true)throw Error('Walwel private authorization unavailable');
 }
}
console.log('Four private Walwel user-MFA adapters verified. Corporate approval paths preserved.');
"""
        return subprocess.run(['runuser','-u','blackchin-authority-review','--','/usr/bin/node','--input-type=module','-e',code],cwd=self.targets[PRIVATE],capture_output=True,text=True,check=True,timeout=45).stdout.strip()
