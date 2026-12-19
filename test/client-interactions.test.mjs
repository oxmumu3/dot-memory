import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

// Exercise the shipped entry with synthetic Host slots and manually ordered responses.
function mount() {
  let main, plugin, hook = 0;
  const hooks = [], requests = [];
  const React = {
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props || {});
      return {type, props: props || {}, children: children.flat(Infinity)};
    },
    Fragment: 'fragment',
    useState(initial) {
      const i = hook++;
      if (!(i in hooks)) hooks[i] = initial;
      return [hooks[i], value => { hooks[i] = value; }];
    },
    useRef(initial) { return hooks[hook++] ??= {current: initial}; },
    useMemo(fn) { return hooks[hook++] ??= fn(); },
    useEffect() {},
  };
  const window = {__ModuleLoader__: {load: mod => { plugin = mod.factory(() => React); }}};
  const fetch = (url, options) => new Promise(resolve => {
    requests.push({body: JSON.parse(options.body), respond: (data, status = 200) => resolve({
      ok: status < 400, status, json: async () => data,
    })});
  });
  runInNewContext(readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8'), {window, fetch});
  plugin.apply({effect: fn => fn(), slots: {
    inject: (_, fn) => fn(),
    register: (slot, component) => { if (slot.name === 'main') main = component; },
  }});
  function render() {
    hook = 0;
    const nodes = [];
    function walk(node) {
      if (!node || typeof node !== 'object') return;
      nodes.push(node);
      node.children.forEach(walk);
    }
    walk(main());
    return nodes;
  }
  function get(id) {
    return render().find(n => n.props['data-testid'] === id || n.props.className === id || n.type === id || n.children[0] === id);
  }
  return {get, requests, change: (id, value) => get(id).props.onChange({target: {value}}),
    submit: () => { get('form').props.onSubmit({preventDefault(){}}); }};
}
const tick = () => new Promise(r => setImmediate(r));

test('failed and unconfirmed saves retain the full draft; confirmed retry clears it exactly once', async () => {
  const {get, change, submit, requests} = mount();
  get('dm-btn-add').props.onClick();
  change('select', 'focus');
  change('input', '测试项目');
  change('textarea', '草稿一');
  submit();
  assert.ok(get('textarea'), 'dialog stays open while saving');
  assert.equal(get('dm-add-submit').props.disabled, true);
  submit();
  await tick();
  assert.equal(requests.length, 1);
  requests[0].respond({error: '保存失败'}, 503);
  await tick();
  assert.equal(get('input').props.value, '测试项目');
  assert.equal(get('textarea').props.value, '草稿一');
  assert.ok(get('dm-save-error'));
  change('textarea', '草稿二');
  submit(); await tick();
  requests[1].respond({});
  await tick();
  assert.equal(get('textarea').props.value, '草稿二');
  submit(); await tick();
  assert.equal(requests[2].body.text, '草稿二');
  requests[2].respond({ok: true, action: 'add_memory', item: {id:'test'}});
  await tick();
  assert.equal(get('textarea'), undefined);
  get('dm-btn-add').props.onClick();
  assert.equal(get('textarea').props.value, '');
  assert.equal(get('input').props.value, '');
});

test('only the current query can show results, including after edits, tab switches and clear', async () => {
  const {get, change, submit, requests} = mount();
  get('dm-tab-wiki').props.onClick();
  const search = async value => { change('input', value); submit(); await tick(); };
  const resolve = async i => {
    requests[i].respond({result: {hits: [{title:'结果' + requests[i].body.query, kind:'wiki', score:1}]}});
    await tick();
  };
  await search('甲'); await search('乙');
  await resolve(1); await resolve(0);
  assert.ok(get('结果乙'));
  assert.equal(get('结果甲'), undefined);
  change('input', '丙');
  assert.equal(get('结果乙'), undefined, 'editing invalidates the previous results immediately');
  submit(); await tick();
  get('清除').props.onClick();
  await resolve(2);
  assert.equal(get('input').props.value, '');
  assert.equal(get('结果丙'), undefined);
  await search('丁'); await search('戊');
  get('dm-tab-living').props.onClick();
  requests[3].respond({error:'过期的错误'}, 503);
  await resolve(4);
  get('dm-tab-wiki').props.onClick();
  assert.equal(get('过期的错误'), undefined);
  assert.ok(get('结果戊'));
});
