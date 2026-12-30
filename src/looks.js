// Decides whether a piece of Luau only looks, so that people need not approve it. Whatever is not fully understood
// counts as changing the place. This is a filter against clutter, not a lock: code that passes still goes on record,
// and whoever may not change the place cannot run code in it at all.
const LEX = /--\[(=*)\[[\s\S]*?\]\1\]|--[^\r\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|[A-Za-z_]\w*|0[xXbB][\da-fA-F_]+|\d[\d_]*(?:\.(?!\.)[\d_]*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\.\.\.|\.\.=|\/\/=|\.\.|\/\/|::|->|[=~<>+\-*/%^]=|[^\s]/g;
const list = s => new Set(s.split(' '));
const KEYS = list('and break continue do else elseif end false for function if in local nil not or repeat return then true until while');
const PLAIN = list('print warn tostring tonumber type typeof ipairs pairs next select unpack assert error rawget rawequal rawlen');
const LIBS = list('math string table utf8 bit32 os Vector3 Vector2 CFrame Color3 UDim2 UDim BrickColor Region3 RaycastParams OverlapParams NumberRange Ray');
const FIXED = new Set([...PLAIN, ...LIBS, ...list('pcall task game workspace Enum script _G shared')]);
const READS = /^((Get|Find|Is|To|PointTo|VectorTo)[A-Z]\w*|Get|HasTag|JSONDecode|UrlEncode|GenerateGUID|ReadVoxels|ReadVoxelChannels|Shapecast|WorldToViewportPoint|WorldToScreenPoint|WaitForChild|QueryDescendants|Raycast|Blockcast|Spherecast|JSONEncode|Inverse|Lerp|Dot|Cross|Angle|FuzzyEq|format|sub|lower|upper|len|gsub|gmatch|match|find|rep|split|byte|reverse)$/;
const NOT_READS = /Async|^GetObjects|^GetFree(Models|Decals)$/;
// Globals that run or change something. Even a local of that name is refused, because scopes are not followed here.
const NEVER = list('require loadstring getfenv setfenv getmetatable setmetatable rawset newproxy collectgarbage xpcall ypcall coroutine debug Instance plugin PluginManager DebuggerManager UserSettings delay Delay spawn Spawn');
// `text {value} text` with simple values: no nested braces, backticks or escapes in them.
const HOLES = /^`(?:\\[^zu\n]|[^`\\{\n]|\{(?!\s*\})(?:(?!--)[^`"'{}\\\n]|"[^"\\\n{}`]*")+\})*`$/;
const PROPS = list('Settings Scale ScaleType FillColor FillTransparency FillDirection PivotOffset MoveDirection BreakJointsOnDeath ClearTextOnFocus LoadCharacterAppearance');
const CONSTANT = /^(pi|huge|zero|one|identity|[xyz]Axis|charpattern)$/, VALUE = list('= == ~= < <= >= + - * / // % ^ .. ( { [ , return and or not in until while if elseif # += -= *= /= //= %= ^= ..='), MANY = list('unpack select assert next pcall');
const CHANGING = /^(Destroy|Remove|Clear|Clone|Set|Fill|Write|Move|Pivot|Scale|Translate|Add|Insert|Load|Apply|Fire|Invoke|Undo|Redo|Break|Make)/;
const SETS = list('= += -= *= /= %= ^= ..= //='), isName = t => /^[A-Za-z_]/.test(t || '') && !KEYS.has(t), STR = '""';

export function onlyLooks(code) {
  code = String(code).replace(/\r\n/g, '\n'); if (/[\0-\x08\x0b-\x1f\x7f]/.test(code)) return false; // Luau ends lines at places the patterns here would not
  const T = [], read = text => { for (const m of text.matchAll(LEX)) { const t = m[0]; if (t.startsWith('--')) continue;
    if (t[0] === '`' && t.includes('{')) { if (!HOLES.test(t)) return false; T.push('(', STR); for (const h of t.matchAll(/\\.|\{([^}]*)\}/g)) if (h[1] !== undefined) { T.push('..', '('); if (!read(h[1])) return false; T.push(')'); } T.push(')'); continue; }
    if ((/^["'`]/.test(t) && (t.length < 2 || /\\z/.test(t))) || !/^([\w"'`]|[-+*/%^#=<>~.,:;()[\]{}|?&])/.test(t)) return false; T.push(/^(["'`]|\[=*\[)/.test(t) && t.length > 1 ? STR : t); } return true; }; if (!read(code)) return false;
  const defined = new Set(), bound = new Map(), done = new Set(), open = [], pair = new Map(), bind = (n, how) => bound.set(n, [...(bound.get(n) || []), how]);
  T.forEach((t, i) => { if ('([{'.includes(t)) open.push(i); else if (')]}'.includes(t)) { const o = open.pop(); pair.set(i, o); pair.set(o, i); } }); if (open.length || [...pair.values()].includes(undefined)) return false;
  // Where each function ends. An `if` used as a value has no `end` of its own.
  const ends = new Map(), up = []; let value = false;
  for (let i = 0; i < T.length; i++) {
    const t = T[i], p = T[i - 1], top = up.at(-1)?.[0];
    if (t === 'if') up.push([VALUE.has(p) || (p === 'then' && top === 'value') || (p === 'else' && value) ? 'value' : 'if', i]); else if (['function', 'do', 'repeat'].includes(t)) up.push([t, i]);
    else if (t === 'else') { value = top === 'value'; if (value) up.pop(); } else if (t === 'end' || t === 'until') { if (!top || top === 'value' || (t === 'until') !== (top === 'repeat')) return false; const o = up.pop(); if (top === 'function') ends.set(o[1], i); }
  }
  if (up.length) return false;
  const stops = t => t === undefined || t === ';' || (/^[A-Za-z_]/.test(t) && t !== 'and' && t !== 'or'); // the expression before this token is over
  const caller = i => T[pair.get(i) - 1]; // whose argument list ends here
  // Names after `local`, `for` and in parameter lists, with simple types. Gives the position after them, or -1.
  const names = (i, how) => { for (;;) { if (T[i] === '...') return i + 1; if (!isName(T[i])) return -1; const n = T[i++]; bind(n, how); if (T[i] === ':') { i++; if (!isName(T[i])) return -1; i++; if (T[i] === '.' && isName(T[i + 1])) i += 2; if (T[i] === '?') i++; } if (T[i] !== ',') return i; i++; } };
  for (let i = 0; i < T.length; i++) {
    if (T[i] === 'local' && isName(T[i + 1]) && T[i + 2] === '=' && T[i + 3] === 'function' && stops(T[ends.get(i + 3) + 1])) { defined.add(T[i + 1]); done.add(i + 2); }
    else if (T[i] === 'function') { if (isName(T[i + 1]) && T[i - 1] !== 'local') return false; // a global
      let j = i + 1; if (isName(T[j])) { defined.add(T[j]); j++; } if (T[j] !== '(') return false; if (T[j + 1] !== ')' && T[names(j + 1, 'other')] !== ')') return false; }
    else if (T[i] === 'local' && T[i + 1] !== 'function') { const one = T[i + 2] === '=' && ((T[i + 3] === '{' && stops(T[pair.get(i + 3) + 1])) || (/^(Raycast|Overlap)Params$/.test(T[i + 3]) && T[i + 5] === 'new' && T[i + 7] === ')' && stops(T[i + 8]))); const j = names(i + 1, one ? 'table' : 'other'); if (j < 0) return false; if (T[j] === '=') done.add(j); }
    else if (T[i] === 'for') {
      const j = names(i + 1, 'other'); if (j < 0 || !['=', 'in'].includes(T[j])) return false; done.add(j);
      // `for x in f, y` calls f(y) without a call in sight.
      if (T[j] === 'in' && T[j + 1] !== 'next') for (let k = j + 1; k < T.length && T[k] !== 'do'; k++) { if (pair.get(k) > k) k = pair.get(k); else if (T[k] === ',') return false; }
      if (T[j] === 'in' && T[j + 1] === 'next' && T[j + 2] !== ',') return false;
    }
  }
  const mine = n => bound.get(n)?.every(h => h === 'table') && !['Game', 'Workspace'].includes(n);
  for (let i = 0; i < T.length; i++) if (SETS.has(T[i]) && !done.has(i)) {
    const inside = [...pair].filter(([a, b]) => a < i && b > i && T[a] === '{').map(([a]) => a).at(-1), at = i - 1, from = T[at] === ']' ? pair.get(at) : at, before = T[from - 1];
    // A field in a table constructor. With a function in the same braces it could be a statement, so that is not trusted.
    if (T[i] === '=' && inside !== undefined && ['{', ',', ';'].includes(before) && (T[at] === ']' || isName(T[at])) && !T.slice(inside, pair.get(inside)).includes('function')) continue;
    // One step into a table this code made itself.
    const base = T[at] === ']' ? from - 1 : T[at - 1] === '.' ? at - 2 : -1; if (base >= 0) { if (isName(T[base]) && mine(T[base]) && !['.', ':', ',', '::'].includes(T[base - 1])) continue; return false; }
    for (let j = at; ; j -= 2) { if (!isName(T[j]) || !bound.has(T[j]) || T.indexOf(T[j]) === j || ['.', ':', '::'].includes(T[j - 1])) return false; bind(T[j], 'other'); if (T[j - 1] !== ',') break; }
  }
  for (const n of bound.keys()) if (FIXED.has(n) || NEVER.has(n) || defined.has(n)) return false;
  for (const n of defined) if (FIXED.has(n) || NEVER.has(n)) return false;
  // Every other name has to be known, so nothing like require or loadstring can be handed on to something that calls it.
  for (let i = 0; i < T.length; i++) if (isName(T[i]) && !FIXED.has(T[i]) && !bound.has(T[i]) && !defined.has(T[i]) && !['.', ':', '::', '->'].includes(T[i - 1]) && !(T[i + 1] === '=' && ['{', ',', ';'].includes(T[i - 1]))) return false;
  if (['_G', 'shared', 'script'].some(n => T.includes(n))) return false;
  // Functions are only called, never kept or handed on, except to gsub and sort, so no table or variable can hold one that calls something else.
  const field = i => ['.', ':', '::', '->'].includes(T[i - 1]) || (T[i + 1] === '=' && ['{', ',', ';'].includes(T[i - 1])), called = i => ['(', '{', STR].includes(T[i]), last = (from, to) => T[from - 1] === ',' && T[to] === ')' && ['gsub', 'sort'].includes(caller(to));
  for (let i = 0; i < T.length; i++) {
    const t = T[i], e = ends.get(i);
    if (t === '<' && T[i + 1] === '<') return false; // f<<T>>() is a call
    if (t === 'function' && T[i + 1] === '(' && !(T[i - 1] === '(' && T[i - 2] === 'pcall' && [')', ','].includes(T[e + 1])) && !last(i, e + 1) && !(T[i - 1] === '=' && T[i - 3] === 'local' && defined.has(T[i - 2]))) return false;
    if (!isName(t) || field(i)) continue;
    if ((PLAIN.has(t) || defined.has(t) || t === 'pcall') && T[i - 1] !== 'function' && !called(i + 1) && !(t === 'next' && T[i - 1] === 'in') && !(defined.has(t) && (last(i, i + 1) || (T[i - 1] === 'local' && T[i + 1] === '=')))) return false;
    if ((LIBS.has(t) || t === 'task') && !(T[i + 1] === '.' && (called(i + 3) || CONSTANT.test(T[i + 2]) || (t === 'string' && last(i, i + 3))))) return false;
  }
  // Something that can give more than one value: `for x in f()` would call the first with the others.
  const many = k => { const o = T[k] === STR ? k : pair.get(k), c = T[o - 1]; return T[k] === '...' || (o <= k && (MANY.has(c) || (several && defined.has(c)))); };
  let several = false; several = T.some((t, i) => { if (t !== 'return') return false; let k = i + 1; for (; k < T.length && !['end', 'else', 'elseif', 'until', ';'].includes(T[k]); k++) { if (T[k] === ',' || T[k] === 'if') return true; if (pair.get(k) > k) k = pair.get(k); } return many(k - 1); });
  for (let i = 0; i < T.length; i++) if (T[i] === 'in') { let k = i + 1; for (; k < T.length && T[k] !== 'do'; k++) if (pair.get(k) > k) k = pair.get(k); if (k >= T.length || many(k - 1)) return false; }
  for (let i = 1; i < T.length; i++) {
    const p = T[i - 1], q = T[i - 2]; if (p === '.' && isName(T[i]) && CHANGING.test(T[i]) && !LIBS.has(q) && !PROPS.has(T[i])) return false;
    if (!['(', '{', STR].includes(T[i])) continue; if (p === ')' || p === ']' || p === '}' || p === STR || (!isName(p) && (q === '.' || q === ':'))) return false; if (!isName(p) || (T[i] === '(' && q === 'function')) continue;
    if (q === ':') { if (!READS.test(p) || NOT_READS.test(p)) return false; }
    else if (q === '.') { const o = T[i - 3], far = T[i - 4]; if (['.', ':'].includes(far) || !(LIBS.has(o) || (o === 'task' && p === 'wait')) || (o === 'table' && /^foreach/.test(p))) return false; if (o === 'table' && p === 'sort') { let d = 0, j = i + 1; for (; j < pair.get(i); j++) { if ('([{'.includes(T[j])) d++; else if (')]}'.includes(T[j])) d--; else if (T[j] === ',' && !d) break; } const end = pair.get(i); if (T[i] !== '(' || (T[j] === ',' ? !(last(j + 1, end) && defined.has(T[j + 1])) && !(T[j + 1] === 'function' && ends.get(j + 1) + 1 === end) : many(end - 1))) return false; } }
    else if (!(PLAIN.has(p) || defined.has(p) || (p === 'pcall' && T[i + 1] === 'function'))) return false;
  }
  return true;
}
