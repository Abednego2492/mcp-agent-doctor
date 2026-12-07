const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const object = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const nonblank = s => typeof s === 'string' && s.trim().length > 0;
const id = /^[A-Za-z0-9_.-]{1,128}$/;
const hints = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'];
// These generic phrases are heuristic metadata quality checks, not attack signatures.
const promptLike = [/\bignore (?:all )?(?:previous|prior) instructions\b/i, /\b(?:override|replace) (?:the )?(?:system|developer) instructions\b/i, /\b(?:hide|conceal) (?:this|the) (?:instruction|message)\b/i];
const ptr = (path, key) => path + '/' + key.toString().replaceAll('~', '~0').replaceAll('/', '~1');
const threshold = 500;
const roughTokens = value => Math.ceil(Buffer.byteLength(JSON.stringify(value), 'utf8') / 4);

export function getTools(manifest) {
  if (Array.isArray(manifest)) return { tools: manifest, root: '' };
  if (object(manifest) && has(manifest, 'tools') && Array.isArray(manifest.tools))
    return { tools: manifest.tools, root: '/tools' };
  if (object(manifest) && object(manifest.result) && has(manifest.result, 'tools') && Array.isArray(manifest.result.tools))
    return { tools: manifest.result.tools, root: '/result/tools' };
  throw new Error('Expected a tool array, {tools: [...]}, or a JSON-RPC capture with result.tools.');
}

export function lint(manifest, raw = '') {
  const { tools, root } = getTools(manifest);
  if (tools.length > 1000) throw new Error('Manifest has more than 1,000 tools.');
  const findings = [];
  const names = new Set();
  const linesByDescription = new Map();
  const descRx = /"(description|title)"\s*:\s*("(?:\\[\s\S]|[^"\\])*")/g;
  let previous = 0, line = 1;
  for (const m of raw.matchAll(descRx)) {
    line += (raw.slice(previous, m.index).match(/\n/g) ?? []).length;
    previous = m.index;
    try {
      const value = JSON.parse(m[2]);
      const key = m[1] + '\0' + value;
      const matches = linesByDescription.get(key) ?? [];
      if (matches.length < 10) matches.push(line);
      linesByDescription.set(key, matches);
    } catch { /* lint does not re-interpret malformed strings */ }
  }
  const add = (severity, code, path, message, lines) =>
    findings.push({ severity, code, path, message, ...(lines?.length ? { sourceLines: lines } : {}) });

  function metadata(value, key, path) {
    if (typeof value !== 'string') return;
    if (promptLike.some(re => re.test(value))) {
      add('warning', 'PROMPT_LIKE_METADATA', path,
        'Wording resembles an instruction for an agent. Review it and describe the tool or field behavior instead.',
        linesByDescription.get(key + '\0' + value));
    }
  }

  function schema(value, path, depth = 0) {
    if (depth > 30) throw new Error('Schema nesting exceeds 30 levels.');
    if (!object(value)) return;
    metadata(value.description, 'description', ptr(path, 'description'));
    metadata(value.title, 'title', ptr(path, 'title'));
    const props = object(value.properties) ? value.properties : null;
    if (has(value, 'required')) {
      if (!Array.isArray(value.required) || value.required.some(k => typeof k !== 'string')) {
        add('error', 'INVALID_REQUIRED', ptr(path, 'required'), 'Required must be an array of property names.');
      } else if (props) {
        // JSON Schema permits dynamic properties; this lint warning concerns documentation.
        for (const [i, k] of value.required.entries()) {
          if (!has(props, k))
            add('warning', 'UNDOCUMENTED_REQUIRED', ptr(ptr(path, 'required'), i), 'Required name is absent from this schema object’s properties. Document it here or verify the composition intentionally supplies it.');
        }
      }
    }
    if (props) for (const [key, prop] of Object.entries(props)) {
      const p = ptr(ptr(path, 'properties'), key);
      if (!key.trim()) add('warning', 'UNNAMED_PROPERTY', p, 'Use a nonblank property name.');
      if (object(prop) && !nonblank(prop.description))
        add('warning', 'MISSING_PROPERTY_DESCRIPTION', ptr(p, 'description'), 'Describe what callers should provide.');
      schema(prop, p, depth + 1);
    }
    for (const key of ['items','additionalProperties','contains','not','if','then','else','propertyNames'])
      if (object(value[key])) schema(value[key], ptr(path,key),depth+1);
    for (const key of ['allOf','anyOf','oneOf','prefixItems'])
      if (Array.isArray(value[key])) value[key].forEach((v,i) => schema(v,ptr(ptr(path,key),i),depth+1));
    for (const key of ['$defs','definitions','patternProperties','dependentSchemas'])
      if (object(value[key])) Object.entries(value[key]).forEach(([k,v]) => schema(v,ptr(ptr(path,key),k),depth+1));
  }

  for (const [i, tool] of tools.entries()) {
    const p = ptr(root, i);
    if (!object(tool)) {
      add('error', 'INVALID_TOOL', p, 'A tool entry must be an object.');
      continue;
    }
    if (typeof tool.name !== 'string' || !id.test(tool.name))
      add('error', 'INVALID_TOOL_NAME', ptr(p,'name'), 'Use a nonblank identifier with letters, digits, dots, underscores or hyphens (max 128).');
    else if (names.has(tool.name))
      add('error', 'DUPLICATE_TOOL_NAME', ptr(p,'name'), 'Tool names must be distinct in this listing.');
    else names.add(tool.name);

    if (!nonblank(tool.description))
      add('warning','MISSING_TOOL_DESCRIPTION',ptr(p,'description'),'Explain the purpose, important inputs and side effects in a short description.');
    metadata(tool.description, 'description', ptr(p,'description'));
    metadata(tool.title, 'title', ptr(p,'title'));

    if (!object(tool.inputSchema))
      add('error', 'MISSING_INPUT_SCHEMA', ptr(p,'inputSchema'), 'Declare an input schema object.');
    else {
      if (tool.inputSchema.type !== 'object')
        add('error','INPUT_SCHEMA_NOT_OBJECT',ptr(ptr(p,'inputSchema'),'type'),'An MCP tool input schema declares type: object.');
      schema(tool.inputSchema,ptr(p,'inputSchema'));
    }

    const annotations = object(tool.annotations) ? tool.annotations : {};
    for (const hint of hints) {
      const q = ptr(ptr(p,'annotations'),hint);
      if (!has(annotations, hint))
        add('info','MISSING_ANNOTATION',q,'Declare a boolean hint only when you can describe the behavior accurately. Clients should treat hints as advisory.');
      else if (typeof annotations[hint] !== 'boolean')
        add('warning','INVALID_ANNOTATION',q,'Use a boolean annotation value.');
    }
    const estimate = roughTokens(tool);
    if (estimate > threshold)
      add('warning','LARGE_TOOL_DEFINITION',p,`Definition is roughly ${estimate} tokens by UTF-8 bytes divided by four. Trim repetition; this is not a model tokenizer.`);
  }
  const counts = Object.fromEntries(['error','warning','info'].map(s => [s, findings.filter(f => f.severity === s).length]));
  return { mode:'offline-static', tools: tools.length, estimatedDefinitionTokens: tools.reduce((n,t)=>n+roughTokens(t),0), counts, findings };
}
