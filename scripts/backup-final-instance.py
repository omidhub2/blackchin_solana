#!/usr/bin/env python3
"""Encrypted same-architecture migration backup. Plan by default; needs maintenance."""
import argparse, json, os, pathlib, shutil, subprocess, tempfile

def run(*args, **kw): return subprocess.run(args,check=True,**kw)
def main():
    p=argparse.ArgumentParser()
    p.add_argument('--recipient',required=True,help='age public recipient; never a private identity')
    p.add_argument('--output',required=True)
    p.add_argument('--maintenance',action='store_true')
    a=p.parse_args()
    if os.geteuid()!=0: p.error('Run as root')
    for tool in ('age','tar','systemctl','runuser','pg_dumpall'):
        if not shutil.which(tool): p.error('Missing '+tool)
    if not a.recipient.startswith('age1'): p.error('Use an age public recipient')
    output=pathlib.Path(a.output).resolve()
    if output.exists(): p.error('Output already exists; preserve it')
    if any(output.is_relative_to(pathlib.Path('/'+name)) for name in ('etc','opt','var/lib/vault','var/lib/hashicorp/vault','var/log/vault')): p.error('Output must be outside archived trees')
    units=[]
    for line in subprocess.check_output(['systemctl','list-units','--type=service','--state=running','--plain','--no-legend'],text=True).splitlines():
        name=line.split()[0]
        if name.startswith(('blackchin-','walwel-')) or name=='vault.service': units.append(name)
    paths=['etc','opt']
    for name in ('var/lib/vault','var/lib/hashicorp/vault','var/log/vault'):
        if pathlib.Path('/'+name).exists(): paths.append(name)
    print(json.dumps({'servicesToPause':units,'paths':paths,'postgres':'all local databases and roles','encrypted':True,'maintenance':a.maintenance}))
    if not a.maintenance: return
    if not units: raise RuntimeError('No application services discovered')
    # Full /opt includes historical releases still referenced by live units and /opt/vault/data.
    # Verify the active Vault storage path is included before executing this command.
    old_umask=os.umask(0o077)
    try:
        with tempfile.TemporaryDirectory(prefix='blackchin-private-',dir='/var/tmp') as temporary:
            work=pathlib.Path(temporary)
            (work/'active-units.json').write_text(json.dumps(units),encoding='utf-8')
            (work/'host.json').write_text(json.dumps({'architecture':os.uname().machine}),encoding='utf-8')
            try:
                run('systemctl','stop',*units)
                with (work/'postgres.sql').open('wb') as stream:
                    run('runuser','-u','postgres','--','pg_dumpall','--clean','--if-exists',stdout=stream)
                fd=os.open(output,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
                try:
                    with os.fdopen(fd,'wb') as encrypted:
                        tar=subprocess.Popen(['tar','--acls','--xattrs','--numeric-owner','-czf','-','-C','/',*paths,'-C',temporary,'.'],stdout=subprocess.PIPE)
                        try:
                            age=subprocess.run(['age','-r',a.recipient],stdin=tar.stdout,stdout=encrypted)
                            tar.stdout.close()
                            if tar.wait()!=0 or age.returncode!=0: raise RuntimeError('Encrypted backup failed; incomplete output retained')
                        finally:
                            if tar.poll() is None: tar.kill();tar.wait()
                except BaseException: raise
            finally:
                if 'vault.service' in units:
                    run('systemctl','start','vault.service')
                    print('Vault restarted; unseal with existing shares if required. Application services remain stopped.')
                    print('After Vault and Agents are ready, start the services in active-units.json in dependency order.')
                else:
                    run('systemctl','start',*units)
    finally: os.umask(old_umask)
    print('Encrypted backup complete. Verify decryption and restore on an isolated target before cutover.')
if __name__=='__main__':main()
