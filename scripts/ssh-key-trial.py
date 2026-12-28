#!/usr/bin/env python3
"""Limit SSH logins after verifying a second independent key session."""
import os, subprocess, sys
from pathlib import Path

drop = Path('/etc/ssh/sshd_config.d/00-blackchin-key-only.conf')
trial = Path('/run/blackchin-key-only.conf')
timer = 'blackchin-ssh-rollback'
settings = {'PermitRootLogin':'no','PasswordAuthentication':'no','KbdInteractiveAuthentication':'no'}
content = ''.join(f'{key} {value}\n' for key,value in settings.items())

def run(*cmd):
    return subprocess.check_output(cmd,text=True,timeout=20)

def verify():
    run('/usr/sbin/sshd','-t')
    for user in ('blackchin','root'):
        values=dict(line.split(' ',1) for line in run('/usr/sbin/sshd','-T','-C',f'user={user},host=localhost,addr=127.0.0.1').splitlines() if ' ' in line)
        if values.get('pubkeyauthentication')!='yes' or any(values.get(k.lower())!=v for k,v in settings.items()):
            raise SystemExit('Existing SSH rules conflict with key-only access.')

def main(mode):
    if os.geteuid()!=0 or os.getenv('SUDO_USER')!='blackchin':
        raise SystemExit('Use sudo as blackchin.')
    if mode=='--trial':
        run('/usr/sbin/sshd','-t')
        if drop.is_symlink() or drop.exists():raise SystemExit('Existing SSH change preserved.')
        with trial.open('x') as out:out.write(content)
        try:
            drop.symlink_to(trial)
            verify()
            run('systemd-run','--unit='+timer,'--on-active=5min','--collect','/bin/sh','-ec',
                f'test "$(readlink {drop})" = "{trial}" || exit 0; unlink {drop}; unlink {trial}; systemctl reload ssh')
            run('systemctl','reload','ssh')
        except BaseException:
            if drop.is_symlink() and drop.readlink()==trial:drop.unlink()
            trial.unlink(missing_ok=True)
            run('systemctl','reload','ssh')
            raise
        print('Trial active for five minutes. Keep this session open. Test a new key login and sudo before confirming.')
    elif mode=='--confirm':
        run('systemctl','is-active',timer+'.timer')
        if not drop.is_symlink() or drop.readlink()!=trial or trial.read_text()!=content:
            raise SystemExit('No matching trial.')
        verify()
        tmp=drop.with_suffix('.pending')
        with tmp.open('x') as out:out.write(content)
        run('systemctl','stop',timer+'.timer')
        if not drop.is_symlink() or drop.readlink()!=trial:raise SystemExit('Trial expired.')
        tmp.replace(drop)
        trial.unlink(missing_ok=True)
        verify()
        print('Key-only SSH defaults persisted. Root SSH disabled.')
    else: raise SystemExit('Use --trial or --confirm.')
if __name__=='__main__':main(sys.argv[1] if len(sys.argv)==2 else '')
