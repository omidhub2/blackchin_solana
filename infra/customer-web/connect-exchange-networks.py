#!/usr/bin/env python3
"""Connect existing tenant HDs only. Does not create HDs, children or payments."""
import argparse,fcntl,json,os,re,shutil,subprocess,sys,time,urllib.request
from pathlib import Path
from exchange_networks import load_config,inspect,plan_roots,wallet_owner_roots,permit_unused_owner_mappings

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('source');parser.add_argument('--activate',action='store_true')
    parser.add_argument('--root',action='append',default=[],metavar='NETWORK=EXISTING_HD_ID')
    parser.add_argument('--wallet-owner-email',help='Use existing HDs of this explicitly selected Wallet account; authentication databases remain independent.')
    args=parser.parse_args()
    source=Path(args.source).resolve(strict=True)
    if source.parent!=Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):raise ValueError('Unexpected staging path.')
    if not (source/'apps/exchange-web/.next/BUILD_ID').is_file():raise ValueError('Build the Linux Exchange first.')
    if os.geteuid()!=0:raise ValueError('Run with sudo.')
    lock=open('/run/lock/blackchin-exchange-networks.lock','a')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    overrides={}
    for value in args.root:
        if '=' not in value:raise ValueError('Use --root NETWORK=EXISTING_HD_ID.')
        name,root=value.split('=',1)
        if name in overrides:raise ValueError('Duplicate root override.')
        overrides[name]=root
    config_path=Path('/etc/blackchin-exchange/api.json')
    original=config_path.read_bytes();stat=config_path.stat();config=load_config();report=inspect(config)
    original_report=json.loads(json.dumps(report))
    if args.wallet_owner_email:
        overrides=wallet_owner_roots(config,report,args.wallet_owner_email,overrides)
        permit_unused_owner_mappings(report,overrides)
    selected,unresolved=plan_roots(report,overrides)
    if unresolved:
        print(json.dumps({'needsExistingRootSelection':unresolved},ensure_ascii=False,indent=2))
        raise ValueError('Missing or ambiguous existing HDs. Choose the reported existing HD with --root; no configuration changed. This installer never creates an HD or Child.')
    print(json.dumps({'tenantId':report['tenantId'],'verifiedExistingRoots':selected,'noWalletCreated':True}))
    if not args.activate:
        print('Check completed. Use --activate to update Exchange only.');return
    backend=Path('/opt/blackchin-exchange/current');previous=backend.resolve(strict=True)
    if previous.parent!=Path('/opt/blackchin-exchange/releases'):raise ValueError('Unexpected backend runtime.')
    if shutil.disk_usage('/opt').free<300*1024*1024:raise ValueError('Insufficient free space for a retained runtime update.')
    stamp=time.strftime('networks-%Y%m%d-%H%M%S');target=previous.parent/stamp
    shutil.copytree(previous,target,symlinks=True)
    for name in ['services/exchange/children.mjs','services/exchange/server.mjs','services/exchange/repair-address-scope.mjs','apps/walwel/server/app.mjs']:
        shutil.copy2(source/name,target/name)
    # Authenticate the existing dedicated credential privately; add only Solana address derivation scope.
    payload={'database':report['coreDatabase'],'tenantId':report['tenantId'],'apiKey':config['coreApiKey']}
    result=subprocess.run([shutil.which('runuser') or '/usr/sbin/runuser','-u','postgres','--','/usr/bin/node',str(target/'services/exchange/repair-address-scope.mjs')],input=json.dumps(payload),text=True,capture_output=True,check=True,cwd='/')
    verified=json.loads(result.stdout)
    if verified.get('tenantId')!=report['tenantId'] or not verified.get('solanaChildScope'):raise ValueError('Address permission verification failed.')
    backup=Path('/var/backups/blackchin-exchange')/stamp;backup.mkdir(parents=True,mode=0o700)
    (backup/'api.json').write_bytes(original);os.chmod(backup/'api.json',0o600)
    if config_path.read_bytes()!=original:raise ValueError('Protected configuration changed during inspection; stop.')
    updated={**config,'roots':{**config.get('roots',{}),**selected}}
    temporary=config_path.with_name('api.json.'+stamp)
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,'w') as stream:json.dump(updated,stream)
    os.chown(temporary,stat.st_uid,stat.st_gid);os.chmod(temporary,stat.st_mode&0o777)
    def point(path):
        link=backend.with_name('current.new')
        if link.is_symlink():link.unlink()
        link.symlink_to(path);link.replace(backend)
    try:
        if any(config.get('roots',{}).get(name) and str(config['roots'][name])!=root for name,root in selected.items()):
            # Stop allocation before the final check, so a customer cannot create
            # an address between the unused-root check and configuration swap.
            subprocess.run(['systemctl','stop','blackchin-exchange-api'],check=True)
            permit_unused_owner_mappings(original_report,selected)
        temporary.replace(config_path);point(target)
        subprocess.run(['systemctl','restart','blackchin-exchange-api'],check=True)
        ready=False
        for _ in range(30):
            try:
                with urllib.request.urlopen('http://127.0.0.1:3152/api/exchange/readiness',timeout=5) as response:data=json.load(response)
                if data.get('coreConnected') and all(name in data.get('configuredNetworks',[]) for name in selected):ready=True;break
            except Exception:pass
            time.sleep(1)
        if not ready:raise ValueError('Updated Exchange API did not become ready.')
        subprocess.run(['python3',str(source/'infra/customer-web/update-overview.py'),str(source)],check=True)
    except Exception:
        restore=config_path.with_name('api.json.restore.'+stamp);restore.write_bytes(original)
        os.chown(restore,stat.st_uid,stat.st_gid);os.chmod(restore,stat.st_mode&0o777);restore.replace(config_path)
        point(previous);subprocess.run(['systemctl','restart','blackchin-exchange-api'],check=True)
        raise
    print('Six-network existing-HD connections and Exchange pages active. Existing customer mappings, Wallet, keys and withdrawal policies preserved. No HD, Child, order or payment created.')

if __name__=='__main__':
    try:main()
    except ValueError as error:raise SystemExit(str(error))
    except Exception as error:raise SystemExit('Exchange connection update stopped: '+type(error).__name__+'. No private output or credentials printed.')
