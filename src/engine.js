// ShelterMatch TW 核心：讀收容備註（src/model.js 的權重）、比對家庭條件、產生面談內容。
(function (root) {
  'use strict';

  const MODEL = typeof module !== 'undefined' && module.exports ? require('./model.js') : root.ShelterModel;

  const TAGS = {
    F: '親人', S: '怕生緊張', A: '活潑好動', C: '穩定溫和', D: '和狗處得來',
    X: '對狗要注意', B: '咬人或護食紀錄', M: '需要照護', T: '需要陪練', K: '和貓處得來', KX: '和貓要注意',
  };
  // 農業部《農政與農情》刊載的 2023 寵物飼主消費調查：犬每年 30,093 元、貓 24,577 元
  const YEARLY_COST = { dog: 30093, cat: 24577 };
  // 農業部公告「指定禁止飼養、輸入或輸出之動物」：比特犬（含美國史大佛夏牛頭犬），登記備查與飼主變更由主管機關個案辦理
  const BANNED = /(?<!惠)比特|史大佛/;
  // 農業部公告「具攻擊性寵物及其出入公共場所該採取之防護措施」列出的其他危險性犬隻
  const LISTED = /土佐|紐波利頓|杜告|菲勒|獒/;
  // 開放資料的狀態欄全部是 OPEN，備註卻寫著還不能認養
  const NOT_OPEN = /暫不開放(?!電話|參觀)|不開放認領?養|未開放認養|已認養|已被認養|待飼主領回|協尋飼主|通知飼主處理中|不適合認養|比特犬認養條件/;
  const PROTECT = '外出由成年人伴同，用 1.5 公尺以內的牽繩並戴透氣口罩';
  const DEFAULT_SETTINGS = { aloneLimit: 9, walkMin: 30, activeWalk: 60 };

  // ---------- 文字判讀（要和 tools/train_model.py 完全一致） ----------
  const SPLIT = /[\s，。；！？、,.;!?~～()（）\[\]【】《》<>「」『』"'\-—_=+*\/\\|…]+/;
  const SPLIT_KEEP = /([\s，。；！？、,.;!?~～()（）\[\]【】《》<>「」『』"'\-—_=+*\/\\|…]+)/;

  function normalize(text) {
    return String(text || '').normalize('NFKC').toLowerCase().replace(/[0-9]+/g, '0');
  }
  function clauses(text) {
    return normalize(text).split(SPLIT).filter(Boolean);
  }
  function grams(text) {
    const out = new Set();
    for (const clause of clauses(text)) {
      const s = ['^', ...clause, '$'];
      for (let n = 1; n <= 3; n++) {
        for (let i = 0; i + n <= s.length; i++) {
          const g = s.slice(i, i + n).join('');
          if (g !== '^' && g !== '$') out.add(g);
        }
      }
    }
    return out;
  }
  function lexiconHits(text) {
    const s = normalize(text);
    const hit = new Set();
    const neg = new Set();
    for (const [code, words] of Object.entries(MODEL.lexicon)) {
      for (const word of words) {
        for (let i = s.indexOf(word); i >= 0; i = s.indexOf(word, i + word.length)) {
          if (!word.startsWith('不') && /[不沒無][太會曾有]?$/.test(s.slice(Math.max(0, i - 2), i))) neg.add(code);
          else hit.add(code);
        }
      }
    }
    return { hit, neg };
  }
  const sigmoid = z => 1 / (1 + Math.exp(-z));
  function score(text) {
    const z = MODEL.bias.slice();
    const g = grams(text);
    if (g.size) {
      const v = 1 / Math.sqrt(g.size);
      for (const x of g) {
        if (!Object.prototype.hasOwnProperty.call(MODEL.weights, x)) continue;
        const row = MODEL.weights[x];
        for (let i = 0; i < row.length; i += 2) z[row[i]] += row[i + 1] * v;
      }
      const { hit, neg } = lexiconHits(text);
      const n = MODEL.labels.length;
      MODEL.labels.forEach((code, k) => {
        if (hit.has(code)) MODEL.lexiconWeights[k].forEach((w, j) => { z[j] += w; });
        if (neg.has(code)) MODEL.lexiconWeights[n + k].forEach((w, j) => { z[j] += w; });
      });
    }
    return z.map(sigmoid);
  }
  function probabilities(text) {
    const p = score(text);
    const parts = clauses(text);
    if (MODEL.byClause && parts.length > 1) {
      for (const part of parts) score(part).forEach((v, k) => { if (v > p[k]) p[k] = v; });
    }
    return p;
  }

  // 貓的相處和咬人安全用明確規則判斷（咬人一項和模型取較嚴的結果）
  const CAT_OK = /(親貓|跟貓相處(良好|融洽|很好)?|和貓相處(良好|融洽|很好)?|與貓相處(良好|融洽)|跟貓處得來|貓狗都親)/;
  const CAT_NO = /(不親貓|對貓[^，。]{0,6}攻擊|追貓|兇貓)/;
  const NEG_CAT = /[不沒無][太會曾有]?$/;

  function catFlags(text) {
    const s = normalize(text);
    let ok = false;
    const m = s.match(CAT_OK);
    if (m && !NEG_CAT.test(s.slice(Math.max(0, m.index - 2), m.index))) ok = true;
    return { ok, no: CAT_NO.test(s) };
  }

  function segments(text) {
    return String(text || '').split(SPLIT_KEEP).filter(x => x !== '');
  }

  /** 判讀一段文字：回傳標籤、各標籤機率、依據的原文片段。 */
  function analyze(text) {
    const raw = String(text || '').trim();
    const result = { tags: [], p: {}, evidence: {} };
    if (!raw) return result;
    const probs = probabilities(raw);
    const { hit } = lexiconHits(raw);
    const pieces = segments(raw).filter(x => x.replace(SPLIT, '') !== '');
    const pieceScores = pieces.map(score);
    const best = k => pieces.reduce((top, piece, i) => (top < 0 || pieceScores[i][k] > pieceScores[top][k] ? i : top), -1);
    MODEL.labels.forEach((code, k) => {
      result.p[code] = probs[k];
      const i = best(k);
      const clauseScore = i < 0 ? 0 : pieceScores[i][k];
      // 咬人一項要有單一短句支持，或命中安全規則
      const picked = code === 'B' ? clauseScore >= Math.min(MODEL.threshold, 0.45) || hit.has('B') : probs[k] >= MODEL.threshold;
      if (!picked) return;
      result.tags.push(code);
      const rule = code === 'B' && pieces.find(x => lexiconHits(x).hit.has('B'));
      if (rule) result.evidence[code] = rule;
      else if (clauseScore >= 0.4) result.evidence[code] = pieces[i];
    });
    // 狗對狗線索互相矛盾時：寫明親狗且沒有衝突字眼就不標「對狗要注意」，否則以注意為準（與 tools/train_model.py 一致）
    const friendly = hit.has('D') && !hit.has('X') && !hit.has('B') && !/打架|起衝突|兇/.test(normalize(raw));
    const drop = friendly ? 'X' : result.tags.includes('X') ? 'D' : '';
    if (drop) {
      result.tags = result.tags.filter(t => t !== drop);
      delete result.evidence[drop];
    }
    if (hit.has('T')) {
      result.tags.push('T');
      result.evidence.T = pieces.find(x => lexiconHits(x).hit.has('T'));
    }
    const cat = catFlags(raw);
    if (cat.ok) {
      result.tags.push('K');
      result.evidence.K = pieces.find(x => CAT_OK.test(normalize(x)));
    }
    if (cat.no) {
      result.tags.push('KX');
      result.evidence.KX = pieces.find(x => CAT_NO.test(normalize(x)));
    }
    return result;
  }

  // ---------- 資料 ----------
  const SIZE = ['小型', '中型', '大型'];
  function daysBetween(from, to) {
    const a = Date.parse(String(from).replace(/\//g, '-'));
    const b = Date.parse(String(to).replace(/\//g, '-'));
    return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.round((b - a) / 86400000)) : null;
  }
  function nameFrom(remark) {
    const m = String(remark || '').match(/(?:我叫做?|牠叫做?|他叫做?|她叫做?|名字叫做?|名叫做?|呼名[:：]|名字[:：])\s*([^\s~～，,。.!！?？()（）\[\]［］;；、…]{1,8})/);
    return m && !/^(什麼|甚麼)/.test(m[1]) ? m[1].replace(/(唷|喔|哦|啦|呦)$/, '') : '';
  }
  function makeAnimal(o, date) {
    o.asOf = date;
    o.days = daysBetween(o.created, date);
    o.name = nameFrom(o.remark);
    o.title = o.name || o.subid || String(o.id);
    return o;
  }
  /** src/data.js 的精簡格式轉成動物清單。 */
  function decode(data) {
    return data.rows.map(r => {
      const [id, subid, shelter, kind, sex, size, colour, age, sterile, created, remark, photo, breed = ''] = r;
      const [shelterName, address, tel] = data.shelters[shelter];
      return makeAnimal({
        id, subid, shelterName, address, tel, species: kind ? 'cat' : 'dog', sex, size,
        colour: data.colours[colour] || '', age, sterile, created, remark, breed,
        photo: photo && !/^https?:/.test(photo) ? data.photoBase + photo : photo,
      }, data.date);
    });
  }
  /** 匯入農業部下載的原始 JSON（欄位同「動物認領養」資料集）。 */
  function normalizeMoa(records, date) {
    const sizes = { SMALL: 0, MEDIUM: 1, BIG: 2 };
    const ages = { CHILD: 0, ADULT: 1 };
    return records
      .filter(r => r && (r.animal_kind === '狗' || r.animal_kind === '貓') && (r.animal_status || 'OPEN') === 'OPEN')
      .map(r => makeAnimal({
        id: r.animal_id, subid: String(r.animal_subid || ''), shelterName: String(r.shelter_name || ''),
        address: String(r.shelter_address || ''), tel: String(r.shelter_tel || ''),
        species: r.animal_kind === '貓' ? 'cat' : 'dog', sex: r.animal_sex,
        size: sizes[r.animal_bodytype] ?? 1, colour: String(r.animal_colour || '').trim(),
        age: ages[r.animal_age] ?? -1, sterile: r.animal_sterilization, breed: String(r.animal_Variety || '').trim(), created: String(r.animal_createtime || ''),
        remark: String(r.animal_remark || '').replace(/\s+/g, ' ').trim(),
        photo: /^https:\/\//.test(r.album_file || '') ? r.album_file : '',
      }, date));
  }

  function describe(a) {
    const sex = a.sex === 'M' ? '公' : a.sex === 'F' ? '母' : '';
    const age = a.age === 0 ? '幼' : a.age === 1 ? '成' : '';
    return `${a.colour.replace(/色$/, '色')}${SIZE[a.size]}${age}${a.species === 'dog' ? '犬' : '貓'}${sex ? '，' + sex : ''}${a.sterile === 'T' ? '，已絕育' : ''}`;
  }

  /** 備註加上志工觀察，合併成一份個性檔案（標籤取聯集）。 */
  function profile(animal, observations = [], cache) {
    const key = animal.id;
    let base = cache && cache.get(key);
    if (!base) {
      base = analyze(animal.remark);
      if (cache) cache.set(key, base);
    }
    const tags = new Set(base.tags);
    const evidence = { ...base.evidence };
    for (const o of observations) {
      const r = analyze(o.text);
      for (const t of r.tags) {
        tags.add(t);
        evidence[t] = o.text;
      }
    }
    const hasBehaviour = [...tags].some(t => t !== 'M');
    return { tags, evidence, hasBehaviour, remarkTags: base.tags, remarkEvidence: base.evidence };
  }

  // ---------- 能不能辦認養 ----------
  /** 備註寫的認領期限：「如截至12 月25 日仍無飼主領回」「20260303-10AM開放」。沒寫年份時取入所後第一個同月日。 */
  function claimDeadline(animal) {
    const text = String(animal.remark || '').replace(/\s+/g, '');
    let m = text.match(/協尋[^。]*?(20\d\d)(\d\d)(\d\d)[^。]*?開放/);
    if (m) return `${m[1]}/${m[2]}/${m[3]}`;
    m = text.match(/截至?(?:(\d{3})年)?(\d{1,2})月(\d{1,2})日/);
    if (!m) return '';
    const pad = n => String(n).padStart(2, '0');
    const day = `${pad(m[2])}/${pad(m[3])}`;
    if (m[1]) return `${Number(m[1]) + 1911}/${day}`;
    const from = String(animal.created || '').replace(/-/g, '/');
    if (!/^\d{4}/.test(from)) return '';
    const year = Number(from.slice(0, 4));
    return `${from.slice(5, 10) <= day ? year : year + 1}/${day}`;
  }
  /** 現在能不能辦認養：closed 是不能辦的原因，stale 是備註該更新的提醒。 */
  function status(animal) {
    if (animal.species === 'dog' && BANNED.test(animal.breed || '')) return { closed: `品種登記為${animal.breed}，屬公告禁止飼養的犬種，登記備查與飼主變更請洽主管機關`, stale: '', banned: true };
    const m = String(animal.remark || '').match(NOT_OPEN);
    if (!m) return { closed: '', stale: '' };
    const deadline = claimDeadline(animal);
    if (deadline && !/暫不開放|已認養/.test(animal.remark)) {
      if (animal.asOf && deadline < String(animal.asOf).replace(/-/g, '/')) return { closed: '', stale: `備註的飼主認領期限 ${deadline} 已過，請管理人員確認能否認養並更新備註` };
      return { closed: `飼主認領期限到 ${deadline}，期滿無人領回才開放認養`, stale: '' };
    }
    return { closed: `備註寫著「${m[0]}」，請先向管理人員確認`, stale: /已認養|已被認養/.test(m[0]) ? '已認養，公開資料待下架' : '' };
  }
  const closedReason = animal => status(animal).closed;
  /** 臺北市：收容 1 年以上犬貓的認養加碼（臺北市動物保護處，115 年 12 月）。 */
  function benefit(animal) {
    return animal.shelterName === '臺北市動物之家' && animal.days >= 365
      ? '臺北市收容 1 年以上加碼：每年免費健康檢查 1 次、終身多價混合疫苗、每年依需求提供心絲蟲預防藥' : '';
  }

  // ---------- 家庭條件比對 ----------
  function match(animal, prof, home, settings = DEFAULT_SETTINGS) {
    const t = prof.tags;
    const dog = animal.species === 'dog';
    const blocks = [];
    const expert = [];
    const checks = [];
    const good = [];
    const ask = [];
    const check = (text, question) => checks.push({ text, question });

    const { closed, stale } = status(animal);
    if (stale && !closed) expert.push(stale);

    if (home.rent === 'rentNo') blocks.push('房東還沒同意飼養，先拿到書面同意');
    if (!dog && home.floor >= 2 && !home.net) blocks.push('住 2 樓以上又沒裝防墜紗窗，貓可能墜樓或走失');
    if (t.has('B') && home.kids) blocks.push('有咬人或護食紀錄，家裡有幼童');
    if (t.has('B') && !home.experienced) blocks.push('有咬人或護食紀錄，不適合第一次養');
    if (t.has('KX') && home.cat) blocks.push('紀錄顯示和貓合不來，家裡有貓');

    if (t.has('B')) expert.push(`有咬人或護食紀錄，請管理人員評估；經認定為具攻擊性寵物的，${PROTECT}`);
    if (dog && LISTED.test(animal.breed || '')) expert.push(`${animal.breed}列為危險性犬隻，${PROTECT}`);
    if (t.has('X') && home.dog) expert.push('家裡已經有狗，牠對其他狗要注意');

    if (t.has('X') && dog && !home.dog) check('散步遇到其他狗要拉開距離', '散步時能避開狗多的地方和時段嗎？');
    if (t.has('A') && dog && home.walk < settings.activeWalk) check(`活動量大，建議每天散步 ${settings.activeWalk} 分鐘，目前 ${home.walk} 分鐘`, '誰可以多帶牠出門？什麼時段？');
    else if (dog && home.walk < settings.walkMin) check(`每天能散步 ${home.walk} 分鐘，低於本所標準 ${settings.walkMin} 分鐘`, '上班日誰帶牠出門？');
    if (home.alone > settings.aloneLimit) {
      if (t.has('S') || t.has('T')) check(`每天獨處 ${home.alone} 小時，怕生或需要陪練的犬貓容易出狀況`, '白天有沒有人可以中途回家或幫忙照看？');
      else check(`每天獨處 ${home.alone} 小時，超過本所標準 ${settings.aloneLimit} 小時`, '出差或加班時，誰照顧牠？');
    }
    if (t.has('S') && home.kids) check('怕生，家裡的小孩要先學會不追、不抱', '小朋友幾歲？能不能讓牠自己靠近？');
    const monthly = Math.round(YEARLY_COST[animal.species] / 12 / 100) * 100;
    if (home.budget < monthly) check(`每月預算 NT$${home.budget.toLocaleString('en-US')}，低於飼主平均花費約 NT$${monthly.toLocaleString('en-US')}`, '看病或突發支出時，預備金從哪裡來？');
    if (t.has('M')) check('備註有傷病紀錄，回家後要持續照護', '能配合回診和用藥嗎？附近有熟悉的獸醫院嗎？');
    if (!home.experienced && (t.has('S') || t.has('X') || t.has('T'))) check('第一次養，牠需要多一點時間和方法', '願意先上一堂飼主課或請志工陪第一次散步嗎？');
    if (home.dog && dog && !t.has('D') && !t.has('X')) ask.push('和其他狗相處還沒有紀錄，請安排隔欄見面');
    if (home.cat && !t.has('K') && !t.has('KX')) ask.push('和貓相處還沒有紀錄，請分開安置、慢慢介紹');

    if (t.has('F')) good.push('親人');
    if (t.has('C')) good.push('穩定溫和');
    if (t.has('D') && home.dog) good.push('和其他狗處得來，家裡有狗也能安排');
    else if (t.has('D')) good.push('和其他狗處得來');
    if (t.has('K') && home.cat) good.push('和貓處得來');
    if (t.has('A') && dog && home.walk >= settings.activeWalk) good.push('活潑，家裡散步時間夠');
    if (t.has('S') && !home.kids && !home.dog && !home.cat) good.push('家裡單純，適合怕生的犬貓慢慢熟悉');

    const group = closed ? 'closed' : blocks.length ? 'blocked' : expert.length ? 'expert' : !prof.hasBehaviour ? 'unknown' : checks.length ? 'check' : 'ready';
    return { group, closed, stale, blocks, expert, checks, good, ask };
  }

  const GROUPS = [
    ['ready', '可以約見面'],
    ['check', '見面時先確認'],
    ['expert', '請管理人員評估'],
    ['unknown', '還沒有個性紀錄'],
    ['blocked', '目前不適合這個家'],
    ['closed', '目前不能辦認養'],
  ];

  /** 依組別分開，同組內留所越久排越前面。 */
  function rank(animals, home, observations = {}, settings, cache) {
    const out = Object.fromEntries(GROUPS.map(([k]) => [k, []]));
    for (const animal of animals) {
      const prof = profile(animal, observations[animal.id], cache);
      const result = match(animal, prof, home, settings);
      out[result.group].push({ animal, prof, result });
    }
    for (const list of Object.values(out)) list.sort((a, b) => (b.animal.days ?? 0) - (a.animal.days ?? 0));
    return out;
  }

  function plan(animal, prof) {
    const t = prof.tags;
    const dog = animal.species === 'dog';
    return [
      ['回家第 1 週', [
        t.has('S') ? '準備一個安靜、可以躲的角落，讓牠自己靠近' : '固定吃飯和上廁所的位置，先不邀訪客',
        t.has('M') ? '帶收容所紀錄回診，問清楚用藥和照護方式' : '帶收容所紀錄找獸醫師健檢',
        dog ? '照獸醫師建議開始心絲蟲和體內外寄生蟲預防' : '照獸醫師建議安排疫苗和寄生蟲預防',
        dog ? '出門一律繫牽繩，胸背帶要扣緊' : '門窗、紗窗逐一檢查，避免跑出去',
      ]],
      ['第 2 到 4 週', [
        t.has('T') ? '一次練一件事：牽繩、獨處或吠叫' : dog ? '固定散步和休息時間' : '固定玩耍時間，觀察食量和貓砂',
        t.has('X') && dog ? '避開狗多的時段，和其他狗保持距離' : t.has('A') ? '用散步和遊戲消耗體力' : '記下牠對聲音和陌生人的反應',
        '食慾、排泄或行為突然改變，先看獸醫師排除疾病',
      ]],
      ['第 2 到 3 個月', [
        '記下狂犬病預防注射日期；搬家 1 個月內辦寵物登記變更，走失 5 天內申報',
        '回報近況給收容所，遇到行為問題早點找訓練師',
      ]],
    ];
  }

  /** 交付後的追蹤日期。第 7、30、90、180 天是 Bohland 等（2023）追蹤收容犬行為用的時點。 */
  const FOLLOW_UP = [7, 30, 90, 180];
  function followUps(handover) {
    const t = Date.parse(String(handover).replace(/\//g, '-'));
    if (!Number.isFinite(t)) return [];
    return FOLLOW_UP.map(d => ({ day: d, date: new Date(t + d * 86400000).toISOString().slice(0, 10).replace(/-/g, '/') }));
  }

  function intro(animal, prof) {
    const t = prof.tags;
    const words = [];
    if (t.has('F')) words.push('很親人');
    if (t.has('C')) words.push('個性穩定');
    if (t.has('A')) words.push('活潑好動');
    if (t.has('D')) words.push('和其他狗處得來');
    if (t.has('K')) words.push('和貓處得來');
    if (t.has('S')) words.push('比較怕生，需要時間熟悉');
    if (t.has('X')) words.push('和其他狗相處要慢慢來');
    if (t.has('M')) words.push('有傷病，需要持續照護');
    const traits = words.length ? `志工紀錄：${words.join('、')}。` : '';
    const caution = t.has('B') ? '想認養請先和管理人員詳談。' : '';
    const kind = (animal.sex === 'M' ? '公' : animal.sex === 'F' ? '母' : '') + (animal.species === 'dog' ? '犬' : '貓');
    const body = `${animal.colour}${SIZE[animal.size]}${kind}${animal.sterile === 'T' ? '，已絕育' : ''}`;
    const who = animal.name ? `${animal.name}是${body}` : `這隻${body}（收容編號 ${animal.subid}）`;
    return `${who}，現在在${animal.shelterName}，收容資料 ${animal.created} 建立。${traits}${caution}想認識牠，歡迎打 ${animal.tel} 詢問。`;
  }

  const api = {
    TAGS, GROUPS, YEARLY_COST, DEFAULT_SETTINGS, SIZE,
    normalize, clauses, grams, lexiconHits, score, probabilities, analyze, catFlags, segments,
    daysBetween, nameFrom, decode, normalizeMoa, describe, profile, status, claimDeadline, closedReason, benefit, match, rank, plan, followUps, intro,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ShelterMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);
