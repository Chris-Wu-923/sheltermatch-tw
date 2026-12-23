'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/engine.js');
const DATA = require('../src/data.js');
const parity = require('./model_parity.json');

const animals = S.decode(DATA);
const wenna = animals.find(a => a.id === 35573);
const home = (over = {}) => ({ rent: 'rentOk', floor: 5, net: false, kids: false, dog: false, cat: false, alone: 8, walk: 40, budget: 3000, experienced: false, ...over });
const fake = (remark, species = 'dog') => ({ id: 'x', species, remark, days: 1 });
const run = (remark, over, species) => S.match(fake(remark, species), S.profile(fake(remark, species)), home(over));

test('網頁端算出的分數和訓練程式一致', () => {
  assert.ok(parity.length > 40);
  for (const { text, p } of parity) {
    S.probabilities(text).forEach((v, k) => assert.ok(Math.abs(v - p[k]) < 1e-4, `${text} #${k} ${v} ${p[k]}`));
  }
});

test('讀溫拿的收容備註', () => {
  const r = S.analyze(wenna.remark);
  for (const t of ['F', 'C', 'D']) assert.ok(r.tags.includes(t), t);
  assert.ok(!r.tags.includes('B') && !r.tags.includes('X'));
  assert.match(r.evidence.D, /狗/);
});

test('否定句和咬人紀錄', () => {
  assert.ok(!S.analyze('不會咬人，跟室友相處很好').tags.includes('B'));
  assert.ok(!S.analyze('沒有攻擊紀錄').tags.includes('B'));
  assert.ok(S.analyze('剛剛要拿碗，牠低吼咬了我一下').tags.includes('B'));
  assert.ok(S.analyze('不親狗').tags.includes('X'));
  assert.ok(S.analyze('今天看到陌生人有點躲').tags.includes('S'));
});

test('貓的相處紀錄', () => {
  assert.ok(S.analyze('親人親貓，個性穩定').tags.includes('K'));
  assert.ok(!S.analyze('不親貓').tags.includes('K'));
  assert.ok(S.analyze('犬隻對貓具有攻擊性').tags.includes('KX'));
});

test('資料筆數、溫拿的留所天數和名字', () => {
  assert.equal(animals.length, 8783);
  assert.equal(DATA.shelters.length, 37);
  assert.equal(wenna.days, 4397);
  assert.equal(wenna.name, '溫拿');
  assert.equal(wenna.shelterName, '新北市中和區公立動物之家');
});

test('房東沒同意時一律不約見面', () => {
  assert.equal(run('親人穩定', { rent: 'rentNo' }).group, 'blocked');
});

test('沒裝紗窗的高樓不推貓', () => {
  assert.equal(run('親人撒嬌', { floor: 5, net: false }, 'cat').group, 'blocked');
  assert.equal(run('親人撒嬌', { floor: 5, net: true }, 'cat').group, 'ready');
});

test('咬人紀錄依家庭分流', () => {
  assert.equal(run('會護食咬人', { kids: true, experienced: true }).group, 'blocked');
  assert.equal(run('會護食咬人', { experienced: false }).group, 'blocked');
  assert.equal(run('會護食咬人', { experienced: true }).group, 'expert');
});

test('對狗要注意的犬隻遇到有狗的家', () => {
  assert.equal(run('親人，不親狗', { dog: true, experienced: true }).group, 'expert');
  assert.equal(run('親人，不親狗', { dog: false, experienced: true }).group, 'check');
});

test('沒有個性紀錄時列入待觀察', () => {
  assert.equal(run('右剪耳，114.6.27 開放認養').group, 'unknown');
  assert.equal(run('').group, 'unknown');
});

test('怕生又獨處太久要先確認', () => {
  const r = run('緊張害羞', { alone: 11, experienced: true });
  assert.equal(r.group, 'check');
  assert.match(r.checks[0].text, /獨處 11 小時/);
});

test('志工觀察會改變分組', () => {
  const before = S.rank([wenna], home(), {});
  assert.equal(before.ready.length, 1);
  const after = S.rank([wenna], home({ kids: true }), { [wenna.id]: [{ text: '要拿碗的時候低吼咬人' }] });
  assert.equal(after.blocked.length, 1);
});

test('同一組等越久排越前面', () => {
  const list = animals.filter(a => a.shelterName === '新北市中和區公立動物之家' && a.species === 'dog');
  const groups = S.rank(list, home(), {});
  for (const g of Object.values(groups)) {
    for (let i = 1; i < g.length; i++) assert.ok(g[i - 1].animal.days >= g[i].animal.days);
  }
  assert.ok(groups.ready.slice(0, 3).some(e => e.animal.id === wenna.id));
});

test('認養介紹帶入收容所電話', () => {
  const text = S.intro(wenna, S.profile(wenna));
  assert.match(text, /溫拿/);
  assert.match(text, /02-86685547/);
  assert.match(text, /很親人/);
});

test('可匯入農業部原始 JSON', () => {
  const [a] = S.normalizeMoa([{ animal_id: 1, animal_subid: 'A1', animal_kind: '貓', animal_status: 'OPEN', animal_createtime: '2026/12/01', animal_remark: '我叫米米~親人', shelter_name: '甲', animal_bodytype: 'SMALL' }], '2026/12/09');
  assert.equal(a.species, 'cat');
  assert.equal(a.days, 8);
  assert.equal(a.name, '米米');
});

test('字組以 Unicode 字元切割', () => {
  assert.ok(S.grams('乖🐶').has('乖🐶'));
});

test('親狗的紀錄不會標成對狗要注意；打架的紀錄不會標成和狗處得來', () => {
  const friendly = S.analyze('親人親狗，醫療皆配合，好狗狗!').tags;
  assert.ok(friendly.includes('D') && !friendly.includes('X'));
  const fight = S.analyze('有時候會跟別的狗打架，護食').tags;
  assert.ok(fight.includes('X') && !fight.includes('D'));
});

test('比特犬依公告不列入可認養，惠比特犬不受影響', () => {
  const pit = { id: 'p', species: 'dog', breed: '比特犬', remark: '親人 穩定', days: 400 };
  assert.equal(S.match(pit, S.profile(pit), home({ experienced: true })).group, 'closed');
  assert.equal(S.closedReason({ ...pit, breed: '惠比特犬' }), '');
  assert.equal(animals.filter(a => S.status(a).banned).length, 40);
});

test('其他危險性犬隻請管理人員評估並列出外出防護', () => {
  const dog = { id: 'm', species: 'dog', breed: '獒犬', remark: '親人 穩定', days: 5 };
  const r = S.match(dog, S.profile(dog), home({ experienced: true }));
  assert.equal(r.group, 'expert');
  assert.match(r.expert.join(), /1\.5 公尺/);
});

test('備註寫明還不能認養的個體另成一組', () => {
  const g = (remark, over = {}) => { const a = { id: 'c', species: 'dog', created: '2026/12/07', asOf: '2026/12/09', days: 2, remark, ...over }; return S.match(a, S.profile(a), home({ experienced: true })); };
  assert.equal(g('協尋飼主 暫不開放').group, 'closed');
  assert.equal(g('已認養待下架').group, 'closed');
  assert.match(g('本動物尚待協尋飼主，如截至12月14日 仍無飼主領回，將開放民眾認養。').closed, /2026\/12\/14/);
  assert.match(g('本動物尚待協尋飼主，如截至11 月13 日 仍無飼主領回，將開放民眾認養。', { created: '2026/11/06', days: 33 }).stale, /2026\/11\/13 已過/);
  assert.notEqual(g('不開放電話或系統上預約，親人穩定').group, 'closed');
});

test('8,783 筆裡找出不能辦認養和備註過期的筆數', () => {
  const st = animals.map(a => S.status(a));
  assert.equal(st.filter(x => x.closed).length, 115);
  assert.equal(st.filter(x => x.stale && !x.closed).length, 62);
});

test('認養後追蹤日期與臺北市收容 1 年以上加碼', () => {
  assert.deepEqual(S.followUps('2027-02-17').map(f => f.date), ['2027/02/24', '2027/03/19', '2027/05/18', '2027/08/16']);
  assert.match(S.benefit({ shelterName: '臺北市動物之家', days: 365 }), /健康檢查/);
  assert.equal(S.benefit({ shelterName: '新北市中和區公立動物之家', days: 4000 }), '');
});
