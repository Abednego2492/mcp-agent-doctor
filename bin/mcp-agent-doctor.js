#!/usr/bin/env node
import { constants as fsConstants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { lint } from '../src/lint.js';

const limit = 2 * 1024 * 1024;
const help = `mcp-agent-doctor: offline lint for local MCP tool manifests
Usage:
  mcp-agent-doctor <manifest.json> [--json]
  mcp-agent-doctor --demo [--json]

Reads a local JSON file as data. Does not connect to servers or run tools.
Exit codes: 0 no errors; 1 lint errors; 2 invalid input or usage.`;

async function readLocal(path) {
  const s = await lstat(path);
  if (!s.isFile() || s.size > limit) throw new Error('Choose a regular JSON file of at most 2 MiB.');
  const h = await open(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
  try {
    const st = await h.stat();
    if (!st.isFile() || st.size > limit) throw new Error('Choose a regular JSON file of at most 2 MiB.');
    const buf = Buffer.alloc(limit + 1);
    let total = 0;
    while (total < buf.length) {
      const {bytesRead} = await h.read(buf, total, buf.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > limit) throw new Error('Manifest exceeds 2 MiB.');
    const src = new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,total));
    let parsed;
    try { parsed = JSON.parse(src); } catch { throw new Error('Manifest is not valid JSON.'); }
    // JSON nesting can otherwise incur recursion in estimate calculation.
    const pending = [[parsed,0]];
    while (pending.length) {
      const [v,n] = pending.pop();
      if (n>80) throw new Error('Manifest nesting exceeds 80 levels.');
      if (v && typeof v==='object') for (const child of Object.values(v)) pending.push([child,n+1]);
    }
    return lint(parsed,src);
  } finally { await h.close(); }
}
function summarize(r) {
  console.log(`${r.tools} tool(s) | ${r.counts.error} error(s), ${r.counts.warning} warning(s), ${r.counts.info} info`);
  console.log(`Approximate definition budget: ${r.estimatedDefinitionTokens} tokens (UTF-8 bytes / 4)`);
  for(const f of r.findings) {
    // Report locations, never the matching text. Escape terminal controls/bidi in user-authored keys.
    const safePath = JSON.stringify(f.path).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
    console.log(`${f.severity.toUpperCase()} ${f.code} ${safePath}${f.sourceLines?.length ? ' (JSON line '+f.sourceLines.join(', ')+')' : ''}: ${f.message}`);
  }
}
try {
  const args = process.argv.slice(2);
  if (args.includes('--help') || !args.length) { console.log(help); }
  else {
    const asJson = args.includes('--json');
    const positional = args.filter(a=>a!=='--json');
    if (positional.length!==1 || (positional[0].startsWith('-') && positional[0]!=='--demo')) {
      throw new Error('Expected one local JSON path or --demo. Run --help for usage.');
    }
    const demo = positional[0] === '--demo';
    const files = demo ? ['before.json','after.json'].map(n=>fileURLToPath(new URL('../examples/'+n, import.meta.url))) : positional;
    const results = await Promise.all(files.map(readLocal));
    if (asJson) console.log(JSON.stringify(demo ? {before:results[0],after:results[1]} : results[0],null,2)
      .replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));
    else results.forEach((r,i)=>{if(demo) console.log(i===0?'Synthetic demo: before':'Synthetic demo: after');summarize(r);});
    if (!demo && results[0].counts.error) process.exitCode=1;
  }
} catch (e) {
  // Do not echo OS errors, input fragments, or absolute paths.
  const checkedError = !e.code && e instanceof Error ? e.message : 'Could not read that local JSON file.';
  console.error(checkedError);
  process.exitCode=2;
}
