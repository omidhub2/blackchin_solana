#!/usr/bin/env python3
"""Reconstruct one recorded public source tree into a new directory; never deploys."""
import argparse, hashlib, json, pathlib, subprocess

def main():
 p=argparse.ArgumentParser();p.add_argument('--tree',required=True);p.add_argument('--output',required=True);a=p.parse_args()
 root=pathlib.Path(__file__).resolve().parents[1];directory=root/'deployment/live-source'
 manifest=json.loads((directory/'manifest.json').read_text(encoding='utf-8'))
 files=manifest['trees'].get(a.tree)
 if files is None: p.error('Unknown tree; see manifest.json')
 out=pathlib.Path(a.output).resolve()
 if out.exists(): p.error('Output must not exist')
 # Read and validate everything before creating output.
 contents={}
 for name,digest in files.items():
  relative=pathlib.PurePosixPath(name)
  if relative.is_absolute() or '..' in relative.parts or not digest.isalnum(): raise ValueError('Unsafe manifest path')
  blob=directory/'blobs'/digest
  data=blob.read_bytes() if blob.is_file() else subprocess.check_output(['git','-c','safe.directory='+root.as_posix(),'show',manifest['baselineCommit']+':'+name],cwd=root)
  if hashlib.sha256(data).hexdigest()!=digest: raise ValueError('Source hash mismatch: '+name)
  contents[name]=data
 out.mkdir(parents=True)
 for name,data in contents.items():
  target=out/name;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(data)
 print(str(len(contents))+' public source files reconstructed. No dependencies, credentials or binaries installed.')
if __name__=='__main__':main()
