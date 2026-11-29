#!/usr/bin/env node
/** Checks reviewed container packaging and nested verifier staging without application data. */
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,chmod,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {referenceMetadata} from '../lib/vector/runner.ts';
const execute=promisify(execFile);
const appImage=process.env.VECTOR_APP_IMAGE || 'vector-application:local';
const verifierImage=process.env.VECTOR_VERIFIER_IMAGE;
if(!verifierImage || !/^sha256:[a-f0-9]{64}$/.test(verifierImage))throw new Error('Set the immutable VECTOR_VERIFIER_IMAGE used by this checkout.');
const metadata=referenceMetadata(verifierImage);
const scratch=await mkdtemp(join(tmpdir(),'vector-container-check-'));await chmod(scratch,0o777);
const group=(await execute('stat',['-c','%g','/var/run/docker.sock'])).stdout.trim();assert.match(group,/^\d+$/);
const program=`import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {referenceMetadata,runVerification} from './lib/vector/runner.ts';
import {getReferenceBundle} from './lib/pilot-verifier/reference.ts';
const expected=JSON.parse(process.env.VECTOR_EXPECTED_METADATA);
assert.deepEqual(referenceMetadata(process.env.VECTOR_VERIFIER_IMAGE),expected);
assert.equal(existsSync('node_modules/vitest'),false);
const manifest={schemaVersion:1,taskId:'container-packaging-smoke',adapter:{id:expected.id,sourceDigest:expected.sourceDigest,dependencyDigest:expected.dependencyDigest,imageDigest:expected.imageDigest},inputs:{sourceSha256:expected.sourceSha256,sourcePath:expected.sourcePath,baseCommit:expected.baseCommit},environment:{architecture:expected.architecture,seed:0,locale:'C',timezone:'UTC',compiler:expected.compiler},acceptance:{minImprovementPct:0}};
const result=await runVerification({manifest,patch:getReferenceBundle().patch,mode:'container',image:expected.imageDigest});
assert.equal(result.outcome,'passed',result.reason);
console.log(JSON.stringify({passed:true,sourceDigest:expected.sourceDigest,dependencyDigest:expected.dependencyDigest,verifierImage:expected.imageDigest,checks:result.checks.length,metrics:result.metrics.length,runner:'nested restricted container',developmentToolsPruned:true}));`;
try {
 const versions=await execute('docker',['run','--rm',appImage,'pg_dump','--version']);assert.match(versions.stdout,/PostgreSQL\) 16\./);
 const restore=await execute('docker',['run','--rm',appImage,'pg_restore','--version']);assert.match(restore.stdout,/PostgreSQL\) 16\./);
 const result=await execute('docker',['run','--rm','--group-add',group,'--env','NODE_ENV=development','--env',`TMPDIR=${scratch}`,'--env',`VECTOR_VERIFIER_IMAGE=${verifierImage}`,'--env',`VECTOR_EXPECTED_METADATA=${JSON.stringify(metadata)}`,'--mount','type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock','--mount',`type=bind,src=${scratch},dst=${scratch}`,appImage,'node','--no-warnings','--input-type=module','-e',program],{timeout:60000,maxBuffer:1024*1024});
 const report={...JSON.parse(result.stdout.trim()),postgresTools:16,appImage};
 await writeFile(resolve(process.env.VECTOR_CONTAINER_REPORT || '/tmp/vector-container-smoke.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}finally{await rm(scratch,{recursive:true,force:true});}
