#!/usr/bin/env python3
"""Read-only export of tracked public source variants; never reads runtime env files."""
import argparse, base64, hashlib, json, pathlib, subprocess

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--host', required=True)
    parser.add_argument('--identity', required=True)
    parser.add_argument('--output', default='deployment/live-source')
    args=parser.parse_args()
    root=pathlib.Path(__file__).resolve().parents[1]
    names=subprocess.check_output(['git','-c','safe.directory='+root.as_posix(),'ls-files'],cwd=root,text=True).splitlines()
    allowed=[]
    for name in names:
        path=pathlib.PurePosixPath(name)
        if any(part in ('node_modules','.next','build','deployment','.git') for part in path.parts): continue
        if path.name.startswith('.env') or path.suffix not in ('.js','.mjs','.cjs','.ts','.tsx','.jsx','.rs','.toml','.sql','.json','.sh','.py'): continue
        if name.startswith(('src/','services/','scripts/','apps/','nitro/','config/','migrations/','Solana/','PostgreSQL/')) or name in ('package.json','package-lock.json'):
            allowed.append(name)
    hashes={name:hashlib.sha256(subprocess.check_output(['git','-c','safe.directory='+root.as_posix(),'show','HEAD:'+name],cwd=root)).hexdigest() for name in allowed if (root/name).is_file()}
    remote=r"""
import subprocess,pathlib,json,hashlib,base64,datetime,os
expected=EXPECTED
lines=subprocess.check_output(['systemctl','list-units','--all','--type=service','--plain','--no-legend'],text=True)
units=[]; trees={}; blobs={}
for line in lines.splitlines():
    name=line.split()[0]
    if not name.startswith(('blackchin-','walwel-')): continue
    values=dict(x.split('=',1) for x in subprocess.check_output(['systemctl','show',name,'-p','WorkingDirectory','-p','ActiveState'],text=True).splitlines() if '=' in x)
    wd=values.get('WorkingDirectory','')
    entry={'unit':name,'state':values.get('ActiveState'),'workingDirectory':wd}
    if wd:
        directory=pathlib.Path(wd).resolve(); entry['resolvedDirectory']=str(directory)
        key=str(directory)
        if (directory/'app/src').is_dir(): directory=directory/'app'
        if key not in trees:
            files={}
            app='apps/wallet-web/' if '/web-releases/' in key else ('apps/walwel/' if key.endswith('/apps/walwel') else '')
            candidates=dict(expected)
            roots=[directory] if app else [directory/n for n in ('src','services','scripts','apps','nitro','config','migrations','Solana','PostgreSQL') if (directory/n).is_dir()]
            for source_root in roots:
                for current,dirs,names in os.walk(source_root):
                    dirs[:]=[n for n in dirs if n not in ('node_modules','.next','target','.git','test-artifacts','__pycache__','build','data','logs')]
                    for filename in names:
                        file=pathlib.Path(current)/filename
                        if file.suffix not in ('.js','.mjs','.cjs','.ts','.tsx','.jsx','.rs','.sql','.py','.sh'): continue
                        if file.is_symlink(): continue
                        logical=app+file.relative_to(directory).as_posix()
                        if logical not in candidates: candidates[logical]=None
            for logical,expected_hash in candidates.items():
                if app and not logical.startswith(app): continue
                relative=logical[len(app):] if app else logical
                file=directory/relative
                if not file.is_file() or file.is_symlink(): continue
                if not file.resolve().is_relative_to(directory): continue
                data=file.read_bytes()
                if len(data)>4_000_000: continue
                digest=hashlib.sha256(data).hexdigest();files[logical]=digest
                if digest!=expected_hash and digest not in blobs: blobs[digest]=base64.b64encode(data).decode()
            trees[key]=files
    units.append(entry)
print(json.dumps({'capturedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'units':units,'trees':trees,'blobs':blobs}))
""".replace('EXPECTED',repr(hashes))
    result=subprocess.run(['ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-i',args.identity,args.host,'python3 -'],input=remote,text=True,capture_output=True,check=True)
    record=json.loads(result.stdout)
    out=root/args.output;out.mkdir(parents=True,exist_ok=True)
    blobs=record.pop('blobs');(out/'blobs').mkdir(exist_ok=True)
    for digest,encoded in blobs.items():
        data=base64.b64decode(encoded)
        if hashlib.sha256(data).hexdigest()!=digest: raise RuntimeError('Source hash mismatch')
        (out/'blobs'/digest).write_bytes(data)
    record['baselineCommit']=subprocess.check_output(['git','-c','safe.directory='+root.as_posix(),'rev-parse','HEAD'],cwd=root,text=True).strip()
    record['baselineHashes']=hashes
    (out/'manifest.json').write_text(json.dumps(record,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'units':len(record['units']),'runtimeTrees':len(record['trees']),'trackedSourceFiles':len(hashes),'distinctSourceVariants':len(blobs)}))
if __name__=='__main__':main()
