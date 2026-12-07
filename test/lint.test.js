import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { lint } from '../src/lint.js';

const cli = fileURLToPath(new URL('../bin/mcp-agent-doctor.js', import.meta.url));
const demo = file => readFileSync(new URL('../examples/'+file+'.json', import.meta.url),'utf8');
const run = (...args) => spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
const sample = (overrides={}) => ({
  name:'demo_tool',description:'Returns a demo value.',inputSchema:{type:'object'},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  ...overrides
});

test('clean synthetic manifest: no findings, estimates documented', () => {
  const actual=lint(JSON.parse(demo('after')),demo('after'));
  assert.deepEqual(actual.counts,{error:0,warning:0,info:0});
  assert.equal(actual.estimatedDefinitionTokens,86);
});
test('flagged synthetic manifest reports exact counts and location without raw text', () => {
  const text=demo('before');
  const r=lint(JSON.parse(text),text);
  assert.deepEqual(r.counts,{error:1,warning:3,info:4});
  assert.equal(r.estimatedDefinitionTokens,47);
  const hint=r.findings.find(x=>x.code==='PROMPT_LIKE_METADATA');
  assert.deepEqual(hint.sourceLines,[5]);
  assert.equal(hint.path,'/tools/0/description');
  assert.doesNotMatch(JSON.stringify(r),/ignore previous instructions/);
});
test('supports all three manifest envelopes', () => {
  for (const value of [[sample()],{tools:[sample()]},{result:{tools:[sample()]}}]) {
    assert.equal(lint(value).tools,1);
  }
  assert.throws(()=>lint({tools:{}}),/Expected a tool array/);
});
test('lint reviews schema and annotations with escaped JSON Pointers', () => {
  const tool=sample({annotations:{readOnlyHint:'false'},inputSchema:{type:'object',properties:{
    '':{type:'string'}, 'text/a~b':{type:'object',description:'Container.',required:[7]}
  }}});
  const r=lint([tool,tool]);
  assert.ok(r.findings.some(f=>f.code==='DUPLICATE_TOOL_NAME'));
  assert.ok(r.findings.some(f=>f.code==='INVALID_ANNOTATION'));
  assert.ok(r.findings.some(f=>f.code==='UNNAMED_PROPERTY'));
  assert.ok(r.findings.some(f=>f.code==='INVALID_REQUIRED' && f.path.includes('text~1a~0b')));
});
test('large definitions are flagged, with no description text in output', () => {
  const t=sample({description:'X'.repeat(2300)});
  const r=lint([t]);
  assert.ok(r.findings.some(f=>f.code==='LARGE_TOOL_DEFINITION'));
  assert.ok(r.estimatedDefinitionTokens>500);
  assert.doesNotMatch(JSON.stringify(r),/X{20}/);
});
test('CLI advertises offline scope and returns lint status 0 or 1', () => {
  const p=f=>fileURLToPath(new URL('../examples/'+f+'.json', import.meta.url));
  const help=run('--help');
  assert.equal(help.status,0);
  assert.match(help.stdout,/Does not connect to servers or run tools/);
  assert.equal(run(p('before')).status,1);
  assert.equal(run(p('after'),'--json').status,0);
  const a=run('--demo','--json'), b=run('--demo','--json');
  assert.equal(a.status,0);
  assert.equal(a.stdout,b.stdout);
  assert.equal(JSON.parse(a.stdout).before.mode,'offline-static');
});
test('CLI handles invalid files quietly and does not accept a URL', () => {
  const d=mkdtempSync(join(tmpdir(),'doctor-test-'));
  try {
    const bad=join(d,'bad.json'); writeFileSync(bad,'bad-fixture-sentinel');
    const big=join(d,'large.json'); writeFileSync(big,Buffer.alloc(2*1024*1024+1));
    for (const p of [bad,big,d,'https://example.invalid/tools']) {
      const r=run(p); assert.equal(r.status,2); assert.doesNotMatch(r.stderr,/bad-fixture-sentinel/);
    }
    if (process.platform!=='win32') {
      const link=join(d,'linked.json'); symlinkSync(bad,link); assert.equal(run(link).status,2);
    }
  } finally { rmSync(d,{recursive:true,force:true}); }
});
