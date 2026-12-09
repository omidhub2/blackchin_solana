/** Root-only role update for an existing independent reviewer configuration. */
import { lstatSync, readFileSync, writeFileSync, chownSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const path='/etc/blackchin-authority-review/users.json';
const username=process.argv[2];
if(process.platform!=='linux'||process.getuid()!==0||!username)throw new Error('Run as root: node scripts/designate-second-approver.mjs ADMIN2_USERNAME');
const stat=lstatSync(path);
if(!stat.isFile()||stat.size>65536||(stat.mode&0o077)!==0)throw new Error('Reviewer configuration must be a private regular file');
const users=JSON.parse(readFileSync(path,'utf8'));
if(!Array.isArray(users)||users.length<2||users.filter(user=>user.username===username).length!==1)throw new Error('Select one existing reviewer username');
const updated=users.map(user=>({...user,role:user.username===username?'second_approver':'viewer'}));
const temporary=path+'.'+randomUUID()+'.tmp';
writeFileSync(temporary,JSON.stringify(updated),{encoding:'utf8',mode:0o600,flag:'wx'});
chownSync(temporary,stat.uid,stat.gid);
renameSync(temporary,path);
console.log('Designated second approver:',JSON.stringify(username));
console.log('Restart blackchin-authority-review to invalidate existing sessions and apply the role. Passwords and MFA seeds were preserved.');
