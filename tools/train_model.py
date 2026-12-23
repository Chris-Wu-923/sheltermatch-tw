"""訓練收容備註判讀模型，輸出 src/model.js 與 data/metrics.json。

特徵：備註切成短句後取 1 到 3 個字的字組（含句首句尾記號），每則除以字組數開根號。
模型：每個標籤一個二元邏輯迴歸（L2 正則），正例加權。
驗證：相似備註分在同一折的 5 折交叉驗證，只用真實收容備註計分；手寫觀察句只進訓練折。

用法：python tools/train_model.py            （約 1 分鐘）
"""
import json
import re
import unicodedata
from pathlib import Path

import numpy as np
import scipy.sparse as sp
from scipy.optimize import minimize

ROOT = Path(__file__).resolve().parent.parent
LABELS = ['F', 'S', 'A', 'C', 'D', 'X', 'B', 'M']
NAMES = {
    'F': '親人', 'S': '怕生緊張', 'A': '活潑好動', 'C': '穩定溫和', 'D': '和狗處得來',
    'X': '對狗要注意', 'B': '咬人或護食紀錄', 'M': '需要照護',
}
SPLIT = re.compile(r'[\s，。；！？、,.;!?~～()（）\[\]【】《》<>「」『』"\'\-—_=+*/\\|…]+')
# 詞典特徵：每個標籤一組常見字詞；前面接「不、沒、無」時記成否定命中
LEXICON = {
    'F': ['親人', '撒嬌', '黏人', '熱情'],
    'S': ['緊張', '害羞', '怕生', '膽小', '怕人', '閃躲', '警戒', '畏縮', '敏感', '內向', '躲'],
    'A': ['活潑', '好動', '精力', '愛跑'],
    'C': ['穩定', '溫和', '乖', '穩重', '安靜', '文靜'],
    'D': ['親狗', '與狗互動融洽', '對狗:融洽', '對犬:融洽'],
    'X': ['不親狗', '強勢', '挑釁', '對狗敏感'],
    'B': ['咬', '攻擊', '護食', '齜牙', '低吼'],
    'M': ['傷', '皮膚', '皮病', '截肢', '癱', '腫', '瘤', '盲', '骨折', '手術', '心絲蟲', '病'],
    'T': ['爆衝', '暴衝', '吠', '撲人', '焦慮', '社會化', '一直叫', '亂叫'],
}


def normalize(text):
    t = unicodedata.normalize('NFKC', text).lower()
    return re.sub(r'[0-9]+', '0', t)


def clauses(text):
    return [p for p in SPLIT.split(normalize(text)) if p]


def lexicon_hits(text):
    """回傳 (命中, 否定命中) 兩個集合，元素是標籤代號。"""
    t = normalize(text)
    hit, neg = set(), set()
    for code, words in LEXICON.items():
        for word in words:
            for m in re.finditer(re.escape(word), t):
                if not word.startswith('不') and re.search('[不沒無][太會曾有]?$', t[max(0, m.start() - 2):m.start()]):
                    neg.add(code)
                else:
                    hit.add(code)
    return hit, neg


def grams(text):
    out = set()
    for clause in clauses(text):
        s = '^' + clause + '$'
        for size in (1, 2, 3):
            for i in range(len(s) - size + 1):
                g = s[i:i + size]
                if g not in ('^', '$'):
                    out.add(g)
    return out


def load(path, sep=','):
    rows = []
    for line in path.read_text(encoding='utf-8').splitlines():
        if not line.strip():
            continue
        codes, text = line.split('\t', 1)
        codes = '' if codes == '-' else codes.replace(',', '')
        rows.append((set(codes) & set(LABELS), text))
    return rows


def groups(texts, limit=0.6):
    """字組重疊超過 limit 的備註視為同一組（同一套範本改日期、改名字）。"""
    sets = [set(c[i:i + 2] for c in clauses(t) for i in range(max(1, len(c) - 1))) for t in texts]
    vocab = {}
    rows, cols = [], []
    for r, s in enumerate(sets):
        for g in s:
            cols.append(vocab.setdefault(g, len(vocab)))
            rows.append(r)
    X = sp.csr_matrix((np.ones(len(rows)), (rows, cols)), shape=(len(sets), len(vocab)))
    inter = (X @ X.T).toarray()
    size = np.array([len(s) for s in sets], dtype=float)
    jac = inter / np.maximum(size[:, None] + size[None, :] - inter, 1)
    parent = list(range(len(texts)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, j in zip(*np.where(np.triu(jac > limit, 1))):
        parent[find(int(i))] = find(int(j))
    return [find(i) for i in range(len(texts))]


def vectorize(texts, vocab):
    n, d = len(LABELS), len(vocab)
    rows, cols, vals = [], [], []
    for r, t in enumerate(texts):
        g = grams(t)
        if not g:
            continue
        v = 1.0 / np.sqrt(len(g))
        for x in g:
            j = vocab.get(x)
            if j is not None:
                rows.append(r)
                cols.append(j)
                vals.append(v)
        hit, neg = lexicon_hits(t)
        for k, code in enumerate(LABELS):
            for offset, found in ((0, code in hit), (n, code in neg)):
                if found:
                    rows.append(r)
                    cols.append(d + offset + k)
                    vals.append(1.0)
    return sp.csr_matrix((vals, (rows, cols)), shape=(len(texts), d + 2 * n))


def fit_one(X, y, lam, pos_weight):
    w_s = np.where(y > 0, pos_weight, 1.0)
    d = X.shape[1]

    def obj(p):
        w, b = p[:d], p[d]
        z = X @ w + b
        loss = np.sum(w_s * (np.logaddexp(0, z) - y * z)) + 0.5 * lam * (w @ w)
        g = w_s * (1 / (1 + np.exp(-z)) - y)
        return loss, np.concatenate([X.T @ g + lam * w, [g.sum()]])

    res = minimize(obj, np.zeros(d + 1), jac=True, method='L-BFGS-B', options={'maxiter': 300})
    return res.x[:d], res.x[d]


def build_vocab(texts, min_df=2):
    df = {}
    for t in texts:
        for g in grams(t):
            df[g] = df.get(g, 0) + 1
    return {g: i for i, g in enumerate(sorted(g for g, n in df.items() if n >= min_df))}


def train(texts, Y, lam, pw_power):
    vocab = build_vocab(texts)
    X = vectorize(texts, vocab)
    W = np.zeros((X.shape[1], len(LABELS)))
    b = np.zeros(len(LABELS))
    for k in range(len(LABELS)):
        y = Y[:, k]
        pw = ((len(y) - y.sum()) / max(y.sum(), 1)) ** pw_power
        W[:, k], b[k] = fit_one(X, y, lam, pw)
    return vocab, W, b


def predict(texts, vocab, W, b, by_clause):
    P = 1 / (1 + np.exp(-(vectorize(texts, vocab) @ W + b)))
    if by_clause:
        for r, t in enumerate(texts):
            parts = clauses(t)
            if len(parts) > 1:
                Q = 1 / (1 + np.exp(-(vectorize(parts, vocab) @ W + b)))
                P[r] = np.maximum(P[r], Q.max(axis=0))
    return P


def predict_clauses(texts, vocab, W, b):
    """只看單一短句的最高分。"""
    out = np.zeros((len(texts), len(LABELS)))
    for r, t in enumerate(texts):
        parts = clauses(t) or ['']
        Q = 1 / (1 + np.exp(-(vectorize(parts, vocab) @ W + b)))
        out[r] = Q.max(axis=0)
    return out


def scores(Y, H):
    out = {}
    for k, code in enumerate(LABELS):
        tp = int(((H[:, k] == 1) & (Y[:, k] == 1)).sum())
        fp = int(((H[:, k] == 1) & (Y[:, k] == 0)).sum())
        fn = int(((H[:, k] == 0) & (Y[:, k] == 1)).sum())
        p = tp / (tp + fp) if tp + fp else 0.0
        r = tp / (tp + fn) if tp + fn else 0.0
        out[code] = {'precision': p, 'recall': r, 'f1': 2 * p * r / (p + r) if p + r else 0.0,
                     'n': int(Y[:, k].sum()), 'tp': tp, 'fp': fp, 'fn': fn}
    tp = sum(v['tp'] for v in out.values())
    fp = sum(v['fp'] for v in out.values())
    fn = sum(v['fn'] for v in out.values())
    out['micro'] = {'precision': tp / (tp + fp), 'recall': tp / (tp + fn), 'f1': 2 * tp / (2 * tp + fp + fn)}
    out['macro_f1'] = float(np.mean([out[c]['f1'] for c in LABELS]))
    return out


# 同一段紀錄裡的狗對狗線索互相矛盾時：寫明親狗且沒有衝突字眼就不標「對狗要注意」，否則以注意為準
DOG_CONFLICT = re.compile('打架|起衝突|兇')


def consistent(text, row):
    row = row.copy()
    hit, _ = lexicon_hits(text)
    x, d = LABELS.index('X'), LABELS.index('D')
    if 'D' in hit and not hit & {'X', 'B'} and not DOG_CONFLICT.search(normalize(text)):
        row[x] = 0
    elif row[x]:
        row[d] = 0
    return row


# 對照組：只看詞典字詞有沒有出現（含同樣的否定判斷）
def keyword_predict(texts):
    H = np.zeros((len(texts), len(LABELS)), dtype=int)
    for r, t in enumerate(texts):
        hit, _ = lexicon_hits(t)
        for k, code in enumerate(LABELS):
            H[r, k] = 1 if code in hit else 0
    return H


def main():
    real = load(ROOT / 'data' / 'labels.tsv')
    notes = load(ROOT / 'data' / 'notes.tsv')
    texts = [t for _, t in real]
    Y = np.array([[1 if c in s else 0 for c in LABELS] for s, _ in real], dtype=float)
    note_texts = [t for _, t in notes]
    note_Y = np.array([[1 if c in s else 0 for c in LABELS] for s, _ in notes], dtype=float)

    g = groups(texts)
    ids = sorted(set(g))
    rng = np.random.default_rng(7)
    rng.shuffle(ids)
    fold_of = {gid: i % 5 for i, gid in enumerate(ids)}
    fold = np.array([fold_of[x] for x in g])

    results = {}
    for lam in (0.03, 0.1):
        for pw in (0.25,):
            oof = {False: np.zeros_like(Y), True: np.zeros_like(Y)}
            oof_c = np.zeros_like(Y)
            for f in range(5):
                tr, te = np.where(fold != f)[0], np.where(fold == f)[0]
                vocab, W, b = train([texts[i] for i in tr] + note_texts, np.vstack([Y[tr], note_Y]), lam, pw)
                for clause in (False, True):
                    oof[clause][te] = predict([texts[i] for i in te], vocab, W, b, clause)
                oof_c[te] = predict_clauses([texts[i] for i in te], vocab, W, b)
            for clause in (False, True):
                best = max((scores(Y, (oof[clause] >= th).astype(int))['micro']['f1'], th)
                           for th in (0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65))
                results[(lam, pw, clause)] = (best[0], best[1], oof[clause], oof_c)
                print(f'lam={lam} pw={pw} clause={clause} micro_f1={best[0]:.4f} th={best[1]}')
    (lam, pw, clause) = max(results, key=lambda k: results[k][0])
    _, th, oof, oof_c = results[(lam, pw, clause)]
    kw = keyword_predict(texts)
    system = (oof >= th).astype(int)
    # 咬人一項要有單一短句支持（避免整段語氣造成誤判），再與安全規則取聯集
    k_b = LABELS.index('B')
    system[:, k_b] = ((oof_c[:, k_b] >= min(th, 0.45)) | (kw[:, k_b] == 1)).astype(int)
    for i, t in enumerate(texts):
        system[i] = consistent(t, system[i])
    model_scores = scores(Y, system)
    raw_scores = scores(Y, (oof >= th).astype(int))
    kw_scores = scores(Y, kw)
    print('pick', lam, pw, clause, th)
    for code in LABELS:
        m, k = model_scores[code], kw_scores[code]
        print(f'{NAMES[code]:<10} n={m["n"]:>3} system P={m["precision"]:.2f} R={m["recall"]:.2f} F1={m["f1"]:.2f} | model-only F1={raw_scores[code]["f1"]:.2f} | keyword P={k["precision"]:.2f} R={k["recall"]:.2f} F1={k["f1"]:.2f}')
    print('micro', model_scores['micro'], 'keyword', kw_scores['micro'])
    print('macro', model_scores['macro_f1'], 'keyword', kw_scores['macro_f1'])
    errors = []
    for i in range(len(texts)):
        h = system[i]
        if (h != Y[i]).any():
            errors.append({'text': texts[i], 'true': ''.join(c for k, c in enumerate(LABELS) if Y[i, k]),
                           'pred': ''.join(c for k, c in enumerate(LABELS) if h[k])})
    (ROOT / 'data' / 'metrics.json').write_text(json.dumps({
        'real_notes': len(texts), 'positive_notes': int((Y.sum(axis=1) > 0).sum()),
        'authored_notes': len(notes), 'folds': 5, 'template_groups': len(ids),
        'settings': {'lambda': lam, 'positive_weight_power': pw, 'by_clause': clause, 'threshold': th},
        'model': model_scores, 'model_only': raw_scores, 'keyword': kw_scores, 'names': NAMES,
    }, ensure_ascii=False, indent=1), encoding='utf-8')
    (ROOT / 'data' / 'errors.json').write_text(json.dumps(errors, ensure_ascii=False, indent=0), encoding='utf-8')

    vocab, W, b = train(texts + note_texts, np.vstack([Y, note_Y]), lam, pw)
    probe = ['今天牽出去很穩，看到陌生人有點躲', '剛剛要拿碗，牠低吼咬了我一下', '不會咬人，跟室友相處很好', '看到其他狗會撲過去低吼', '今天牽出去很穩，看到陌生人有點躲', '親人親狗', '不親狗', '有人伸手拿碗時會低吼作勢咬人', '沒有攻擊紀錄', '左後腳走路一跛一跛', '已完成晶片和疫苗', '出籠很興奮一直跳', '不怕生，看到人就搖尾巴', '一個人在籠裡會一直叫']
    for t, row in zip(probe, predict(probe, vocab, W, b, clause)):
        print(t, '->', [NAMES[c] + f'{row[k]:.2f}' for k, c in enumerate(LABELS) if row[k] >= th])
    keep = {}
    for gram, j in vocab.items():
        row = {k: round(float(W[j, k]), 3) for k in range(len(LABELS)) if abs(W[j, k]) >= 0.08}
        if row:
            keep[gram] = [x for kv in sorted(row.items()) for x in kv]
    d, n = len(vocab), len(LABELS)
    lex = [[round(float(x), 3) for x in W[d + i]] for i in range(2 * n)]
    payload = {'labels': LABELS, 'bias': [round(float(x), 4) for x in b], 'threshold': th, 'byClause': clause,
               'trained': len(texts) + len(notes), 'real': len(texts), 'lexicon': LEXICON, 'lexiconWeights': lex, 'weights': keep}
    js = ('// 由 tools/train_model.py 產生：收容備註判讀模型的權重\n'
          '(function (root) {\n  const MODEL = ' + json.dumps(payload, ensure_ascii=False, separators=(',', ':')) +
          ';\n  if (typeof module !== "undefined" && module.exports) module.exports = MODEL;\n'
          '  else root.ShelterModel = MODEL;\n})(typeof window !== "undefined" ? window : globalThis);\n')
    (ROOT / 'src' / 'model.js').write_text(js, encoding='utf-8')
    print('model.js', len(js) // 1024, 'KB', len(keep), 'grams')

    full = predict(texts, vocab, W, b, clause) >= th
    W2 = np.zeros_like(W)
    for gram, flat in keep.items():
        for k, v in zip(flat[::2], flat[1::2]):
            W2[vocab[gram], k] = v
    W2[d:] = np.array(lex)
    b2 = np.array(payload['bias'])
    P2 = predict(texts, vocab, W2, b2, clause)
    print('pruning changed predictions:', int((full != (P2 >= th)).sum()), 'of', full.size)
    # 給網頁端測試用的對照值：同一段文字，Python 與 JavaScript 要算出一樣的分數
    sample = texts[::37] + note_texts[::23]
    probs = predict(sample, vocab, W2, b2, clause)
    (ROOT / 'tests' / 'model_parity.json').write_text(json.dumps(
        [{'text': t, 'p': [round(float(x), 6) for x in row]} for t, row in zip(sample, probs)],
        ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
